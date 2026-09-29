/* AI 接口层 · 能力探测 probe(config, ref, deps)（任务单 §2.8）
 *
 * “测试一下”按钮背后的逻辑。依次四项，**每项失败只把这一项记成 false**，不影响其他项：
 *   1. 普通问一句：能不能用、用了多久（ok、latencyMs）；
 *   2. 固定结构：只试原生办法、不降级、不重试——要知道的就是“原生办法行不行”；
 *   3. 看图：发一张内置的 1×1 PNG，服务端正常应答就算能看图；
 *   4. 流式：服务端真的回了 text/event-stream 且至少来了一片文字才算。
 * 总时长受一个截止时间控制（默认 60 秒），到点后剩下的项不再发请求、直接记 false。
 * 探测**不看总开关和用途路由**：用户在设置页填好 key 就能先测，再决定用不用。
 * 结果由调用方存进 AiConfig.capabilities[providerId][model]。
 */

import type { CallSpec } from './adapter.ts'
import { DEFAULT_MAX_TOKENS } from './anthropic.ts'
import { callOnce, resolveTarget } from './call.ts'
import { makeLogger, startDeadline } from './complete.ts'
import { validateJson, type JsonSchema } from './schema.ts'
import type { AiConfig, AiDeps, Capability, ModelRef } from './types.ts'

/** 1×1 红色像素 PNG（RGB，已校验 CRC） */
export const PROBE_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC'

export const DEFAULT_PROBE_TIMEOUT = 60_000

const PROBE_SCHEMA: JsonSchema = {
  type: 'object',
  properties: { ok: { type: 'boolean' } },
  required: ['ok'],
  additionalProperties: false,
}

/**
 * 探测时 Anthropic 的 max_tokens：回一句话足够，不必按默认值占额度。
 * 只对 Anthropic 发——OpenAI 兼容一边沿用“不传就不发”，免得 o 系列因为 max_tokens 被拒、误判成不可用。
 */
export const PROBE_MAX_TOKENS = Math.min(256, DEFAULT_MAX_TOKENS)

export interface ProbeOptions {
  /** 四项合计的总时长上限 */
  timeoutMs?: number
  signal?: AbortSignal
}

export async function probe(
  config: AiConfig, ref: ModelRef, deps: AiDeps = {}, opts: ProbeOptions = {},
): Promise<Capability> {
  const now = deps.now ?? Date.now
  const secrets = (config?.providers ?? []).map(p => p.apiKey ?? '').filter(Boolean)
  const log = makeLogger(deps, secrets)
  const cap: Capability = {
    ok: false, latencyMs: null, structured: false, vision: false, stream: false,
    checkedAt: new Date(now()).toISOString(),
  }

  const target = resolveTarget(config, ref)
  if (typeof target === 'string') {
    cap.error = target
    log(`探测 ${ref.providerId}/${ref.model} 未配置：${target}`)
    return cap
  }
  const label = `探测 ${target.provider.name}/${target.model}`
  const dl = startDeadline(deps.fetch ?? fetch, opts.timeoutMs ?? DEFAULT_PROBE_TIMEOUT, opts.signal, secrets)
  const ctx = dl.ctx
  const base = (over: Partial<CallSpec>): CallSpec => ({
    model: target.model,
    messages: [{ role: 'user', content: '这是一次连通性测试，请只回复 OK。' }],
    stream: false,
    ...(target.provider.format === 'anthropic' && { maxTokens: PROBE_MAX_TOKENS }),
    ...over,
  })

  try {
    /* 1. 普通问一句 */
    const t0 = now()
    const r1 = await callOnce(target, base({}), ctx)
    if (r1.ok) {
      cap.ok = true
      cap.latencyMs = Math.max(0, now() - t0)
    } else {
      cap.error = r1.message
    }
    log(`${label} 普通问答：${r1.ok ? `可用 ${cap.latencyMs}ms` : `${r1.reason} ${r1.message}`}`)

    /* 2. 固定结构（只试原生） */
    if (target.adapter.supportsNative(PROBE_SCHEMA)) {
      const r2 = await callOnce(target, base({
        messages: [{ role: 'user', content: '这是一次结构化输出测试，请按给定结构返回 {"ok": true}。' }],
        nativeSchema: PROBE_SCHEMA,
      }), ctx)
      if (r2.ok) {
        const v = r2.parsed.hasJson ? r2.parsed.json : tryJson(r2.parsed.text)
        cap.structured = validateJson(PROBE_SCHEMA, v).length === 0
      }
      log(`${label} 固定结构：${cap.structured ? '支持' : r2.ok ? '回了但不合格' : `${r2.reason} ${r2.message}`}`)
    }

    /* 3. 看图 */
    const r3 = await callOnce(target, base({
      messages: [{ role: 'user', content: '这张图是什么颜色？用一个词回答。' }],
      images: [{ mediaType: 'image/png', data: PROBE_PNG_BASE64 }],
    }), ctx)
    cap.vision = r3.ok
    log(`${label} 看图：${r3.ok ? '支持' : `${r3.reason} ${r3.message}`}`)

    /* 4. 流式 */
    let pieces = 0
    const r4 = await callOnce(target, base({ stream: true }), ctx, () => { pieces++ })
    cap.stream = r4.ok && r4.streamed && pieces > 0
    log(`${label} 流式：${cap.stream ? '支持' : r4.ok ? '服务端没有按流式回' : `${r4.reason} ${r4.message}`}`)
  } finally {
    dl.dispose()
  }
  return cap
}

function tryJson(s: string): unknown {
  try { return JSON.parse(s) } catch { return undefined }
}
