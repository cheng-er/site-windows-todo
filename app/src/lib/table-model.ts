/* 待办表格的纯逻辑（1.6 · 段 1 / 段 2）：排序、分组、列宽、今天视图的池子。
 *
 * 放在 lib 里、不碰 React，三个理由：
 *   · 排序规则（空值永远最后、同值保持原顺序）是验收点，纯函数才测得准；
 *   · 分组口径（逾期 / 今天 / 7 天内 / 以后 / 没有截止日）要和表头、合计行共用一份；
 *   · 「今天」的四个池子和快捷筛选计数直接复用 core 的日口径，单测能钉住边界。
 */

import type { Item } from '../types'
import { diffDays, md, today as todayKey, weekOf } from './date'
import { reminderParts } from './date-model'
import {
  inDayCarried, inDayFresh, inDayTodo,
} from '@core/domain/day-pools.ts'
/* 「今天做完的」要按设置的业务时区换算完成时刻，用 item.ts 里带 businessZone() 的包装，
 * 不能直接调 core 版——渲染进程的系统时区可能和设置不同（见 day-pools.ts 的 inDayDone 注释）。 */
import { inDayDone } from './item'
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

/** 级别：问题看严重度、待办看优先级；「高」排最前。 */
function levelRank(item: Item): number {
  if (item.type === 'SITE_ISSUE') {
    return item.severity === 'high' ? 0 : item.severity === 'low' ? 2 : 1
  }
  return item.priority === 'high' ? 0 : 1
}

/** 单列的升降比较；调用方保证 key 不是勾选列。 */
export function compareTableItems(a: Item, b: Item, key: TableColumnKey, dir: 1 | -1): number {
  const d = dir
  switch (key) {
    case 'title': return textCmp(a.text, b.text) * d
    case 'type': return textCmp(a.type, b.type) * d
    case 'status': return (STATUS_ORDER[a.status] - STATUS_ORDER[b.status]) * d
    case 'due': return nullLast(a.dueAt ?? null, b.dueAt ?? null, (x, y) => textCmp(x, y) * d)
    case 'plan': return nullLast(a.myDayDate ?? null, b.myDayDate ?? null, (x, y) => textCmp(x, y) * d)
    case 'level': return (levelRank(a) - levelRank(b)) * d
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
  week: '7 天内',
  later: '以后',
  none: '没有截止日',
}
const DUE_GROUP_ORDER: DueBucket[] = ['over', 'today', 'week', 'later', 'none']

/** 截止分组口径：逾期 / 今天 / 明天起 6 天内 / 以后 / 没截止日。
 *  沿用列表页 bucketOf 的「本周」边界（7 天窗口），只是把「明天」并进 7 天内。 */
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
  /** 组头动作（只给「今天」视图用）：全部挪到今天 / 全部加到今天。 */
  action?: string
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

/** 每组的「已完成」组在界面层默认收起。
 *  「今天做完的」也默认收起（1.6 段 2 规格第 4 条），键名在下面。 */
export const TODAY_DONE_GROUP_KEY = 'today-done'
export const DEFAULT_CLOSED_GROUPS: readonly string[] = ['done', TODAY_DONE_GROUP_KEY]

/* ── 「今天」视图 ─────────────────────────────────────────── */

export interface TodayPools {
  /** 之前安排、还没做完 */
  carried: Item[]
  /** 今天（安排今天，或截止不晚于今天） */
  today: Item[]
  /** 今天新记 */
  fresh: Item[]
  /** 今天做完的 */
  done: Item[]
}

const byCreated = (a: Item, b: Item): number => a.createdAtMs - b.createdAtMs

/** 四个池子互斥，口径全部来自 core/src/domain/day-pools.ts。记录一律不进。 */
export function todayPools(items: Item[], day: string): TodayPools {
  return {
    carried: items.filter(it => inDayCarried(it, day)).sort(byCreated),
    today: items.filter(it => inDayTodo(it, day, day)).sort(byCreated),
    fresh: items.filter(it => inDayFresh(it, day)).sort(byCreated),
    done: items.filter(it => inDayDone(it, day)).sort(byCreated),
  }
}

/** 视图里还没做完的三组（快捷筛选计数、进度分母都用它）。 */
export const todayLive = (p: TodayPools): Item[] => [...p.carried, ...p.today, ...p.fresh]

export type TodayQuick = 'all' | 'over' | 'due' | 'follow' | 'hi'

export const TODAY_QUICK_ORDER: readonly TodayQuick[] = ['all', 'over', 'due', 'follow', 'hi']

export const TODAY_QUICK_LABEL: Record<TodayQuick, string> = {
  all: '全部',
  over: '逾期',
  due: '今天截止',
  follow: '跟进中',
  hi: '高优先·严重',
}

function matchesQuick(item: Item, quick: TodayQuick, day: string): boolean {
  switch (quick) {
    case 'all': return true
    case 'over': return !!item.dueAt && item.dueAt < day
    case 'due': return item.dueAt === day
    case 'follow': return item.status === 'FOLLOW_UP'
    case 'hi': return item.priority === 'high' || item.severity === 'high'
  }
}

/** 快捷筛选各带数字；「全部」是视图里未完成的总数，已完成组不算。 */
export function todayQuickCounts(pools: TodayPools, day: string): Record<TodayQuick, number> {
  const live = todayLive(pools)
  const out = {} as Record<TodayQuick, number>
  for (const quick of TODAY_QUICK_ORDER) {
    out[quick] = live.filter(it => matchesQuick(it, quick, day)).length
  }
  return out
}

/** 快捷筛选只作用在三个未完成池；今天做完的保持原样（要看历史不丢）。 */
export function filterTodayPools(pools: TodayPools, quick: TodayQuick, day: string): TodayPools {
  if (quick === 'all') return pools
  const keep = (rows: Item[]): Item[] => rows.filter(it => matchesQuick(it, quick, day))
  return { carried: keep(pools.carried), today: keep(pools.today), fresh: keep(pools.fresh), done: pools.done }
}

export const TODAY_GROUP_LABEL = {
  carried: '之前安排、还没做完',
  today: '今天',
  fresh: '今天新记',
  done: '今天做完的',
} as const

/** 「今天」视图的固定分组：之前安排 → 今天 → 今天新记 → 今天做完的。
 *  组内照表头排序（默认截止升序）；「今天」组即使为空也保留，其余空组不画。 */
export function groupTodayItems(pools: TodayPools, sort: TableSort | null): TableGroupRows[] {
  const sortRows = (rows: Item[]): Item[] => sortTableItems(rows, sort)
  const groups: TableGroupRows[] = []
  if (pools.carried.length) {
    groups.push({
      key: 'today-carry', label: TODAY_GROUP_LABEL.carried,
      rows: sortRows(pools.carried), done: false, action: '全部挪到今天',
    })
  }
  groups.push({
    key: 'today-main', label: TODAY_GROUP_LABEL.today,
    rows: sortRows(pools.today), done: false,
  })
  if (pools.fresh.length) {
    groups.push({
      key: 'today-fresh', label: TODAY_GROUP_LABEL.fresh,
      rows: sortRows(pools.fresh), done: false, action: '全部加到今天',
    })
  }
  groups.push({
    key: TODAY_DONE_GROUP_KEY, label: TODAY_GROUP_LABEL.done,
    rows: sortRows(pools.done), done: true,
  })
  return groups
}

/** 进度条：已完成 / 今天视图里所有事项（含已完成）。 */
export function todayProgress(pools: TodayPools): { done: number; total: number } {
  const done = pools.done.length
  return { done, total: done + todayLive(pools).length }
}

/* ── 行虚拟化（1.6 · 段 3）──────────────────────────────── */

/* 1500 条量下来首次渲染和 DOM 行数都过线，表格只渲染可视区及上下缓冲。
 * 行高在 table.css 里是固定的（36 / 组头 42、首个组头 36 / 说明行 40），
 * 这里把同一组数字收成常量——改样式必须同步改这里，否则滚动位置会漂。 */
export const TABLE_ROW_HEIGHT = 36
export const TABLE_GROUP_HEIGHT = 42
export const TABLE_GROUP_FIRST_HEIGHT = 36
export const TABLE_NOTE_HEIGHT = 40
/** 可视区上下各多渲染几行，快速滚动时留出补位时间。 */
export const TABLE_OVERSCAN_ROWS = 8

/** 表体里真正要占一行高度的东西：组头、数据行、空态/提示行。
 *  「新建待办」行和合计行不参与窗口计算，永远整行渲染（各只有一行）。 */
export type TableBodyEntry =
  | { kind: 'note'; key: string; height: number }
  | { kind: 'group'; key: string; group: TableGroupRows; first: boolean; height: number }
  | { kind: 'row'; key: string; item: Item; height: number }

/**
 * 把分组结果摊平成一行一项的有序表体。折叠的组只留组头；
 * 空「已完成」组不画组头（和原来渲染分支同一条规则）。
 * `notes` 是表格顶部的提示行（快捷筛选无结果 / 全部已完成），顺序固定在最前。
 */
export function tableBodyEntries(
  groups: TableGroupRows[], closed: ReadonlySet<string>, notes: readonly string[],
): TableBodyEntry[] {
  const entries: TableBodyEntry[] = notes.map(key => ({ kind: 'note', key, height: TABLE_NOTE_HEIGHT }))
  for (const group of groups) {
    const isClosed = closed.has(group.key)
    if (group.label !== null) {
      if (group.done && group.rows.length === 0) continue
      const first = entries.length === 0
      entries.push({
        kind: 'group', key: `group:${group.key}`, group, first,
        height: first ? TABLE_GROUP_FIRST_HEIGHT : TABLE_GROUP_HEIGHT,
      })
    }
    if (isClosed) continue
    for (const item of group.rows) {
      entries.push({ kind: 'row', key: `row:${item.id}`, item, height: TABLE_ROW_HEIGHT })
    }
  }
  return entries
}

/** 表体各行起点（相对表体顶端），和 entries 等长。滚动定位和窗口裁剪共用。 */
export function tableEntryOffsets(entries: readonly TableBodyEntry[]): number[] {
  const offsets: number[] = []
  let at = 0
  for (const entry of entries) {
    offsets.push(at)
    at += entry.height
  }
  return offsets
}

export interface TableWindow {
  /** 要渲染的 entries 区间 [start, end) */
  start: number
  end: number
  /** 上方 / 下方没渲染的行一共多高，用撑开高度的占位行补齐 */
  before: number
  after: number
}

/**
 * 可视窗口：`scrollTop` 是滚动容器当前的纵向偏移，`viewportHeight` 是它的可视高度。
 * 上下各留 overscan 行；滚动到表体之外（末尾的合计行）时夹到最后几行，不出现空表。
 */
export function tableWindow(
  entries: readonly TableBodyEntry[], offsets: readonly number[],
  scrollTop: number, viewportHeight: number, overscan = TABLE_OVERSCAN_ROWS,
): TableWindow {
  const total = entries.length ? offsets[entries.length - 1]! + entries[entries.length - 1]!.height : 0
  if (!entries.length) return { start: 0, end: 0, before: 0, after: 0 }
  const pad = overscan * TABLE_ROW_HEIGHT
  const top = Math.max(0, Math.min(scrollTop, Math.max(0, total - 1)))
  const bottom = top + Math.max(0, viewportHeight)
  let start = 0
  while (start < entries.length && offsets[start]! + entries[start]!.height <= top - pad) start++
  let end = start
  while (end < entries.length && offsets[end]! < bottom + pad) end++
  // 窗口至少放一项，避免极小可视区或空高度时什么都渲染不出来。
  if (end === start && start < entries.length) end = start + 1
  const before = offsets[start] ?? total
  const after = total - (offsets[end] ?? total)
  return { start, end, before, after }
}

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
