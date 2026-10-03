/* 业务日计算 —— 纯函数，**没有全局今天**
 *
 * 与 `app/src/lib/date.ts` 的区别只有一条，但很要命：
 * 那份有个模块级可变全局 `TODAY_OVERRIDE`，`today()` 读它。
 * 那在 renderer 里没问题（DevPanel 要能改今天来验日切边界），
 * 但**搬进 main 就是进程级单例**——DevPanel 改的是 renderer 那一份，
 * main 里的 `advanceDue` 仍按真实日期算，两边对不上。
 *
 * 所以这里所有需要「今天」的函数都**显式收一个参数**。
 * 谁调用谁负责提供，main 从注入的 clock 拿，测试直接传死值。
 *
 * 全部按「业务日」算，不掺时分秒——现场用的是「今天/明天」，不是时刻。
 */

/**
 * 业务日的时区基准：**固定 +08:00,不跟机器时区走**。
 *
 * ## 为什么不能用机器本地时间
 *
 * 实测踩到的:开发机时区是 `America/Los_Angeles`,而协议把线上格式钉死在
 * `+08:00`(`isoOf` 的默认值、金标 fixture 里全部是 `+08:00`)。
 * 两者不一致的后果是**每天有约 15 小时,「今天」比北京慢一天**——
 * 太平洋 09:00 之后北京已经是第二天了。
 *
 * 影响的不是显示,是**数据**:新建事项的 `business_date`、
 * repeat 推进 due 的基准、「今天」分组与逾期口径,全都会落到错误的那一天。
 * 而且它**只在一天里的某些时段出错**,换个时间点复现不了——最难查的那一类。
 *
 * 这条不是「支持多时区」,恰恰相反:**这个产品的业务日就是北京的业务日**,
 * 工地在中国,手机端也按 +08:00 发。机器时区是什么与它无关。
 */
export const BUSINESS_TZ_OFFSET_MIN = 480

/**
 * 某个时刻属于哪个业务日。
 *
 * **只有这个函数负责「时刻 → 业务日」的转换。** 别处再写一遍
 * `new Date()` 取本地年月日,就会重新引入机器时区依赖。
 */
export function todayKey(nowMs: number, tzOffsetMinutes = BUSINESS_TZ_OFFSET_MIN): string {
  const d = new Date(nowMs + tzOffsetMinutes * 60_000)
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`
}

/**
 * Parse a reminder timestamp without consulting the machine timezone.
 * Offset-bearing input is authoritative; offset-less input is business-local +08:00.
 */
export function parseReminderInstant(raw: string): number | null {
  if (typeof raw !== 'string' || raw.length === 0) return null
  const match = REMINDER_TIMESTAMP.exec(raw)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const hour = Number(match[4])
  const minute = Number(match[5])
  const second = Number(match[6] ?? 0)
  const millis = Number((match[7] ?? '').padEnd(3, '0') || 0)
  if (!validDateTime(year, month, day, hour, minute, second, millis)) return null

  const zone = match[8]
  if (zone) {
    if (zone !== 'Z' && (Number(zone.slice(1, 3)) > 23 || Number(zone.slice(4, 6)) > 59)) return null
    const iso = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}`
      + `:${String(second).padStart(2, '0')}.${String(millis).padStart(3, '0')}${zone}`
    const parsed = Date.parse(iso)
    return Number.isFinite(parsed) ? parsed : null
  }

  const local = new Date(0)
  local.setUTCFullYear(year, month - 1, day)
  local.setUTCHours(hour, minute, second, millis)
  const utc = local.getTime()
  return Number.isFinite(utc) ? utc - BUSINESS_TZ_OFFSET_MIN * 60_000 : null
}

/** Normalize a valid reminder to the one canonical wire/storage form. */
export function normalizeReminderInstant(raw: string): string {
  const instant = parseReminderInstant(raw)
  if (instant === null) throw new Error('提醒时间不是合法的业务时刻')
  return new Date(instant).toISOString()
}

/** Build a reminder from a business-local date and time (used by renderer pickers). */
export function businessReminderInstant(dateKey: string, hour: number, minute: number): string {
  const hh = String(hour).padStart(2, '0')
  const mm = String(minute).padStart(2, '0')
  return normalizeReminderInstant(`${dateKey} ${hh}:${mm}:00`)
}

/** 哪天做变更后的提醒：清空一起取消，同日提醒平移，异日或孤立提醒保留。 */
export function reminderForPlan(
  remindAt: string | null | undefined, previous: string | null | undefined, next: string | null | undefined,
): string | undefined {
  if (!next) return undefined
  const instant = remindAt ? parseReminderInstant(remindAt) : null
  if (instant === null || !previous) return remindAt ?? undefined
  const parts = businessDateTimeParts(instant)
  return parts.date === previous ? businessReminderInstant(next, parts.hour, parts.minute) : remindAt ?? undefined
}

/** 面板及立即生效入口共用同一过时边界；恰好到点也不能设置为新提醒。 */
export function reminderExpired(remindAt: string | null | undefined, nowMs: number): boolean {
  const instant = remindAt ? parseReminderInstant(remindAt) : null
  return instant !== null && instant <= nowMs
}

export interface BusinessDateTimeParts {
  date: string
  hour: number
  minute: number
}

/** Convert an instant to business-local parts for display and datetime-local inputs. */
export function businessDateTimeParts(instantMs: number): BusinessDateTimeParts {
  const d = new Date(instantMs + BUSINESS_TZ_OFFSET_MIN * 60_000)
  return {
    date: `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`,
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
  }
}

export function reminderInputValue(raw: string | undefined): string {
  if (!raw) return ''
  const instant = parseReminderInstant(raw)
  if (instant === null) return ''
  const p = businessDateTimeParts(instant)
  return `${p.date}T${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`
}

export function formatBusinessDateTime(instantMs: number): string {
  const p = businessDateTimeParts(instantMs)
  return `${p.date.replace(/-/g, '/')} ${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`
}

/**
 * 日期键 ↔ Date 的互转用的是**本地**年月日构造。
 *
 * 这看着和上面矛盾,其实不是:`parse` 与 `toKey` 是**对称**的一对,
 * 同一个时区里转过去再转回来必然得到同一个键,所以
 * `addDays`/`addMonths` 这类**键上的算术与时区无关**。
 * 有时区依赖的只有「现在是哪一天」,那一条已经收进 `todayKey` 了。
 */
export function toKey(d: Date): string {
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

export function parse(key: string): Date {
  const [y, m, d] = key.split('-').map(Number)
  return new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1)
}

export function addDays(key: string, n: number): string {
  const d = parse(key)
  d.setDate(d.getDate() + n)
  return toKey(d)
}

export function addMonths(key: string, n: number): string {
  const d = parse(key)
  const day = d.getDate()
  d.setDate(1)                       // 先退到 1 号，避免 1/31 + 1 月溢出成 3/3
  d.setMonth(d.getMonth() + n)
  const lastDay = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()
  d.setDate(Math.min(day, lastDay))  // 月末夹取：1/31 → 2/28（闰年 2/29）
  return toKey(d)
}

/** a → b 相差几天（按业务日，跨月跨年安全） */
export function diffDays(a: string, b: string): number {
  return Math.round((parse(b).getTime() - parse(a).getTime()) / 864e5)
}

/** YYYY-MM-DD 格式校验。只认真实存在的日期：2026-02-30 不算。 */
export function isDateKey(s: unknown): s is string {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  return toKey(parse(s)) === s
}

function validDateTime(
  year: number, month: number, day: number,
  hour: number, minute: number, second: number, millis: number,
): boolean {
  if (year < 1 || month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59 || millis > 999) {
    return false
  }
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
  return day >= 1 && day <= days[month - 1]!
}

const REMINDER_TIMESTAMP = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2})?$/
