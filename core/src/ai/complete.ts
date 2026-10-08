/* AI 接口层 · 统一调用入口 complete(config, req, deps)（任务单 §2.5、§2.7、§2.9）
 *
 * 顺序：
 *   1. 没开 / 这个用途没选模型 / 没地址 / 没 key / 没模型名 → not-configured，**一个请求都不发**；
 *   2. 要看图但该模型已探测为不能看图 → no-vision，不发请求（没探测过就照常发，由服务端决定）；
 *   3. 发请求。给了 schema 时：
 *        - 先用格式的原生办法要求固定结构（已探测为不支持、或 schema 形状不适合时跳过这步）；
 *        - 原生办法被服务端以 400 / 422 拒绝 → 当场改用“提示词里要求 JSON”；
 *        - 取出 JSON、按 schema 校验；不合格就把错误说明发回去**重试一次**；
 *        - 仍不合格 → bad-json。
 *   4. 超时覆盖整次调用（含降级与重试）。
 * **不抛异常。** 失败一律返回 { ok: false, reason, message }，调用方据此退回规则版。
 */

import type { CallSpec, Parsed } from './adapter.ts'
import { callOnce, fail, resolveTarget, type CallCtx, type Target } from './call.ts'
import { sanitize } from './redact.ts'
import { extractJson, validateJson, type JsonSchema } from './schema.ts'
import type { AiConfig, AiDeps, ChatMessage, CompleteFail, CompleteOk, CompleteRequest, CompleteResult, Purpose } from './types.ts'

export const DEFAULT_TIMEOUTS: Readonly<Record<Purpose, number>> = Object.freeze({
  fast: 20_000,
  deep: 60_000,
  vision: 60_000,
})

/** 原生结构化被拒时，哪些状态码当作“不支持这个参数” */
const UNSUPPORTED_STATUS = new Set([400, 422])

export interface Deadline {
  ctx: CallCtx
  dispose(): void
}

/** 建一个“总截止时间 + 调用方中止”的上下文 */
export function startDeadline(
  fetchImpl: typeof fetch, timeoutMs: number, userSignal: AbortSignal | undefined, secrets: string[],
): Deadline {
  const ctrl = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => { timedOut = true; ctrl.abort() }, timeoutMs)
  const signal = userSignal ? AbortSignal.any([ctrl.signal, userSignal]) : ctrl.signal
  const ctx: CallCtx = { fetch: fetchImpl, signal, timedOut: () => timedOut, timeoutMs, secrets }
  if (userSignal) ctx.userSignal = userSignal
  return { ctx, dispose: () => clearTimeout(timer) }
}

/** 一行日志的长度上限（比错误说明宽一些，留出前缀） */
const LOG_MAX = 500

/** 日志函数：经唯一出口 sanitize（先打码再截断），日志函数自己出错也不影响调用 */
export function makeLogger(deps: AiDeps, secrets: string[]): (line: string) => void {
  return line => {
    if (!deps.log) return
    try { deps.log(sanitize(`[ai] ${line}`, secrets, LOG_MAX)) } catch { /* 忽略 */ }
  }
}

/** 提示词里要求 JSON 的那段说明 */
export function jsonInstruction(schema: JsonSchema): string {
  return '只输出一个 JSON 值，不要任何解释或多余文字。它必须符合下面的 JSON Schema：\n'
    + JSON.stringify(schema)
}

function feedback(errs: string[], secrets: string[]): string {
  /* 回喂给模型的错误说明也走唯一出口：取值不再在 schema.ts 里预先截断，这里打码后再截 */
  return '上一次的输出不符合要求：\n'
    + errs.slice(0, 10).map(e => `- ${sanitize(e, secrets, 200)}`).join('\n')
    + '\n请改正后重新输出，只输出符合结构的 JSON，不要任何其他文字。'
}

export async function complete(
  config: AiConfig, req: CompleteRequest, deps: AiDeps = {},
): Promise<CompleteResult> {
  const secrets = (config?.providers ?? []).map(p => p.apiKey ?? '').filter(Boolean)
  const log = makeLogger(deps, secrets)
  try {
    return await run(config, req, deps, secrets, log)
  } catch (e) {
    /* 兜底：理论上走不到。走到了也不能抛给调用方。 */
    const f = fail('network', `内部错误：${e instanceof Error ? e.message : String(e)}`, secrets)
    log(`${req?.purpose} 失败 ${f.reason}：${f.message}`)
    return f
  }
}

async function run(
  config: AiConfig, req: CompleteRequest, deps: AiDeps, secrets: string[], log: (l: string) => void,
): Promise<CompleteResult> {
  const now = deps.now ?? Date.now
  const t0 = now()
  const purpose = req.purpose

  const notConfigured = (why: string): CompleteFail => {
    log(`${purpose} 未配置：${why}`)
    return fail('not-configured', why, secrets)
  }

  if (!config?.enabled) return notConfigured('AI 总开关没开')
  const route = config.routes?.[purpose]
  if (!route) return notConfigured(`用途「${purpose}」没有选模型`)
  const target = resolveTarget(config, route)
  if (typeof target === 'string') return notConfigured(target)

  const label = `${purpose} → ${target.provider.name}/${target.model}`
  const cap = config.capabilities?.[target.provider.id]?.[target.model]
  const images = req.images ?? []

  if ((purpose === 'vision' || images.length > 0) && cap?.vision === false) {
    log(`${label} 不能看图`)
    return fail('no-vision', `${target.provider.name} 的 ${target.model} 不能看图`, secrets)
  }
  if (req.signal?.aborted) {
    log(`${label} 已取消`)
    return fail('aborted', '已取消', secrets)
  }

  const timeoutMs = req.timeoutMs ?? DEFAULT_TIMEOUTS[purpose]
  const dl = startDeadline(deps.fetch ?? fetch, timeoutMs, req.signal, secrets)
  try {
    const r = req.schema
      ? await structured(target, req, req.schema, cap?.structured === false, dl.ctx, log, label)
      : await plain(target, req, dl.ctx, log, label)
    if (!r.ok) {
      log(`${label} 失败 ${r.reason}${r.status ? ` ${r.status}` : ''}：${r.message}`)
      return r
    }
    const ok: CompleteOk = {
      ok: true,
      text: r.text,
      provider: target.provider.name,
      providerId: target.provider.id,
      model: target.model,
      ms: Math.max(0, now() - t0),
    }
    if (r.hasJson) ok.json = r.json
    if (r.usage) ok.usage = r.usage
    log(`${label} 完成 ${ok.ms}ms`)
    return ok
  } finally {
    dl.dispose()
  }
}

type Outcome = (Parsed & { ok: true }) | CompleteFail

function specOf(t: Target, req: CompleteRequest, messages: ChatMessage[], extra: Partial<CallSpec>): CallSpec {
  const spec: CallSpec = { model: t.model, messages, stream: false, ...extra }
  if (req.system !== undefined && spec.system === undefined) spec.system = req.system
  if (Number.isInteger(req.maxTokens) && (req.maxTokens as number) > 0) spec.maxTokens = req.maxTokens
  if (req.images?.length) spec.images = req.images
  return spec
}

async function plain(
  t: Target, req: CompleteRequest, ctx: CallCtx, log: (l: string) => void, label: string,
): Promise<Outcome> {
  const stream = !!req.stream
  const r = await callOnce(t, specOf(t, req, req.messages, { stream }), ctx, req.onDelta)
  if (!r.ok) return r
  log(`${label} HTTP ${r.status}${stream ? (r.streamed ? ' 流式' : ' 要了流式但回的是整段') : ''}`)
  return { ok: true, ...r.parsed }
}

async function structured(
  t: Target, req: CompleteRequest, schema: JsonSchema, knownUnsupported: boolean,
  ctx: CallCtx, log: (l: string) => void, label: string,
): Promise<Outcome> {
  let mode: 'native' | 'prompt' = knownUnsupported || !t.adapter.supportsNative(schema) ? 'prompt' : 'native'
  const promptSystem = [req.system, jsonInstruction(schema)].filter(Boolean).join('\n\n')
  const specFor = (m: typeof mode, messages: ChatMessage[]): CallSpec =>
    m === 'native'
      ? specOf(t, req, messages, { nativeSchema: schema })
      : specOf(t, req, messages, { system: promptSystem })

  let messages = req.messages
  let lastErrs: string[] = []
  for (let round = 0; round < 2; round++) {
    let r = await callOnce(t, specFor(mode, messages), ctx)
    if (!r.ok && mode === 'native' && r.reason === 'http' && r.status !== undefined && UNSUPPORTED_STATUS.has(r.status)) {
      log(`${label} 原生固定结构被拒（${r.message}），改用提示词要求 JSON`)
      mode = 'prompt'
      r = await callOnce(t, specFor(mode, messages), ctx)
    }
    if (!r.ok) return r

    const p = r.parsed
    const got = p.hasJson ? { ok: true as const, value: p.json } : extractJson(p.text)
    const errs = got.ok ? validateJson(schema, got.value) : [got.error]
    log(`${label} HTTP ${r.status} ${mode === 'native' ? '原生结构' : '提示词'}第 ${round + 1} 次：${errs.length ? `不合格（${errs.length} 处）` : '合格'}`)
    if (errs.length === 0) {
      const out: Outcome = { ok: true, text: p.text, json: got.ok ? got.value : undefined, hasJson: true }
      if (p.usage) out.usage = p.usage
      return out
    }
    lastErrs = errs
    messages = [
      ...req.messages,
      { role: 'assistant', content: p.text || '（空）' },
      { role: 'user', content: feedback(errs, ctx.secrets) },
    ]
  }
  return fail('bad-json', `模型输出不符合结构（已重试一次）：${lastErrs.join('；')}`, ctx.secrets)
}
