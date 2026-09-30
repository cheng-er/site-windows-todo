/* AI 接口层 · OpenAI 兼容格式（Chat Completions）
 *
 * 依据（2026-09-29 查证）：
 *   - 请求 / 响应 / 图片内容块：https://developers.openai.com/api/reference/resources/chat
 *     POST {baseUrl}/chat/completions，`Authorization: Bearer <key>`；
 *     图片：`{ type: 'image_url', image_url: { url } }`，url 可以是 base64 data URL；
 *     usage：prompt_tokens / completion_tokens / total_tokens。
 *   - 流式事件：https://developers.openai.com/api/reference/resources/chat/subresources/completions/streaming-events
 *     每个 `data:` 是一个 chat.completion.chunk，文字在 choices[0].delta.content，
 *     以 `data: [DONE]` 结束；stream_options.include_usage 为 true 时最后一片 choices 为空、带 usage。
 *   - 固定结构：https://developers.openai.com/api/docs/guides/structured-outputs
 *     `response_format: { type: 'json_schema', json_schema: { name, schema, strict } }`，
 *     结果是 choices[0].message.content 里的 JSON 文本。strict 为 true 要求每个 object
 *     都有 additionalProperties: false 且字段全部 required，不满足时给 false（见 schema.ts isStrictCompatible）。
 *
 * 输出上限（返工 r1）：只有调用方给了 req.maxTokens 才发，字段用 `max_tokens`。
 *   - 选 max_tokens 而不是 max_completion_tokens：OpenAI 参考页把前者标为弃用、并注明它不兼容 o 系列，
 *     但各家兼容服务（DeepSeek、Kimi、通义、智谱、豆包、Ollama 等）普遍只认 max_tokens；
 *   - 不给时不发、不套 4096 默认值：一旦默认发送，OpenAI 的 o 系列会对每个请求都回 400，
 *     推理模型的思考 token 也可能把 4096 吃光。
 */

import { isObj, joinUrl, num, withImages, type Adapter, type CallSpec, type Parsed, type StreamAccumulator } from './adapter.ts'
import { isStrictCompatible, type JsonSchema } from './schema.ts'
import type { ImageInput, ProviderConfig, Usage } from './types.ts'

const SCHEMA_NAME = 'result'

function usageOf(u: unknown): Usage | undefined {
  if (!isObj(u)) return undefined
  const inputTokens = num(u.prompt_tokens)
  const outputTokens = num(u.completion_tokens)
  if (inputTokens === undefined && outputTokens === undefined) return undefined
  return { ...(inputTokens !== undefined && { inputTokens }), ...(outputTokens !== undefined && { outputTokens }) }
}

const imageParts = (text: string, images: ImageInput[]) => [
  ...(text ? [{ type: 'text', text }] : []),
  ...images.map(i => ({ type: 'image_url', image_url: { url: `data:${i.mediaType};base64,${i.data}` } })),
]

export const openaiAdapter: Adapter = {
  url: (p: ProviderConfig) => joinUrl(p.baseUrl, '/chat/completions'),

  headers: (apiKey: string) => ({
    'Content-Type': 'application/json',
    ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
  }),

  body(spec: CallSpec) {
    const messages = [
      ...(spec.system ? [{ role: 'system', content: spec.system }] : []),
      ...withImages(spec.messages, spec.images, imageParts),
    ]
    return {
      model: spec.model,
      messages,
      ...(spec.maxTokens !== undefined && { max_tokens: spec.maxTokens }),
      ...(spec.stream && { stream: true, stream_options: { include_usage: true } }),
      ...(spec.nativeSchema && {
        response_format: {
          type: 'json_schema',
          json_schema: { name: SCHEMA_NAME, schema: spec.nativeSchema, strict: isStrictCompatible(spec.nativeSchema) },
        },
      }),
    }
  },

  supportsNative: (_schema: JsonSchema) => true,

  parse(json: unknown): Parsed | null {
    if (!isObj(json) || !Array.isArray(json.choices)) return null
    const first = json.choices[0]
    if (!isObj(first) || !isObj(first.message)) return null
    const msg = first.message
    const text = typeof msg.content === 'string' ? msg.content
      : typeof msg.refusal === 'string' ? msg.refusal : ''
    const usage = usageOf(json.usage)
    return { text, hasJson: false, ...(usage && { usage }) }
  },

  stream(): StreamAccumulator {
    let text = ''
    let usage: Usage | undefined
    /* 返工 r2 放宽（设计方决定）：finish_reason 是模型给出的结束信号。
     * 收到过非空 finish_reason、之后连接正常关闭（中途没有报错、没有断流），即使没有 [DONE] 也算正常结束。
     * 仍然继续读到 EOF：include_usage 的 usage 分片在 finish_reason 之后才来。 */
    let finished = false
    return {
      push(ev) {
        if (ev.data === '[DONE]') return { done: true }
        let j: unknown
        try { j = JSON.parse(ev.data) } catch { return { invalid: `data 不是 JSON：${ev.data}` } }
        if (!isObj(j)) return { invalid: `data 不是 JSON 对象：${ev.data}` }
        if (isObj(j.error)) return { error: String(j.error.message ?? '流式响应里出现错误') }
        usage = usageOf(j.usage) ?? usage
        const c = Array.isArray(j.choices) ? j.choices[0] : undefined
        if (isObj(c) && typeof c.finish_reason === 'string' && c.finish_reason !== '') finished = true
        const delta = isObj(c) && isObj(c.delta) && typeof c.delta.content === 'string' ? c.delta.content : ''
        if (!delta) return {}
        text += delta
        return { delta }
      },
      result: () => ({ text, hasJson: false, ...(usage && { usage }) }),
      endedByEof: () => finished,
    }
  },

  errorMessage(json: unknown) {
    if (!isObj(json)) return undefined
    if (isObj(json.error) && typeof json.error.message === 'string') return json.error.message
    if (typeof json.error === 'string') return json.error
    if (typeof json.message === 'string') return json.message
    return undefined
  },
}
