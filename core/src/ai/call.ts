/* AI 接口层 · 发一次 HTTP 请求（两种格式共用）
 *
 * 只做一件事：按适配器给的形状发请求、读响应（含流式），把一切失败归成
 * timeout / aborted / network / http 四类之一。**不抛异常。**
 * 超时和中止由调用方传进来的 signal 驱动——整次 complete（含降级、重试）共用一个截止时间。
 */

import type { Adapter, CallSpec, Parsed } from './adapter.ts'
import { anthropicAdapter } from './anthropic.ts'
import { openaiAdapter } from './openai.ts'
import { sanitize } from './redact.ts'
import { readSse } from './sse.ts'
import type { AiConfig, ApiFormat, CompleteFail, ModelRef, ProviderConfig } from './types.ts'

export const ADAPTERS: Record<ApiFormat, Adapter> = {
  openai: openaiAdapter,
  anthropic: anthropicAdapter,
}

export interface Target {
  provider: ProviderConfig
  model: string
  /** 空字符串 = 本机地址、没填 key（此时不发鉴权头） */
  apiKey: string
  adapter: Adapter
}

/**
 * 地址的主机是不是本机：localhost、127.0.0.1、::1（返工 r1 · 设计方决定 2）。
 * 本机的 Ollama / LM Studio 不校验 key，所以允许不填；其余地址没有 key 一律不发请求。
 * 只认这三个精确主机名——`localhost.example.com`、`127.0.0.2` 之类都不算。
 */
export function isLocalHost(baseUrl: string): boolean {
  let host: string
  try { host = new URL(baseUrl.trim()).hostname.toLowerCase() } catch { return false }
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1'
}

/** 找到“哪一家的哪个模型”，并检查能不能发：有地址、有 key（本机地址除外）、有模型名。不能发时返回原因。 */
export function resolveTarget(config: AiConfig, ref: ModelRef): Target | string {
  const provider = config.providers.find(p => p.id === ref.providerId)
  if (!provider) return `找不到服务商 ${ref.providerId}`
  const adapter = ADAPTERS[provider.format]
  if (!adapter) return `${provider.name} 的请求格式不认识`
  if (!provider.baseUrl?.trim()) return `${provider.name} 没有填地址`
  const apiKey = provider.apiKey?.trim() ?? ''
  if (!apiKey && !isLocalHost(provider.baseUrl)) return `${provider.name} 没有填 key`
  const model = ref.model?.trim()
  if (!model) return `${provider.name} 没有填模型名`
  return { provider, model, apiKey, adapter }
}

/** 一次调用共享的上下文 */
export interface CallCtx {
  fetch: typeof fetch
  /** 超时与调用方中止合在一起的信号 */
  signal: AbortSignal
  /** 调用方自己的信号（用来区分 aborted 与 timeout） */
  userSignal?: AbortSignal
  timedOut: () => boolean
  timeoutMs: number
  /** 打码时要替换的秘密 */
  secrets: string[]
}

export type CallResult =
  | { ok: true; parsed: Parsed; status: number; streamed: boolean }
  | CompleteFail

export function fail(reason: CompleteFail['reason'], message: string, secrets: string[], status?: number): CompleteFail {
  /* message 进来时是未截断的原文，打码与截断只在 sanitize 里按顺序做一次（终验 D1） */
  const f: CompleteFail = { ok: false, reason, message: sanitize(message, secrets) }
  if (status !== undefined) f.status = status
  return f
}

/** 把异常归类。被中止时区分“调用方中止”和“超时”；其余一律算网络错误。 */
export function classify(e: unknown, ctx: CallCtx): CompleteFail {
  if (ctx.userSignal?.aborted) return fail('aborted', '已取消', ctx.secrets)
  if (ctx.timedOut()) return fail('timeout', `请求超时（${ctx.timeoutMs}ms）`, ctx.secrets)
  const err = e as { message?: unknown; cause?: { code?: unknown; message?: unknown } }
  const detail = [err?.message, err?.cause?.code ?? err?.cause?.message].filter(Boolean).map(String).join(' / ')
  return fail('network', `网络错误：${detail || String(e)}`, ctx.secrets)
}

function safeParse(text: string): unknown {
  try { return JSON.parse(text) } catch { return undefined }
}

export async function callOnce(
  t: Target, spec: CallSpec, ctx: CallCtx, onDelta?: (d: string) => void,
): Promise<CallResult> {
  if (ctx.signal.aborted) return classify(undefined, ctx)

  const headers = { ...t.adapter.headers(t.apiKey), ...t.provider.headers }
  let res: Response
  try {
    res = await ctx.fetch(t.adapter.url(t.provider), {
      method: 'POST',
      headers,
      body: JSON.stringify(t.adapter.body(spec)),
      signal: ctx.signal,
    })
  } catch (e) {
    return classify(e, ctx)
  }

  const status = res.status
  const ctype = res.headers.get('content-type') ?? ''

  try {
    if (!res.ok) {
      const raw = await res.text()
      const detail = t.adapter.errorMessage(safeParse(raw)) ?? raw
      return fail('http', `HTTP ${status}${detail ? `：${detail}` : ''}`, ctx.secrets, status)
    }

    if (spec.stream && ctype.includes('text/event-stream') && res.body) {
      /* 返工 r2 · 终验 D2：**只有收到这种格式规定的结束事件、且中间没有错误事件和坏数据，才算成功。**
       * HTTP 响应体读完不代表应用层的消息完整；已经通过 onDelta 发出去的分片也不代表成功。
       *   - 错误事件            → http（沿用原行为，服务端明确报错）；
       *   - 事件格式坏了        → http：是服务端回了不符合协议的响应，与“200 但响应体认不出”同类；
       *                            不用 bad-json，它专指“按 schema 校验重试后仍不合格”，
       *                            混用会让调用方误以为是模型没按结构输出；
       *   - 没收到结束事件就 EOF（含一个事件都没有）→ network：连接在消息完整之前就断了。
       *     放宽（r2 补充，设计方决定）：OpenAI 兼容格式收到过非空 finish_reason、之后连接正常关闭，也算正常结束
       *     （acc.endedByEof()）。连接异常断开时读 body 会抛错，走下面的 catch → network，不会走到这里。
       * ping、注释行、未知事件类型、未知字段的合法 JSON 照常容忍。 */
      const acc = t.adapter.stream()
      let streamErr: string | undefined
      let invalid: string | undefined
      let done = false
      for await (const ev of readSse(res.body)) {
        const step = acc.push(ev)
        if (step.error !== undefined) { streamErr = step.error; break }
        if (step.invalid !== undefined) { invalid = step.invalid; break }
        if (step.delta) emit(onDelta, step.delta)
        if (step.done) { done = true; break }
      }
      /* 提前退出时（结束标记之后、或出错）把连接放掉；循环退出时 readSse 已释放读锁 */
      void res.body.cancel().catch(() => {})
      if (streamErr !== undefined) return fail('http', `流式响应出错：${streamErr}`, ctx.secrets, status)
      if (invalid !== undefined) return fail('http', `HTTP ${status}：流式事件格式不对：${invalid}`, ctx.secrets, status)
      if (!done && !acc.endedByEof()) return fail('network', '流式响应在结束事件之前就断开了', ctx.secrets)
      return { ok: true, parsed: acc.result(), status, streamed: true }
    }

    const raw = await res.text()
    const parsed = t.adapter.parse(safeParse(raw))
    if (!parsed) return fail('http', `HTTP ${status}：响应格式认不出：${raw}`, ctx.secrets, status)
    /* 要了流式、服务端却回整段：照常成功，全文作为一次分片交给 onDelta */
    if (spec.stream && parsed.text) emit(onDelta, parsed.text)
    return { ok: true, parsed, status, streamed: false }
  } catch (e) {
    return classify(e, ctx)
  }
}

/** 调用方的回调出错不能打断我们的读取，也不能让 complete 抛异常 */
function emit(onDelta: ((d: string) => void) | undefined, d: string): void {
  if (!onDelta) return
  try { onDelta(d) } catch { /* 忽略界面回调的异常 */ }
}
