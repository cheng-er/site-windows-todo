import type { CanonicalType, Item, ItemDomain } from '../types.ts'
import type { CompleteFail } from '../ai/types.ts'

export type AskSide = ItemDomain | 'all'
export interface AskInput { text: string; side: AskSide; expand?: boolean; searchOnly?: boolean }
export const ASK_DATE_FIELDS = ['planDate', 'dueAt', 'businessDate', 'updatedAtMs'] as const
export const ASK_SORTS = ['dueAt', 'updatedAtMs', 'planDate'] as const
export interface AskQuery {
  keywords: string[]
  domain: AskSide
  types: CanonicalType[]
  status: 'open' | 'done' | 'any'
  dateField: typeof ASK_DATE_FIELDS[number] | null
  from: string | null
  to: string | null
  sort: typeof ASK_SORTS[number] | null
}
export interface AskSource { id: string; reason: string }
export interface AskUsage {
  count: number
  categories: string[]
  provider?: string
  model?: string
}
/** items 仅回本机 renderer 展示；绝不直接作为 AI 请求体。 */
export interface AskResult {
  mode: 'answer' | 'not-found' | 'search' | 'fallback'
  question: string
  query: AskQuery
  expanded: boolean
  answer: string
  sources: AskSource[]
  items: Item[]
  usage: AskUsage
  fail?: CompleteFail
  queryFail?: CompleteFail
  searchReason?: 'not-configured' | 'user-choice'
}

export const askScopeName = (side: AskSide, expanded = false): string =>
  expanded ? '日常＋工程' : { work: '工程', daily: '日常', all: '全部' }[side]
