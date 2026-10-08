/* 桌面组件的口径（P4）——全部转用主界面同一套函数，这里不另写规则。
 *
 * 钉死的几条：
 *   · 四格分格/格内排序 = lib/item 的 quadrant + myDaySort（与 QuadView 同一个函数）；
 *   · 归日 = 截止日 / 哪天做 / 提醒日 / 记录日，业务日一律 +08:00（core 的 date 模块）；
 *   · 截止文案 = lib/date 的 dueText（「逾期 N 天」「今天截止」…同一处措辞）。
 */

import type { Item } from '../types'
import { closable } from '../types'
import { DOMAIN_LABEL, myDaySort, quadrant, reminderDay } from '../lib/item'
import { addDays, addMonths, diffDays, md, parse, weekOf } from '../lib/date'
import { widgetDays } from '../lib/days'
import { businessDateTimeParts, parseReminderInstant } from '@core/domain/date.ts'

export { DOMAIN_LABEL }
export type { DomainSel } from '../lib/item'

/* ── 归属筛选 ─────────────────────────────────────────────────
 * 与 App.tsx 的 domItems 同一条式子：work → domain==='work'（缺省算工程），
 * daily → 'daily'，all → 两边都要。 */
export function inDomain(it: Item, sel: 'work' | 'daily' | 'all'): boolean {
  return sel === 'all' || (it.domain ?? 'work') === sel
}

/* ── 四象限 ─────────────────────────────────────────────────
 * 与 QuadView 的 cells 同一份式子：没做完的待办+问题按 quadrant 分格、
 * 格内 myDaySort。要拿同一份夹具对拍时，两边出的数组必然相等。 */
export type QuadKey = 1 | 2 | 3 | 4
export const QUAD_ORDER: QuadKey[] = [1, 2, 3, 4]
export const QUAD_NAME: Record<QuadKey, string> = {
  1: '重要且紧急', 2: '重要，不紧急', 3: '紧急，不重要', 4: '不重要，不紧急',
}

export function quadBuckets(items: Item[], t: string): Record<QuadKey, Item[]> {
  const out: Record<QuadKey, Item[]> = { 1: [], 2: [], 3: [], 4: [] }
  for (const it of items) {
    if (!closable(it.type) || it.status === 'DONE') continue
    out[quadrant(it, t)].push(it)
  }
  for (const q of QUAD_ORDER) out[q] = myDaySort(out[q], t)
  return out
}

/* ── 归日 ───────────────────────────────────────────────────
 * 字段口径在 lib/days.ts（全库同一份，r2-I5）——这里只挑「组件要哪几个」：
 *   · 任务单对组件点日列表的字面要求：「截止或哪天做落在那天」；
 *   · 记录照侧栏/主月历的业务日；
 *   · 提醒日（reminderDay）不参与归日——主界面日历同样不拿它标点，
 *     它只出现在行小标的铃铛里。
 * 「落在那天」里 DONE 的也算——主界面日历也会画出已完成的事。 */
export function onWidgetDay(it: Item, day: string): boolean {
  return widgetDays(it).includes(day)
}

/** 有事项的日子集合——月历标点用，与 onWidgetDay 同一组字段（基础函数并集）。 */
export function markedDays(items: Item[]): Set<string> {
  const days = new Set<string>()
  for (const it of items) for (const d of widgetDays(it)) days.add(d)
  return days
}

/** 某天的事项列表：没做完的在前（myDaySort），做完的压尾。 */
export function dayList(items: Item[], day: string, t: string): Item[] {
  const open = items.filter(it => onWidgetDay(it, day) && (!closable(it.type) || it.status !== 'DONE'))
  const done = items.filter(it => onWidgetDay(it, day) && closable(it.type) && it.status === 'DONE')
  return [...myDaySort(open, t), ...myDaySort(done, t)]
}

/* ── 行小标 ─────────────────────────────────────────────────
 * 四格行：截止（沙漏，逾期/今天用警示色）+ 提醒（铃铛+时间，非今天补日期）。
 * 某日列表行：截止 / 安排 / 铃铛+时间——写的是「为什么它在那天」。 */
export interface RowChip {
  kind: 'due' | 'plan' | 'remind'
  icon: 'due' | 'sun' | 'bell'
  text: string
  /** 警示色（逾期/今天截止） */
  hot?: boolean
}

function hmOf(remindAt: string | undefined): string | null {
  const inst = remindAt ? parseReminderInstant(remindAt) : null
  if (inst === null) return null
  const p = businessDateTimeParts(inst)
  return `${p.hour}:${String(p.minute).padStart(2, '0')}`
}

/** I3：行小标的短日期——今天 / 明天 / 一周内「周X」 / 同年「M/D」 / 跨年「YYYY/M/D」。
 *  右侧信息列会受压变窄，日期小标一律走这套短写法，不再分宽窄两版。 */
export function shortDay(day: string, t: string): string {
  if (day === t) return '今天'
  const d = diffDays(t, day)
  if (d === 1) return '明天'
  if (d >= 2 && d <= 7) return weekOf(day)
  return md(day, t)
}

/** 四格行的小标：截止与提醒的语义、警示色不变，只是日期一律短格式（I3）。 */
export function quadChips(it: Item, t: string): RowChip[] {
  const chips: RowChip[] = []
  const due = it.dueAt
  if (due) {
    chips.push({
      kind: 'due', icon: 'due',
      text: due < t ? `逾期${diffDays(due, t)}天` : shortDay(due, t),
      hot: due <= t,
    })
  }
  const day = reminderDay(it)
  const hm = hmOf(it.remindAt)
  if (day && hm) {
    chips.push({ kind: 'remind', icon: 'bell', text: day === t ? hm : `${shortDay(day, t)} ${hm}` })
  }
  return chips
}

/** 某日列表行的小标：这条事为什么落在那天。 */
export function dayChips(it: Item, day: string, t: string): RowChip[] {
  const chips: RowChip[] = []
  if (it.dueAt === day) {
    chips.push({ kind: 'due', icon: 'due', text: '截止', hot: it.dueAt <= t })
  }
  if (closable(it.type) && it.myDayDate === day) {
    chips.push({ kind: 'plan', icon: 'sun', text: '哪天做' })
  }
  const rday = reminderDay(it)
  const hm = hmOf(it.remindAt)
  if (rday === day && hm) chips.push({ kind: 'remind', icon: 'bell', text: hm })
  return chips
}

/* ── 月历 ─────────────────────────────────────────────────── */

export interface MonthCell {
  key: string
  /** 几号 */
  n: number
  /** 是不是这个月（不是 → .o 淡掉） */
  cur: boolean
  /** 今天（.t 实心圆） */
  isToday: boolean
}

/** 月历格子：周一起头，整周补齐——与侧栏 MydayIndex 同一份式子。 */
export function monthCells(month: string, t: string): MonthCell[] {
  const cursor = `${month}-01`
  const first = parse(cursor)
  const lead = (first.getDay() + 6) % 7
  const daysInMonth = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate()
  const keys: string[] = [
    ...Array.from({ length: lead }, (_, i) => addDays(cursor, -(lead - i))),
    ...Array.from({ length: daysInMonth }, (_, i) => addDays(cursor, i)),
  ]
  while (keys.length % 7) keys.push(addDays(keys[keys.length - 1]!, 1))
  return keys.map(key => ({
    key,
    n: Number(key.slice(8, 10)),
    cur: key.slice(0, 7) === month,
    isToday: key === t,
  }))
}

/** 「10 月」/「2026 年 10 月」——窄宽度省略年份（任务单 ④）。 */
export function monthTitle(month: string, narrow: boolean): string {
  const [y, m] = month.split('-').map(Number)
  return narrow ? `${m} 月` : `${y} 年 ${m} 月`
}

/** 「10月8日」——浮条里「下次 M月D日」的写法（不带星期，窄条省宽）。 */
export function mdZh(day: string): string {
  return `${Number(day.slice(5, 7))}月${Number(day.slice(8, 10))}日`
}

/** 下半标题前半：「10月7日 周三 · 今天」；不是今天就不写「· 今天」。
 *  件数单独用 <i> 出（渲染稿：b 是日期标题、i 是次要色件数），别混在一串里。 */
export function dayListTitle(day: string, t: string): string {
  const p = parse(day)
  return `${p.getMonth() + 1}月${p.getDate()}日 ${weekOf(day)}${day === t ? ' · 今天' : ''}`
}

export function prevMonth(month: string): string { return addMonths(`${month}-01`, -1).slice(0, 7) }
export function nextMonth(month: string): string { return addMonths(`${month}-01`, 1).slice(0, 7) }
export const monthOf = (day: string): string => day.slice(0, 7)

/* ── 跨日 ───────────────────────────────────────────────────
 * 业务日按 +08:00 走。下一个业务日子夜的间隔 = 「今天」该换的时刻。 */
export function msToNextBusinessDay(nowMs: number): number {
  const parts = businessDateTimeParts(nowMs)
  const next = addDays(parts.date, 1)
  /* `T00:00:00+08:00` = 下一个业务日子夜的瞬时——Date.parse 认这个偏移写法 */
  return Math.max(1000, Date.parse(`${next}T00:00:00+08:00`) - nowMs)
}

/** 组件内今天的取值——不用 lib/date 的 today()（那个有 DevPanel 覆写），
 *  组件页没有覆写入口，直接问业务日。 */
export function businessToday(nowMs = Date.now()): string {
  return todayKeyOf(nowMs)
}

/* todayKey 是 core 的稳定入口；包一层只是因为调用点都不想记偏移的事。 */
import { todayKey } from '@core/domain/date.ts'
function todayKeyOf(nowMs: number): string { return todayKey(nowMs) }
