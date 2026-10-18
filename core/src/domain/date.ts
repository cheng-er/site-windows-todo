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
 * 业务日由本机设置选择（默认北京时间，也可跟随本机）。线上格式与存储锚点仍是 +08:00。
 *
 * ## 两类时区来源，严格分开
 *
 * 1. **本机时区**：「现在是哪天、几点」「本机拼出来的时刻」——
 *    `todayKey`、`businessDateTimeParts`、`localInstant`、`businessReminderInstant`、
 *    `nextDayStartMs`/`msToNextDay`、`localOffsetText`、`localZoneName`。
 *    渲染进程显式传入主进程选定的 IANA 时区；省略参数时保持运行环境时区（主进程由 day-clock 设置 TZ）。
 * 2. **线上锚点 `WIRE_TZ_OFFSET_MIN`（+08:00）**：同步协议的 ISO 串（`isoOf`、截止日编码）、
 *    以及**无偏移时刻串**的解析兜底（`parseReminderInstant`）。手机上行的 `remind_at`
 *    是按北京时间格式化的无偏移串，这条兜底一旦改成本机，在太平洋时间下每条提醒都会偏 15 小时。
 *
 * 1.4.4 及以前业务日固定 +08:00；那时的理由（机器时区与线上格式不一致导致「今天」漂移）
 * 现在由「业务日只经过本文件的几个函数」来保证：别处不要自己 `new Date()` 取年月日。
 */

/** 线上格式与旧数据兜底的锚点（+08:00）。只给 sync 编解码和 parseReminderInstant 的无偏移兜底用。 */
export const WIRE_TZ_OFFSET_MIN = 480

const pad2 = (n: number): string => String(n).padStart(2, '0')

/**
 * 某个时刻属于本机时区的哪个业务日。
 *
 * **只有这个函数负责「时刻 → 业务日」的转换。** 别处再写一遍
 * `new Date()` 取本地年月日，就会让「今天」的口径散落各处。
 */
export function todayKey(nowMs: number, zone?: string): string {
  return zone ? zonedParts(nowMs, zone).date : toKey(new Date(nowMs))
}

/**
 * 本机墙上时间 → 毫秒。
 *
 * - 夏令时开始那天不存在的钟点往后推（太平洋 03-08 02:30 → 03:30 PDT），提醒只会晚、不会早；
 * - 夏令时结束那天重复的钟点取较早那次（太平洋 11-01 01:30 → PDT）；
 * - 午夜不存在的时区（如智利 09-06 00:00）落在当天最早的时刻 01:00。
 *
 * 这是 ECMAScript 本地时间构造的既定行为（与 Temporal 的 'compatible' 一致）。
 * 日期键或钟点不合法时抛 RangeError。
 */
export function localInstant(dateKey: string, hour: number, minute: number, second = 0, zone?: string): number {
  if (!isDateKey(dateKey)) throw new RangeError(`日期不合法：${String(dateKey)}`)
  if (!Number.isInteger(hour) || hour < 0 || hour > 23
    || !Number.isInteger(minute) || minute < 0 || minute > 59
    || !Number.isInteger(second) || second < 0 || second > 59) {
    throw new RangeError(`钟点不合法：${hour}:${minute}:${second}`)
  }
  const [y, m, d] = dateKey.split('-').map(Number) as [number, number, number]
  if (!zone) return new Date(y, m - 1, d, hour, minute, second, 0).getTime()
  const wall = Date.UTC(y, m - 1, d, hour, minute, second)
  // 两侧各取一次偏移，兼容夏令时空缺和重复：重复取较早，空缺向后推。
  const offsets = [...new Set([-2, -1, 0, 1, 2].map(days => zoneOffset(wall + days * 864e5, zone)))]
  const candidates = offsets.map(offset => wall - offset)
  const matches = candidates.filter(ms => {
    const p = zonedParts(ms, zone)
    return p.date === dateKey && p.hour === hour && p.minute === minute && p.second === second
  })
  if (matches.length) return Math.min(...matches)
  return Math.max(...candidates)
}

/**
 * 下一个本机午夜的毫秒值（午夜不存在的时区取次日最早时刻）。
 * 跨零点的间隔必须这样算，**不能写 `+86_400_000`**：夏令时切换日只有 23 或 25 小时。
 */
export function nextDayStartMs(nowMs: number, zone?: string): number {
  return localInstant(addDays(todayKey(nowMs, zone), 1), 0, 0, 0, zone)
}

/** 距下一个本机业务日的毫秒数，至少 1 秒：max(1000, nextDayStartMs(now) - now)。 */
export function msToNextDay(nowMs: number, zone?: string): number {
  return Math.max(1000, nextDayStartMs(nowMs, zone) - nowMs)
}

/** 本机 IANA 时区名，如 'America/Los_Angeles'。取不到时返回 'UTC'。 */
export function localZoneName(): string {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
    if (typeof zone === 'string' && zone.length > 0) return zone
  } catch { /* 运行环境不支持 Intl 时按 UTC */ }
  return 'UTC'
}

/** 本机在该时刻的偏移串，如 '-07:00'、'+08:00'、'+05:45'（给 CSV 用）。 */
export function localOffsetText(instantMs: number): string {
  const offset = -Math.round(new Date(instantMs).getTimezoneOffset())
  const sign = offset < 0 ? '-' : '+'
  const abs = Math.abs(offset)
  return `${sign}${pad2(Math.floor(abs / 60))}:${pad2(abs % 60)}`
}

/**
 * 解析提醒时刻串，不看本机时区。
 * 带偏移（含 Z）的按偏移；**无偏移的按线上锚点 +08:00**（手机上行格式与旧数据）。
 * 本机拼时刻请用 `localInstant`，不要拼无偏移串交给这里。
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

  const wire = new Date(0)
  wire.setUTCFullYear(year, month - 1, day)
  wire.setUTCHours(hour, minute, second, millis)
  const utc = wire.getTime()
  return Number.isFinite(utc) ? utc - WIRE_TZ_OFFSET_MIN * 60_000 : null
}

/** Normalize a valid reminder to the one canonical wire/storage form. */
export function normalizeReminderInstant(raw: string): string {
  const instant = parseReminderInstant(raw)
  if (instant === null) throw new Error('提醒时间不是合法的业务时刻')
  return new Date(instant).toISOString()
}

/** 本机日期与钟点 → 规范存储形式（UTC ISO）。界面选择器、本机拼提醒用。不合法时抛 RangeError。 */
export function businessReminderInstant(dateKey: string, hour: number, minute: number, zone?: string): string {
  return new Date(localInstant(dateKey, hour, minute, 0, zone)).toISOString()
}

/** 哪天做变更后的提醒：清空一起取消，同日提醒平移，异日或孤立提醒保留。「同日」与钟点按本机时区。 */
export function reminderForPlan(
  remindAt: string | null | undefined, previous: string | null | undefined, next: string | null | undefined, zone?: string,
): string | undefined {
  if (!next) return undefined
  const instant = remindAt ? parseReminderInstant(remindAt) : null
  if (instant === null || !previous) return remindAt ?? undefined
  const parts = businessDateTimeParts(instant, zone)
  return parts.date === previous ? businessReminderInstant(next, parts.hour, parts.minute, zone) : remindAt ?? undefined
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

/** 时刻 → 本机时区的日期、时、分（显示与 datetime-local 输入框用）。 */
export function businessDateTimeParts(instantMs: number, zone?: string): BusinessDateTimeParts {
  if (zone) { const { date, hour, minute } = zonedParts(instantMs, zone); return { date, hour, minute } }
  const d = new Date(instantMs)
  return { date: toKey(d), hour: d.getHours(), minute: d.getMinutes() }
}

/** 存储的提醒 → 本机 'YYYY-MM-DDTHH:mm'（datetime-local 输入框）。 */
export function reminderInputValue(raw: string | undefined, zone?: string): string {
  if (!raw) return ''
  const instant = parseReminderInstant(raw)
  if (instant === null) return ''
  const p = businessDateTimeParts(instant, zone)
  return `${p.date}T${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`
}

/** 时刻 → 本机 'YYYY/MM/DD HH:mm'。 */
export function formatBusinessDateTime(instantMs: number, zone?: string): string {
  const p = businessDateTimeParts(instantMs, zone)
  return `${p.date.replace(/-/g, '/')} ${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`
}

/**
 * 日期键 ↔ Date 的互转用的是**本地**年月日构造。
 *
 * `parse` 与 `toKey` 是**对称**的一对，同一个时区里转过去再转回来必然得到同一个键，
 * 所以 `addDays`/`addMonths` 这类**键上的算术与时区无关**，夏令时切换日也正确
 * （午夜不存在的时区 `parse` 落在 01:00，键不变）。
 * 有时区依赖的只有「现在是哪一天」，那一条已经收进 `todayKey` 了。
 */
export function toKey(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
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

// Intl 不依赖 Chromium 的本机 Date 时区；缓存 formatter 避免列表逐行重复创建。
const zoneFormats = new Map<string, Intl.DateTimeFormat>()
function zonedParts(ms: number, zone: string): BusinessDateTimeParts & { second: number } {
  let fmt = zoneFormats.get(zone)
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
    zoneFormats.set(zone, fmt)
  }
  const p = Object.fromEntries(fmt.formatToParts(ms).map(x => [x.type, x.value]))
  return { date: `${p['year']}-${p['month']}-${p['day']}`, hour: Number(p['hour']), minute: Number(p['minute']), second: Number(p['second']) }
}
function zoneOffset(ms: number, zone: string): number {
  const p = zonedParts(ms, zone)
  return Date.parse(`${p.date}T${pad2(p.hour)}:${pad2(p.minute)}:${pad2(p.second)}Z`) - Math.floor(ms / 1000) * 1000
}
