/* AI 接口层 · 类型（P2 第 1 条，设计见 docs/history/p2/api-layer/P2-AI接口层-任务单.md §2.3、§2.5）
 *
 * 这一层只管“把一次请求发给某一家的某个模型，拿回文字或 JSON”，
 * 不存 key、不接 RPC、不碰数据库。失败一律以返回值交回调用方，由调用方退回规则版。
 */

import type { JsonSchema } from './schema.ts'

export type { JsonSchema }

/** 两种请求格式：OpenAI 兼容的 Chat Completions，Anthropic 的 Messages API */
export type ApiFormat = 'openai' | 'anthropic'

/** 三种用途：快的（随手记识别、四象限体检）、深的（问 AI、日报、排序）、看图的（截图识别） */
export type Purpose = 'fast' | 'deep' | 'vision'

export interface ProviderConfig {
  id: string
  /** 显示名，回答卡片底部写“用了哪家”就用它 */
  name: string
  format: ApiFormat
  /**
   * 按各自官方 SDK 的约定填：
   *   - openai：带版本前缀，例如 `https://api.deepseek.com`、`https://api.openai.com/v1`，
   *     本层在后面拼 `/chat/completions`；
   *   - anthropic：不带 `/v1`，例如 `https://api.anthropic.com`，本层在后面拼 `/v1/messages`。
   */
  baseUrl: string
  apiKey?: string
  /** 附加请求头（例如 OpenRouter 的 HTTP-Referer）。不要把 key 放这里——放了也会被打码，但鉴权头由本层按格式生成。 */
  headers?: Record<string, string>
}

export interface ModelRef {
  providerId: string
  model: string
}

/** “测试一下”的结果，按“哪一家的哪个模型”记录 */
export interface Capability {
  /** 普通问一句能不能用 */
  ok: boolean
  /** 普通问一句用了多久；没问成功时是 null */
  latencyMs: number | null
  /** 能不能按固定 JSON 结构输出（原生方式） */
  structured: boolean
  vision: boolean
  /** 能不能边生成边显示 */
  stream: boolean
  /** ISO 时间 */
  checkedAt: string
  /** 普通问答失败时的原因（已打码） */
  error?: string
}

/** capabilities[providerId][model] */
export type CapabilityTable = Record<string, Record<string, Capability>>

export interface AiConfig {
  /** 总开关。关着就一个请求都不发。 */
  enabled: boolean
  providers: ProviderConfig[]
  routes: Record<Purpose, ModelRef | null>
  capabilities: CapabilityTable
}

export interface ChatMessage {
  role: 'user' | 'assistant'
  content: string
}

export interface ImageInput {
  mediaType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp'
  /** base64，不带 `data:` 前缀 */
  data: string
}

export interface CompleteRequest {
  purpose: Purpose
  system?: string
  messages: ChatMessage[]
  /** 附在最后一条 user 消息上 */
  images?: ImageInput[]
  /** 给了就要求按这个结构输出 JSON，结果放在 `json` */
  schema?: JsonSchema
  /**
   * 边生成边回调 onDelta。**给了 schema 时忽略**：结构化结果要整段校验，
   * 而且校验不合格会重试，分片回调会把两次输出混在一起。
   */
  stream?: boolean
  onDelta?: (text: string) => void
  /**
   * 输出 token 上限（正整数）。Anthropic 不传时用 4096；
   * OpenAI 兼容只在传了时才发 max_tokens，不传就用服务端默认。非正整数时忽略。
   */
  maxTokens?: number
  /** 整次调用（含降级与重试）的总时长上限；默认见 DEFAULT_TIMEOUTS */
  timeoutMs?: number
  signal?: AbortSignal
}

export interface Usage {
  inputTokens?: number
  outputTokens?: number
}

export interface CompleteOk {
  ok: true
  /** 模型输出的原文；结构化请求时是 JSON 原文 */
  text?: string
  json?: unknown
  /** 服务商显示名 */
  provider: string
  providerId: string
  model: string
  usage?: Usage
  ms: number
}

export type FailReason =
  | 'not-configured'
  | 'no-vision'
  | 'timeout'
  | 'http'
  | 'network'
  | 'bad-json'
  | 'aborted'

export interface CompleteFail {
  ok: false
  reason: FailReason
  /** 给人看的说明，已打码 */
  message: string
  /** reason 为 http 时的状态码 */
  status?: number
}

export type CompleteResult = CompleteOk | CompleteFail

export interface AiDeps {
  /** 默认用全局 fetch；测试时注入 */
  fetch?: typeof fetch
  /** 默认 Date.now */
  now?: () => number
  /** 一行一条的日志；内容一律先打码 */
  log?: (line: string) => void
}
