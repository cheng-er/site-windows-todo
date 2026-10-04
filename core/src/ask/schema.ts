import type { JsonSchema } from '../ai/types.ts'

/** 问答附加的 JSON Schema 限制；最终仍逐字段校验，不修改通用 AI 原语。 */
export interface AskSchema extends JsonSchema {
  minLength?: number
  maxLength?: number
  maxItems?: number
  items?: AskSchema
  properties?: Record<string, AskSchema>
}
