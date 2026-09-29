/* AI 接口层 · 对外出口
 *
 * 调用方只从这里取：complete（发一次请求）、probe（测试一下）、PRESETS（预设模板）以及类型。
 * 适配器、SSE、打码是内部细节。
 */

export { complete, DEFAULT_TIMEOUTS } from './complete.ts'
export { probe, PROBE_PNG_BASE64, PROBE_MAX_TOKENS, DEFAULT_PROBE_TIMEOUT, type ProbeOptions } from './probe.ts'
export { DEFAULT_MAX_TOKENS } from './anthropic.ts'
export { isLocalHost } from './call.ts'
export { PRESETS, providerFromPreset, type ProviderPreset } from './presets.ts'
export { validateJson, extractJson, type JsonSchema, type JsonType } from './schema.ts'
export type {
  AiConfig, AiDeps, ApiFormat, Capability, CapabilityTable, ChatMessage, CompleteFail, CompleteOk,
  CompleteRequest, CompleteResult, FailReason, ImageInput, ModelRef, ProviderConfig, Purpose, Usage,
} from './types.ts'
