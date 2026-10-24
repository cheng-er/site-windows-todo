/* 筛选条件。可序列化成 JSON 存起来 = 保存的筛选。
 * 落地时这个结构直接进库（电脑本地表，不同步）。 */

import type { CanonicalStatus, CanonicalType, IssueCategory, Item, Priority, Severity } from '../types'
import { TYPE_LABEL, STATUS_LABEL, SEVERITY_LABEL } from '../types'
import { effectiveTypesForSide, type ItemSide } from '@core/domain/item-types.ts'

export interface Filter {
  types?: CanonicalType[]
  statuses?: CanonicalStatus[]
  categories?: IssueCategory[]
  severities?: Severity[]
  priority?: Priority
  /** 'has' 有截止 · 'none' 无截止 · 'overdue' 已逾期 */
  due?: 'has' | 'none' | 'overdue'
  tag?: string
  /** undefined 不限，null 未分配；绑定由 local-only 映射提供，Item 不加字段。 */
  projectId?: string | null
}

export interface SavedFilter {
  id: string
  name: string
  filter: Filter
}

/** 生效条件和标签共用此结果；编辑、保存仍使用原条件。 */
export const filterForSide = (filter: Filter, side: ItemSide): Filter =>
  ({ ...filter, types: effectiveTypesForSide(filter.types, side) })

export const isEmptyFilter = (f: Filter) =>
  !f.types?.length && !f.statuses?.length && !f.categories?.length &&
  !f.severities?.length && !f.priority && !f.due && !f.tag && f.projectId === undefined

export function matches(it: Item, f: Filter, today: string, bindings: Record<string, string> = {}): boolean {
  if (f.projectId !== undefined && (bindings[it.id] ?? null) !== f.projectId) return false
  if (f.types?.length && !f.types.includes(it.type)) return false
  if (f.statuses?.length && !f.statuses.includes(it.status)) return false
  if (f.categories?.length && !(it.category && f.categories.includes(it.category))) return false
  if (f.severities?.length && !(it.severity && f.severities.includes(it.severity))) return false
  if (f.priority && it.priority !== f.priority) return false
  if (f.tag && !it.tags.includes(f.tag)) return false
  if (f.due === 'has' && !it.dueAt) return false
  if (f.due === 'none' && it.dueAt) return false
  if (f.due === 'overdue' && !(it.dueAt && it.dueAt < today && it.status !== 'DONE')) return false
  return true
}

export type ChipKey = 'types' | 'statuses' | 'categories' | 'severities' | 'priority' | 'due' | 'tag' | 'projectId'

/** 和 chips() 同顺序、同文字，多带一个键供「去掉这一条」使用。 */
export function chipEntries(f: Filter, projectNames: Readonly<Record<string, string>> = {}): { key: ChipKey; label: string }[] {
  const out: { key: ChipKey; label: string }[] = []
  if (f.types?.length) out.push({ key: 'types', label: f.types.map(t => TYPE_LABEL[t]).join('／') })
  if (f.statuses?.length) out.push({ key: 'statuses', label: f.statuses.map(s => STATUS_LABEL[s]).join('／') })
  if (f.categories?.length) out.push({ key: 'categories', label: f.categories.join('／') })
  if (f.severities?.length) out.push({ key: 'severities', label: f.severities.map(s => `严重度${SEVERITY_LABEL[s]}`).join('／') })
  if (f.priority === 'high') out.push({ key: 'priority', label: '高优先级' })
  if (f.due === 'has') out.push({ key: 'due', label: '有截止' })
  if (f.due === 'none') out.push({ key: 'due', label: '无截止' })
  if (f.due === 'overdue') out.push({ key: 'due', label: '已逾期' })
  if (f.tag) out.push({ key: 'tag', label: `#${f.tag}` })
  if (f.projectId !== undefined) out.push({ key: 'projectId', label: f.projectId === null ? '未分配' : projectNames[f.projectId] ?? '工程不存在' })
  return out
}

/** 条件的人话描述，用于页头 chips 和「存为清单」的默认名。 */
export function chips(f: Filter): string[] { return chipEntries(f).map(c => c.label) }

export function withoutChip(f: Filter, key: ChipKey): Filter {
  const next = { ...f }
  delete next[key]
  return next
}

export const suggestName = (f: Filter) => chips(f).join(' · ') || '新清单'
