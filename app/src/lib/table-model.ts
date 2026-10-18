/* 待办表格的纯逻辑（1.6 · 段 1）：排序、分组、列宽。
 *
 * 放在 lib 里、不碰 React，三个理由：
 *   · 排序规则（空值永远最后、同值保持原顺序）是验收点，纯函数才测得准；
 *   · 分组口径（逾期 / 今天 / 本周内 / 以后 / 没有截止日）要和表头、合计行共用一份；
 *   · 列宽分配要能单测「标题 : 备注 = 1.75 : 1、最小 250 / 150」。
 */

import type { Item } from '../types'
import { diffDays, md, today as todayKey, weekOf } from './date'
import { reminderParts } from './date-model'
import type { TableColumnKey, TableGroup, TableSort } from './table-prefs'

/* ── 排序 ───────────────────────────────────────────────── */

const STATUS_ORDER: Record<Item['status'], number> = { FOLLOW_UP: 0, OPEN: 1, DONE: 2 }

/** 空值最后，且与升降方向无关——降序时也不许把空值顶到最前。 */
function nullLast<T>(a: T | null, b: T | null, cmp: (x: T, y: T) => number): number {
  if (a === null && b === null) return 0
  if (a === null) return 1
  if (b === null) return -1
  return cmp(a, b)
}

const textCmp = (x: string, y: string): number => x.localeCompare(y, 'zh')

function stepRatio(item: Item): number | null {
  const steps = item.steps ?? []
  if (!steps.length) return null
  return steps.filter(s => s.done).length / steps.length
}

/** 单列的升降比较；调用方保证 key 不是勾选列。 */
export function compareTableItems(a: Item, b: Item, key: TableColumnKey, dir: 1 | -1): number {
  const d = dir
  switch (key) {
    case 'title': return textCmp(a.text, b.text) * d
    case 'status': return (STATUS_ORDER[a.status] - STATUS_ORDER[b.status]) * d
    case 'due': return nullLast(a.dueAt ?? null, b.dueAt ?? null, (x, y) => textCmp(x, y) * d)
    case 'plan': return nullLast(a.myDayDate ?? null, b.myDayDate ?? null, (x, y) => textCmp(x, y) * d)
    case 'priority': return ((a.priority === 'high' ? 0 : 1) - (b.priority === 'high' ? 0 : 1)) * d
    case 'steps': return nullLast(stepRatio(a), stepRatio(b), (x, y) => (x - y) * d)
    case 'remind': return nullLast(a.remindAt ?? null, b.remindAt ?? null, (x, y) => textCmp(x, y) * d)
    case 'tags': {
      const at = a.tags.length ? a.tags[0]! : null
      const bt = b.tags.length ? b.tags[0]! : null
      return nullLast(at, bt, (x, y) => textCmp(x, y) * d)
    }
    case 'domain': return textCmp(a.domain ?? 'work', b.domain ?? 'work') * d
    case 'note': {
      const an = a.note?.trim() || null
      const bn = b.note?.trim() || null
      return nullLast(an, bn, (x, y) => textCmp(x, y) * d)
    }
    default: return 0
  }
}

/** 稳定排序：同值保持调用方给的顺序（Array#sort 在 V8 里稳定，但不依赖实现细节——
 *  这里显式带原始下标兜底，同值时下标差为 0，仍保持原序）。 */
export function sortTableItems(items: Item[], sort: TableSort | null): Item[] {
  if (!sort) return items
  return [...items]
    .map((item, index) => ({ item, index }))
    .sort((a, b) => compareTableItems(a.item, b.item, sort.key, sort.dir) || a.index - b.index)
    .map(x => x.item)
}

/** 工具栏上的当前排序文字：`截止 ↑` / `无`。 */
export function tableSortLabel(sort: TableSort | null, labelOf: (key: TableColumnKey) => string): string {
  return sort ? `${labelOf(sort.key)} ${sort.dir > 0 ? '↑' : '↓'}` : '无'
}

/* ── 分组 ───────────────────────────────────────────────── */

export type DueBucket = 'over' | 'today' | 'week' | 'later' | 'none'

export const DUE_GROUP_LABEL: Record<DueBucket, string> = {
  over: '逾期',
  today: '今天截止',
  week: '本周内',
  later: '以后',
  none: '没有截止日',
}
const DUE_GROUP_ORDER: DueBucket[] = ['over', 'today', 'week', 'later', 'none']

/** 截止分组口径：逾期 / 今天 / 明天起 6 天内 / 以后 / 没截止日。
 *  沿用列表页 bucketOf 的「本周」边界（7 天窗口），只是把「明天」并进本周内。 */
export function dueBucketOf(due: string | undefined, t = todayKey()): DueBucket {
  if (!due) return 'none'
  if (due < t) return 'over'
  if (due === t) return 'today'
  return diffDays(t, due) <= 6 ? 'week' : 'later'
}

export interface TableGroupRows {
  /** 稳定键：group-bucket；未分组时为空串。用于「收起」状态。 */
  key: string
  /** null = 不画组头（不分组） */
  label: string | null
  rows: Item[]
  /** 已完成组：永远最后、默认收起 */
  done: boolean
}

/**
 * 表格分组。**已完成永远是最后一组**，即使选「不分组」也单独成组——
 * 这是规格第 6 条，不是分组模式的例外。
 * 返回的未完成组已按 sort 排好；完成的组内也照同一排序。
 */
export function groupTableItems(
  items: Item[], group: TableGroup, sort: TableSort | null, t = todayKey(),
): TableGroupRows[] {
  const live = items.filter(it => it.status !== 'DONE')
  const done = items.filter(it => it.status === 'DONE')
  const sortRows = (rows: Item[]): Item[] => sortTableItems(rows, sort)
  const groups: TableGroupRows[] = []

  if (group === 'due') {
    for (const bucket of DUE_GROUP_ORDER) {
      const rows = live.filter(it => dueBucketOf(it.dueAt, t) === bucket)
      if (rows.length) groups.push({ key: `due-${bucket}`, label: DUE_GROUP_LABEL[bucket], rows: sortRows(rows), done: false })
    }
  } else if (group === 'status') {
    for (const [key, label, rows] of [
      ['st-follow', '跟进中', live.filter(it => it.status === 'FOLLOW_UP')],
      ['st-open', '未处理', live.filter(it => it.status === 'OPEN')],
    ] as const) {
      if (rows.length) groups.push({ key, label, rows: sortRows([...rows]), done: false })
    }
  } else if (group === 'domain') {
    for (const [key, label, dom] of [
      ['dom-work', '工程', 'work'],
      ['dom-daily', '日常', 'daily'],
    ] as const) {
      const rows = live.filter(it => (it.domain ?? 'work') === dom)
      if (rows.length) groups.push({ key, label, rows: sortRows(rows), done: false })
    }
  } else {
    groups.push({ key: '', label: null, rows: sortRows(live), done: false })
  }

  groups.push({ key: 'done', label: '已完成', rows: sortRows(done), done: true })
  return groups
}

/** 每组的「已完成」组在界面层默认收起；其余默认展开。 */
export const DEFAULT_CLOSED_GROUPS: readonly string[] = ['done']

/* ── 列宽 ───────────────────────────────────────────────── */

export interface TableWidthColumn {
  key: TableColumnKey
  /** 固定列宽；标题、备注不填，按 flex 分剩余宽度 */
  width?: number
  /** 弹性比例（标题 1.75、备注 1） */
  flex?: number
  /** 弹性列的最小宽度 */
  min?: number
}

export type TableWidths = Partial<Record<TableColumnKey, number>>

const MIN_WINDOW = 600

/**
 * 可用宽度分给各列：
 *   · 固定列用定义值（或用户拖过的值）；
 *   · 标题、备注按 1.75 : 1 分剩余宽度，最小 250 / 150；
 *   · 被用户拖过的弹性列按拖出来的宽度固定，剩下的再分给另一列；
 *   · 放不下就按最小宽度撑开，表格横向滚动（不压扁内容）。
 * 拖拽后只记被拖的那一列，其余弹性列继续自动分——这样窗口变宽时表格仍铺满。
 */
export function resolveTableWidths(
  columns: TableWidthColumn[], overrides: TableWidths, available: number,
): Record<TableColumnKey, number> {
  const avail = Math.max(MIN_WINDOW, Math.round(available || 0))
  const out = {} as Record<TableColumnKey, number>
  const fixed = columns.filter(c => !c.flex)
  const flex = columns.filter(c => c.flex)

  let fixedTotal = 0
  for (const col of fixed) {
    const w = overrides[col.key] ?? col.width ?? 0
    out[col.key] = w
    fixedTotal += w
  }

  const takenFlex = flex.filter(col => overrides[col.key] !== undefined)
  const autoFlex = flex.filter(col => overrides[col.key] === undefined)
  let takenTotal = 0
  for (const col of takenFlex) {
    out[col.key] = overrides[col.key]!
    takenTotal += out[col.key]
  }

  const autoMin = autoFlex.reduce((sum, col) => sum + (col.min ?? 60), 0)
  const rest = Math.max(avail - fixedTotal - takenTotal, autoMin)
  const weight = autoFlex.reduce((sum, col) => sum + (col.flex ?? 1), 0)
  const shares = autoFlex.map(col =>
    Math.max(col.min ?? 60, Math.floor(rest * (col.flex ?? 1) / weight)))
  let used = shares.reduce((sum, n) => sum + n, 0)

  /* 比例取整 + 最小宽度可能让总和差几个像素：
   * 多了就从有余量的列里扣（优先扣比例最大的），少了补给最后一列——
   * 不这么做，1152 这种「刚好放得下」的宽度会凭空多出横向滚动条。 */
  if (used > rest) {
    let excess = used - rest
    for (const i of shares.map((_, i) => i).sort((a, b) => shares[b]! - shares[a]!)) {
      if (excess <= 0) break
      const min = autoFlex[i]!.min ?? 60
      const cut = Math.min(excess, shares[i]! - min)
      shares[i] = shares[i]! - cut
      excess -= cut
    }
    used = shares.reduce((sum, n) => sum + n, 0)
  } else if (used < rest && shares.length) {
    shares[shares.length - 1] = shares[shares.length - 1]! + (rest - used)
  }
  autoFlex.forEach((col, i) => { out[col.key] = shares[i]! })

  return out
}

/* ── 单元格文字（合计行、测试也直接引用） ─────────────────── */

export function datePart(key: string, t = todayKey()): string {
  return `${md(key, t)} ${weekOf(key)}`
}

export function relativeDay(key: string | undefined, t = todayKey()): string {
  if (!key) return ''
  if (key === t) return '今天'
  if (diffDays(t, key) === 1) return '明天'
  return ''
}

/** 提醒文案：`今天 16:00` / `9/29 09:00`。 */
export function remindText(remindAt: string | undefined, t = todayKey()): string {
  if (!remindAt) return ''
  const p = reminderParts(remindAt)
  if (!p) return ''
  const clock = `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`
  return p.date === t ? `今天 ${clock}` : `${md(p.date, t)} ${clock}`
}
