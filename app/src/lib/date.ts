/* 日期工具。
 * 全部按「业务日」算，不掺时分秒——现场用的是"今天/明天"，不是时刻。
 * 原型期今天可以在 DevPanel 里改，用来验日切、逾期这些边界。 */

import { todayKey } from '@core/domain/date.ts'
let TODAY_OVERRIDE: string | null = null

export function setToday(d: string | null) { TODAY_OVERRIDE = d }

export function today(): string {
  if (TODAY_OVERRIDE) return TODAY_OVERRIDE
  /* **按 +08:00 算,不用 `toKey(new Date())`。**
   * 后者取机器本地年月日;机器时区不是 +08:00 时,
   * 界面上的「今天」会和 main 落库的 `business_date` 差一天,
   * 表现是「新建的事项不在今天分组里」——而重启换个时段又好了。 */
  return todayKey(Date.now())
}

export function toKey(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

export function parse(key: string): Date {
  const [y, m, d] = key.split('-').map(Number)
  return new Date(y, m - 1, d)
}

export function addDays(key: string, n: number): string {
  const d = parse(key)
  d.setDate(d.getDate() + n)
  return toKey(d)
}

export function addMonths(key: string, n: number): string {
  const d = parse(key)
  d.setMonth(d.getMonth() + n)
  return toKey(d)
}

/** a → b 相差几天（按业务日，跨月跨年安全） */
export function diffDays(a: string, b: string): number {
  return Math.round((parse(b).getTime() - parse(a).getTime()) / 864e5)
}

const WEEK = '日一二三四五六'

export type Bucket = '已逾期' | '今天' | '明天' | '本周' | '以后' | '无日期'
export const BUCKET_ORDER: Bucket[] = ['已逾期', '今天', '明天', '本周', '以后', '无日期']

export function bucketOf(due: string | undefined, t = today()): Bucket {
  if (!due) return '无日期'
  if (due < t) return '已逾期'
  if (due === t) return '今天'
  const d = diffDays(t, due)
  if (d === 1) return '明天'
  if (d <= 6) return '本周'
  return '以后'
}

/** 行内显示的截止文案。返回 null 表示不该显示（比如分组标题已经说过了）。 */
export function dueText(due: string | undefined, groupName?: string): { text: string; overdue: boolean } | null {
  if (!due) return null
  const t = today()
  let text: string
  let overdue = false
  if (due < t) {
    text = `逾期 ${diffDays(due, t)} 天`
    overdue = true
  } else if (due === t) {
    text = '今天截止'
  } else {
    const d = diffDays(t, due)
    if (d === 1) text = '明天截止'
    else if (d <= 6) text = `周${WEEK[parse(due).getDay()]}截止`
    else text = `${md(due, t)} 截止`
  }
  // 分组标题已经说了「今天／明天」，行内不再重复；
  // 逾期天数、周几、具体日期仍有信息量，保留。
  void groupName
  return { text, overdue }
}

/* ── 统一的日期写法（修复单 6-1）──
 * 日期一律 `M/D`，要带星期时 `M/D 周X`，时间戳 `M/D HH:mm`；
 * 不在今年的才在前面加 `YYYY/`。今天、明天、昨天可以用词代替，由调用处决定。 */

/** `9/29`；跨年 `2025/12/31` */
export function md(key: string, t = today()): string {
  const m = `${Number(key.slice(5, 7))}/${Number(key.slice(8, 10))}`
  return key.slice(0, 4) === t.slice(0, 4) ? m : `${key.slice(0, 4)}/${m}`
}

/** `周二` */
export function weekOf(key: string): string {
  return `周${WEEK[parse(key).getDay()]}`
}

/** `9/29 周二`；跨年 `2025/12/31 周三` */
export function dayLabel(key: string, t = today()): string {
  return `${md(key, t)} ${weekOf(key)}`
}

/** 时间戳 `9/29 19:45`；跨年 `2025/12/31 19:45`。输入是业务日 + 时分。 */
export function stampLabel(date: string, hour: number, minute: number, t = today()): string {
  return `${md(date, t)} ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
}

/** 记录用的日期分组标题：今天 / 昨天 / `9/27 周日` */
export function dateHeading(key: string): string {
  const t = today()
  if (key === t) return '今天'
  if (key === addDays(t, -1)) return '昨天'
  return dayLabel(key, t)
}

export const dateName = (d: string) => `${Number(d.slice(5, 7))}月${Number(d.slice(8))}日 ${weekOf(d)}`
export const whenLabel = (d: string | null | undefined) => d ? `${d === today() ? '今天 ' : d === addDays(today(), 1) ? '明天 ' : ''}${dayLabel(d)}` : '以后再说'
