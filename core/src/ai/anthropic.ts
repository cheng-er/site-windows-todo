/* AI 接口层 · Anthropic 格式（Messages API）
 *
 * 依据（2026-09-29 查证）：
 *   - 请求 / 响应：https://platform.claude.com/docs/en/api/messages
 *     POST {baseUrl}/v1/messages；必填 model、max_tokens、messages；system 是顶层字段；
 *     响应 content 是块数组（text / tool_use），usage 是 input_tokens / output_tokens。
 *   - 鉴权头：https://platform.claude.com/docs/en/api/overview
 *     `anthropic-version: 2023-06-01` 必填；key 用 `x-api-key`。
 *     概览页写明 `Authorization: Bearer` 也可以、x-api-key 是“legacy fallback, still supported”。
 *     这里仍用 x-api-key：Messages API 参考页的示例就是它，而且各家“Anthropic 兼容”地址
 *     （例如 DeepSeek 的 https://api.deepseek.com/anthropic）普遍按它鉴权，兼容面更大。
 *   - 图片：同上 messages 页，`{ type: 'image', source: { type: 'base64', media_type, data } }`，
 *     放在文字块前面。
 *   - 流式：https://platform.claude.com/docs/en/build-with-claude/streaming
 *     事件顺序 message_start → (content_block_start → content_block_delta* → content_block_stop)*
 *     → message_delta → message_stop，中间可能夹 ping；出错时来 `event: error`。
 *     文字在 text_delta.text；usage 的 input 在 message_start，output 在 message_delta（累计值）。
 *     未知事件类型要容忍。
 *   - 固定结构：用**强制调用一个工具**，工具的 input_schema 就是要的结构，
 *     `tool_choice: { type: 'tool', name }`，结果取 tool_use 块的 input。
 *     官方当前另有 `output_config.format`（Structured Outputs，已 GA，
 *     https://platform.claude.com/docs/en/build-with-claude/structured-outputs）。没选它的理由：
 *       1. 它只支持较新的一批模型，老模型直接 400；
 *       2. 它要求每个 object 都写 additionalProperties: false；
 *       3. 各家“Anthropic 兼容”地址大多只实现了 tools，没实现 output_config。
 *     强制工具调用覆盖面更大，但**并非所有模型都支持**（返工 r2 更正，依据终验 N1）：
 *     https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools#forcing-tool-use
 *     写明 Claude Opus 5.5、Sonnet 5.5、Fable 5.1、Mythos 5.1 对 tool_choice 的 any / tool 一律回 400，
 *     手动开启 extended thinking 时也不支持（本层不开 thinking）。这些模型上本层会先吃一次 400、
 *     再降级为提示词；“测试一下”后 capabilities.structured 记为 false，之后直接走提示词、不再白发。
 *     注意 structured=false 只表示“本层选的原生方式（强制工具）不可用”，不代表该模型没有别的结构化输出能力。
 *     不保证约束解码，但本层反正会自己校验、不合格重试一次。
 *     限制：工具的 input_schema 必须是 object，所以根不是 object 的 schema 直接走提示词。
 */

import { isObj, joinUrl, num, withImages, type Adapter, type CallSpec, type Parsed, type StreamAccumulator } from './adapter.ts'
import type { JsonSchema } from './schema.ts'
import type { ImageInput, ProviderConfig, Usage } from './types.ts'

export const ANTHROPIC_VERSION = '2023-06-01'
export const DEFAULT_MAX_TOKENS = 4096
const TOOL_NAME = 'submit_result'

const imageBlocks = (text: string, images: ImageInput[]) => [
  ...images.map(i => ({ type: 'image', source: { type: 'base64', media_type: i.mediaType, data: i.data } })),
  ...(text ? [{ type: 'text', text }] : []),
]

function usageOf(u: unknown): Usage | undefined {
  if (!isObj(u)) return undefined
  const inputTokens = num(u.input_tokens)
  const outputTokens = num(u.output_tokens)
  if (inputTokens === undefined && outputTokens === undefined) return undefined
  return { ...(inputTokens !== undefined && { inputTokens }), ...(outputTokens !== undefined && { outputTokens }) }
}

const rootIsObject = (s: JsonSchema): boolean =>
  s.type === 'object' || (s.type === undefined && s.properties !== undefined)

export const anthropicAdapter: Adapter = {
  url: (p: ProviderConfig) => joinUrl(p.baseUrl, '/v1/messages'),

  headers: (apiKey: string) => ({
    'Content-Type': 'application/json',
    ...(apiKey ? { 'x-api-key': apiKey } : {}),
    'anthropic-version': ANTHROPIC_VERSION,
  }),

  body(spec: CallSpec) {
    return {
      model: spec.model,
      max_tokens: spec.maxTokens ?? DEFAULT_MAX_TOKENS,
      ...(spec.system ? { system: spec.system } : {}),
      messages: withImages(spec.messages, spec.images, imageBlocks),
      ...(spec.stream && { stream: true }),
      ...(spec.nativeSchema && {
        tools: [{
          name: TOOL_NAME,
          description: '按规定的结构提交结果。',
          input_schema: spec.nativeSchema,
        }],
        tool_choice: { type: 'tool', name: TOOL_NAME },
      }),
    }
  },

  supportsNative: rootIsObject,

  parse(json: unknown): Parsed | null {
    if (!isObj(json) || !Array.isArray(json.content)) return null
    let text = ''
    let out: Parsed = { text: '', hasJson: false }
    for (const b of json.content) {
      if (!isObj(b)) continue
      if (b.type === 'text' && typeof b.text === 'string') text += b.text
      else if (b.type === 'tool_use' && !out.hasJson) out = { text: '', json: b.input, hasJson: true }
    }
    out.text = out.hasJson ? JSON.stringify(out.json) : text
    const usage = usageOf(json.usage)
    if (usage) out.usage = usage
    return out
  },

  stream(): StreamAccumulator {
    let text = ''
    let toolJson = ''
    let hasTool = false
    let inputTokens: number | undefined
    let outputTokens: number | undefined
    return {
      push(ev) {
        let j: unknown
        try { j = JSON.parse(ev.data) } catch { return { invalid: `data 不是 JSON：${ev.data}` } }
        if (!isObj(j)) return { invalid: `data 不是 JSON 对象：${ev.data}` }
        const type = typeof j.type === 'string' ? j.type : ev.event
        switch (type) {
          case 'message_start': {
            const u = isObj(j.message) ? usageOf(j.message.usage) : undefined
            if (u?.inputTokens !== undefined) inputTokens = u.inputTokens
            return {}
          }
          case 'content_block_start':
            if (isObj(j.content_block) && j.content_block.type === 'tool_use') hasTool = true
            return {}
          case 'content_block_delta': {
            const d = j.delta
            if (!isObj(d)) return {}
            if (d.type === 'text_delta' && typeof d.text === 'string' && d.text) {
              text += d.text
              return { delta: d.text }
            }
            if (d.type === 'input_json_delta' && typeof d.partial_json === 'string') toolJson += d.partial_json
            return {}
          }
          case 'message_delta': {
            const u = usageOf(j.usage)
            if (u?.outputTokens !== undefined) outputTokens = u.outputTokens
            return {}
          }
          case 'message_stop':
            return { done: true }
          case 'error': {
            const e = isObj(j.error) ? j.error : {}
            return { error: `${String(e.type ?? 'error')}: ${String(e.message ?? '')}` }
          }
          default:
            return {}   // ping 与将来新增的事件类型：忽略
        }
      },
      result() {
        const usage: Usage = {
          ...(inputTokens !== undefined && { inputTokens }),
          ...(outputTokens !== undefined && { outputTokens }),
        }
        const hasUsage = inputTokens !== undefined || outputTokens !== undefined
        if (hasTool) {
          let json: unknown
          let ok = true
          try { json = JSON.parse(toolJson || '{}') } catch { ok = false }
          if (ok) return { text: toolJson, json, hasJson: true, ...(hasUsage && { usage }) }
        }
        return { text, hasJson: false, ...(hasUsage && { usage }) }
      },
      /* Anthropic 不放宽：只认 message_stop */
      endedByEof: () => false,
    }
  },

  errorMessage(json: unknown) {
    if (!isObj(json)) return undefined
    if (isObj(json.error)) {
      const t = typeof json.error.type === 'string' ? json.error.type : ''
      const m = typeof json.error.message === 'string' ? json.error.message : ''
      return [t, m].filter(Boolean).join(': ') || undefined
    }
    if (typeof json.message === 'string') return json.message
    return undefined
  },
}
