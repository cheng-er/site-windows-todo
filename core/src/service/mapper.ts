/* items 行 ⇄ Item 对象
 *
 * 数据库是 snake_case ＋ 扁平 ＋ JSON 文本列，领域对象是 camelCase ＋ 结构化。
 * 转换集中在这一个文件，别散到查询里——散了就会出现
 * 「这条路径转了 photos，那条忘了」这类只在特定视图暴露的 bug。
 */

import type { Item, Step, RepeatRule, TimelineEntry } from '../types.ts'

/** items 表的一行。列名与 `core/schema/001-init.sql` 一一对应。 */
export interface ItemRow {
  id: string
  canonical_type: string
  canonical_status: string
  text: string
  business_date: string
  created_by: string
  created_at_ms: number
  updated_at_ms: number
  /** 查询投影，非 items 表列。 */
  local_updated_at_ms?: number | null
  status_updated_at_ms: number
  due_at: string | null
  due_updated_at_ms: number | null
  remind_at: string | null
  remind_updated_at_ms: number | null
  photos: string
  category: string | null
  result: string | null
  closed_at_ms: number | null
  closed_by: string | null
  severity: string | null
  priority: string | null
  tags: string
  next_steps: string
  note: string | null
  my_day_date: string | null
  repeat_rule: string | null
  /** v2 新增。NOT NULL，取值由列级 CHECK 限定为 'work' / 'daily'。 */
  domain: string
  domain_updated_at_ms: number
  domain_updated_by: 'pc' | 'sj'
  domain_asserted: number
  my_day_updated_at_ms: number
  my_day_updated_by: 'pc' | 'sj'
  my_day_asserted: number
  my_day_outbound_paused: number
  /** v4 新增。NOT NULL，列级 CHECK 限定 0 / 1；电脑本地，不进同步。 */
  manual_urgent: number
}

/** JSON 列解析。**坏数据不抛异常，退化成空**——
 *  一条脏记录不该让整个列表打不开。真有坏数据 verify.mjs 会照出来。 */
function jsonOr<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback
  try { return JSON.parse(raw) as T } catch { return fallback }
}

const undef = <T>(v: T | null): T | undefined => (v === null ? undefined : v)

/** 利用已有 (item_id, at_ms) 索引取本机审计时间，不新增 schema 列。 */
export const LOCAL_UPDATED_PROJECTION = "(SELECT MAX(at_ms) FROM edit_log WHERE item_id = i.id AND source <> 'maintenance') AS local_updated_at_ms"

/** 展示更新时间独立于内容 LWW；旧内存对象没有投影时仍可使用现有字段版本。 */
export function localUpdatedAt(item: Item): number {
  return Math.max(item.createdAtMs, item.updatedAtMs, item.statusUpdatedAtMs,
    item.dueUpdatedAtMs ?? 0, item.remindUpdatedAtMs ?? 0,
    item.domainUpdatedAtMs ?? 0, item.myDayUpdatedAtMs ?? 0, item.localUpdatedAtMs ?? 0)
}

export function rowToItem(r: ItemRow, timeline: TimelineEntry[] = []): Item {
  const item: Item = {
    id: r.id,
    type: r.canonical_type as Item['type'],
    status: r.canonical_status as Item['status'],
    text: r.text,
    businessDate: r.business_date,
    createdBy: r.created_by,
    createdAtMs: r.created_at_ms,
    updatedAtMs: r.updated_at_ms,
    localUpdatedAtMs: r.local_updated_at_ms ?? undefined,
    statusUpdatedAtMs: r.status_updated_at_ms,
    dueAt: undef(r.due_at),
    dueUpdatedAtMs: undef(r.due_updated_at_ms),
    remindAt: undef(r.remind_at),
    remindUpdatedAtMs: undef(r.remind_updated_at_ms),
    photos: jsonOr<string[]>(r.photos, []),
    category: undef(r.category) as Item['category'],
    result: undef(r.result),
    closedAtMs: undef(r.closed_at_ms),
    closedBy: undef(r.closed_by),
    severity: undef(r.severity) as Item['severity'],
    priority: (undef(r.priority) as Item['priority']) ?? 'normal',
    manualUrgent: r.manual_urgent === 1,
    tags: jsonOr<string[]>(r.tags, []),
    steps: jsonOr<Step[]>(r.next_steps, []),
    note: undef(r.note),
    myDayDate: undef(r.my_day_date),
    repeat: r.repeat_rule ? jsonOr<RepeatRule | undefined>(r.repeat_rule, undefined) : undefined,
    domain: r.domain as Item['domain'],
    domainUpdatedAtMs: r.domain_updated_at_ms, domainUpdatedBy: r.domain_updated_by,
    domainAsserted: r.domain_asserted, myDayUpdatedAtMs: r.my_day_updated_at_ms,
    myDayUpdatedBy: r.my_day_updated_by, myDayAsserted: r.my_day_asserted,
    myDayOutboundPaused: r.my_day_outbound_paused,
    timeline,
  }
  item.localUpdatedAtMs = localUpdatedAt(item)
  return item
}

/** Item 的字段名 → items 的列名。
 *  **只列可写字段**——id / createdAtMs / createdBy 不在这里，它们建后不改。 */
export const FIELD_TO_COLUMN: Record<string, string> = {
  type: 'canonical_type',
  status: 'canonical_status',
  text: 'text',
  businessDate: 'business_date',
  updatedAtMs: 'updated_at_ms',
  statusUpdatedAtMs: 'status_updated_at_ms',
  dueAt: 'due_at',
  dueUpdatedAtMs: 'due_updated_at_ms',
  remindAt: 'remind_at',
  remindUpdatedAtMs: 'remind_updated_at_ms',
  photos: 'photos',
  category: 'category',
  result: 'result',
  closedAtMs: 'closed_at_ms',
  closedBy: 'closed_by',
  severity: 'severity',
  priority: 'priority',
  manualUrgent: 'manual_urgent',
  tags: 'tags',
  steps: 'next_steps',
  note: 'note',
  myDayDate: 'my_day_date',
  repeat: 'repeat_rule',
  domain: 'domain',
  domainUpdatedAtMs: 'domain_updated_at_ms', domainUpdatedBy: 'domain_updated_by', domainAsserted: 'domain_asserted',
  myDayUpdatedAtMs: 'my_day_updated_at_ms', myDayUpdatedBy: 'my_day_updated_by', myDayAsserted: 'my_day_asserted',
  myDayOutboundPaused: 'my_day_outbound_paused',
}

/** 这几个字段在库里是 JSON 文本 */
const JSON_FIELDS = new Set(['photos', 'tags', 'steps', 'repeat'])

/** 领域值 → 可绑定的 SQL 值 */
export function toSqlValue(field: string, value: unknown): string | number | null {
  if (field === 'priority') {
    if (value === undefined || value === null || value === 'normal') return null
    if (value === 'high') return 'high'
    throw new Error('priority 只能编码为 high 或 NULL')
  }
  if (field === 'manualUrgent') {
    if (value === true) return 1
    if (value === false || value === undefined || value === null) return 0
    throw new Error('manualUrgent 只能编码为 0 或 1')
  }
  if (value === undefined || value === null) return null
  if (JSON_FIELDS.has(field)) return JSON.stringify(value)
  if (typeof value === 'number' || typeof value === 'string') return value
  return JSON.stringify(value)
}

/** 供 edit_log 记录用的可读文本 */
export function toLogValue(value: unknown): string | null {
  if (value === undefined || value === null) return null
  return typeof value === 'string' ? value : JSON.stringify(value)
}
