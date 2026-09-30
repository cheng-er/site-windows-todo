/* AI 接口层 · 适配器接口
 *
 * 一个适配器 = 一种请求格式。它只负责“形状”：地址怎么拼、鉴权头怎么写、
 * 请求体长什么样、响应和流式事件怎么读。发请求、超时、重试、校验都在 call.ts / complete.ts，
 * 两种格式共用，换一家只换地址、key、模型名。
 */

import type { ChatMessage, ImageInput, ProviderConfig, Usage } from './types.ts'
import type { JsonSchema } from './schema.ts'
import type { SseEvent } from './sse.ts'

/** 一次 HTTP 请求要带的全部内容（已经决定好是否原生结构化、是否流式） */
export interface CallSpec {
  model: string
  system?: string
  messages: ChatMessage[]
  images?: ImageInput[]
  /** 有值 = 用这种格式的原生办法要求固定结构 */
  nativeSchema?: JsonSchema
  stream: boolean
  /**
   * 输出上限。Anthropic 必填，不给时用 DEFAULT_MAX_TOKENS；
   * OpenAI 兼容只在给了时才发 `max_tokens`（见 openai.ts 注释）。
   */
  maxTokens?: number
}

export interface Parsed {
  text: string
  /** 原生结构化时，格式本身就交回了一个对象（Anthropic 的 tool_use.input） */
  json?: unknown
  hasJson: boolean
  usage?: Usage
}

export interface StreamStep {
  delta?: string
  /** 流里来了错误事件 */
  error?: string
  /** 事件格式坏了（data 不是 JSON 对象）；返工 r2 · 终验 D2 */
  invalid?: string
  /** 流正常结束（OpenAI 的 [DONE]、Anthropic 的 message_stop） */
  done?: boolean
}

export interface StreamAccumulator {
  push(ev: SseEvent): StreamStep
  result(): Parsed
  /**
   * 没收到结束事件、但连接**正常关闭**时，能否算正常结束。
   * 只有 OpenAI 兼容格式在收到过非空 finish_reason 后返回 true（返工 r2 放宽）；其余一律 false。
   */
  endedByEof(): boolean
}

export interface Adapter {
  url(p: ProviderConfig): string
  /** 不含调用方附加的 headers，由 call.ts 合并。apiKey 为空（本机免 key）时不带鉴权头。 */
  headers(apiKey: string): Record<string, string>
  body(spec: CallSpec): unknown
  /** 这个 schema 能否用原生办法要求（不能就直接走提示词） */
  supportsNative(schema: JsonSchema): boolean
  /** 认不出的响应返回 null */
  parse(json: unknown): Parsed | null
  stream(): StreamAccumulator
  /** 从错误响应体里取出一句人话；取不到返回 undefined */
  errorMessage(json: unknown): string | undefined
}

export function joinUrl(base: string, path: string): string {
  return base.trim().replace(/\/+$/, '') + path
}

/** 把图片挂到最后一条 user 消息上；没有 user 消息就补一条 */
export function withImages<T>(
  messages: ChatMessage[],
  images: ImageInput[] | undefined,
  build: (text: string, images: ImageInput[]) => T,
): (ChatMessage | { role: 'user'; content: T })[] {
  if (!images || images.length === 0) return messages.map(m => ({ role: m.role, content: m.content }))
  let idx = -1
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i]!.role === 'user') { idx = i; break }
  const out: (ChatMessage | { role: 'user'; content: T })[] = messages.map(m => ({ role: m.role, content: m.content }))
  if (idx < 0) out.push({ role: 'user', content: build('', images) })
  else out[idx] = { role: 'user', content: build(messages[idx]!.content, images) }
  return out
}

export const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

export const num = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined
