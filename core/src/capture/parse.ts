/** 随手记的规则版识别：只使用输入和调用方给出的时间、视图上下文。 */
import { typeForSide } from '../domain/item-types.ts'

export type CaptureType = 'SITE_ISSUE' | 'WORK_TASK' | 'WORK_NOTE'
export type CaptureCategory = '安全' | '质量' | '进度' | '协调'
export type CaptureSide = 'work' | 'daily' | 'all'
export type CaptureDomain = Exclude<CaptureSide, 'all'>

export interface ParseContext {
  today: string // YYYY-MM-DD
  now: string // HH:MM
  side: CaptureSide
  type?: CaptureType
  typeManual?: boolean
  category?: CaptureCategory
  categoryManual?: boolean
}

export interface Draft {
  original: string
  title: string
  type: CaptureType
  typeBy: 'user' | 'rule' | 'default'
  typeHint?: string
  category?: CaptureCategory
  categoryUnsure?: true
  categoryReason?: string
  domain: CaptureDomain
  domainLocked: boolean
  domainBy: 'rule' | 'side'
  domainUnsure?: true
  domainReason?: string
  planDate: string | null
  planDateUnsure?: true
  planDateReason?: string
  due: string | null
  dueUnsure?: true
  dueReason?: string
  remind: { date: string; time: string } | null
  remindUnsure?: true
  remindReason?: string
  /** 记录的日期；只有 WORK_NOTE 有此字段。 */
  date?: string
  dateUnsure?: true
  dateReason?: string
}

interface DateParts { year: number; month: number; day: number }
interface DateRead {
  seg: string
  date: string
  deadline: boolean
  evening?: boolean
  unsure?: true
  reason?: string
}
interface TimeRead {
  seg?: string
  time: string
  unsure?: true
  reason?: string
}

const CN: Record<string, number> = {
  零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10,
}
const WDN: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 7, 天: 7 }
const RE_DATE = /(大后天|后天|明天|今天|今晚|下周[一二三四五六日天]?|(?:周|星期)[一二三四五六日天]|(?<!\d)(\d+)月(\d+)[日号]|(?<![\d月])(\d+)[日号](?![楼院栋线房])|月底)(之前|以前|前)?/
const RE_TIME = /(?<!\d)(早上|上午|中午|下午|晚上|傍晚)?\s*(\d+|[一二两三四五六七八九十]{1,3})\s*(?:点|:|：)\s*(半|\d+分?)?(?!\d)/
const RE_PERIOD = /(早上|上午|中午|下午|晚上|傍晚)/
const PERIOD_DEFAULT: Record<string, number> = { 早上: 8, 上午: 9, 中午: 12, 下午: 14, 晚上: 20, 傍晚: 18 }
const RE_ISSUE = /缺|漏|渗|裂|隐患|不合格|破损|没戴|未戴|松动|违规|积水|空鼓|露筋/
const CAT_RE: readonly [CaptureCategory, RegExp][] = [
  ['安全', /安全|外架|连墙|临边|洞口|安全帽|安全带|用电|动火|防护|脚手架|隐患|塔吊|吊装/],
  ['质量', /渗|漏|裂|空鼓|不合格|返修|蜂窝|露筋|平整|积水|强度/],
  ['进度', /滞后|延误|工期|赶工|进度/],
  ['协调', /协调|甲方|监理|设计|变更|图纸|交叉/],
]
const RE_DAILY = /家|电费|水费|燃气|物业费|快递|孩子|老婆|老公|爸|妈|医院|体检|挂号|车险|保养|加油|银行|房贷|信用卡|超市|生日|买菜/
const RE_WORK = /监理|甲方|班组|劳务|楼|施工|验收|图纸|浇筑|钢筋|模板|防水|闭水|外架|项目|工地|材料|分包|架子工|现场/

const pad = (n: number): string => String(n).padStart(2, '0')
const isLeap = (year: number): boolean => year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)

function daysInMonth(year: number, month: number): number {
  return [31, isLeap(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1] ?? 0
}

function validDay(year: number, month: number, day: number): boolean {
  return year >= 1 && month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month)
}

function dateKey({ year, month, day }: DateParts): string {
  return `${String(year).padStart(4, '0')}-${pad(month)}-${pad(day)}`
}

function parseDateKey(key: string): DateParts {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key)
  if (!match) throw new RangeError('today 必须是 YYYY-MM-DD 日期')
  const parts = { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) }
  if (!validDay(parts.year, parts.month, parts.day)) throw new RangeError('today 不是有效日期')
  return parts
}

function addDays(key: string, amount: number): string {
  let { year, month, day } = parseDateKey(key)
  day += amount
  while (day > daysInMonth(year, month)) {
    day -= daysInMonth(year, month)
    if (++month > 12) { month = 1; year++ }
  }
  while (day < 1) {
    if (--month < 1) { month = 12; year-- }
    day += daysInMonth(year, month)
  }
  return dateKey({ year, month, day })
}

/** 公历 0001-01-01 为周一；返回周一=1、周日=7。 */
function weekday(key: string): number {
  const { year, month, day } = parseDateKey(key)
  const previousYears = year - 1
  let ordinal = previousYears * 365 + Math.floor(previousYears / 4)
    - Math.floor(previousYears / 100) + Math.floor(previousYears / 400) + day
  for (let m = 1; m < month; m++) ordinal += daysInMonth(year, m)
  return (ordinal - 1) % 7 + 1
}

function weekdayDate(n: number, next: boolean, today: string): Pick<DateRead, 'date' | 'unsure' | 'reason'> {
  const dow = weekday(today)
  if (next) return { date: addDays(today, 8 - dow + n - 1) }
  const diff = n - dow
  if (diff < 0) return {
    date: addDays(today, diff + 7), unsure: true, reason: '本周这天已经过了，先按下周',
  }
  return { date: addDays(today, diff) }
}

function cnNum(value: string): number {
  if (/^\d+$/.test(value)) return Number(value)
  if (value === '十') return 10
  if (value.length === 1) return CN[value] ?? NaN
  if (value.startsWith('十')) return 10 + (CN[value[1]!] ?? NaN)
  if (value.endsWith('十')) return (CN[value[0]!] ?? NaN) * 10
  const [tens, units] = value.split('十')
  return (CN[tens!] ?? NaN) * 10 + (CN[units!] ?? NaN)
}

function readDate(text: string, today: string): DateRead | null {
  const vague = /过两天|过几天|这两天|改天|抽空/.exec(text)
  if (vague) return {
    seg: vague[0], date: addDays(today, 2), deadline: false,
    unsure: true, reason: `“${vague[0]}”没说哪天，先按后天`,
  }
  const match = RE_DATE.exec(text)
  if (!match) return null
  const word = match[1]!
  let resolved: Pick<DateRead, 'date' | 'unsure' | 'reason'>
  if (word === '今天' || word === '今晚') resolved = { date: today }
  else if (word === '明天') resolved = { date: addDays(today, 1) }
  else if (word === '后天') resolved = { date: addDays(today, 2) }
  else if (word === '大后天') resolved = { date: addDays(today, 3) }
  else if (word === '下周') resolved = {
    date: weekdayDate(1, true, today).date, unsure: true, reason: '“下周”没说周几，先按周一',
  }
  else if (word.startsWith('下周')) resolved = weekdayDate(WDN[word[2]!]!, true, today)
  else if (/^(周|星期)/.test(word)) resolved = weekdayDate(WDN[word[word.length - 1]!]!, false, today)
  else if (match[2]) {
    if (match[2].length > 2 || match[3]!.length > 2) return null
    const { year, month: todayMonth, day: todayDay } = parseDateKey(today)
    const month = Number(match[2]), day = Number(match[3])
    const nextYear = month < todayMonth || (month === todayMonth && day < todayDay)
    const targetYear = year + Number(nextYear)
    if (!validDay(targetYear, month, day)) return null
    resolved = nextYear
      ? { date: dateKey({ year: targetYear, month, day }), unsure: true, reason: '今年这天已经过了，先按明年' }
      : { date: dateKey({ year: targetYear, month, day }) }
  } else if (match[4]) {
    if (match[4].length > 2) return null
    const { year, month } = parseDateKey(today)
    const day = Number(match[4])
    if (!validDay(year, month, day)) return null
    const candidate = dateKey({ year, month, day })
    if (candidate < today) {
      const nextYear = month === 12 ? year + 1 : year
      const nextMonth = month === 12 ? 1 : month + 1
      if (!validDay(nextYear, nextMonth, day)) return null
      resolved = {
        date: dateKey({ year: nextYear, month: nextMonth, day }),
        unsure: true, reason: '本月这天已经过了，先按下月',
      }
    } else resolved = { date: candidate }
  } else {
    const { year, month } = parseDateKey(today)
    resolved = { date: dateKey({ year, month, day: daysInMonth(year, month) }) }
  }
  return {
    seg: match[0], date: resolved.date, deadline: Boolean(match[5]), evening: word === '今晚',
    unsure: resolved.unsure, reason: resolved.reason,
  }
}

function readTime(text: string, evening: boolean): TimeRead | null {
  const match = RE_TIME.exec(text)
  if (match) {
    if (/^\d{3,}$/.test(match[2]!) || /^\d{3,}/.test(match[3] ?? '')) return null
    let hour = cnNum(match[2]!)
    const minute = match[3] === '半' ? 30 : match[3] ? parseInt(match[3], 10) : 0
    if (!Number.isInteger(hour) || hour > 23 || minute > 59) return null
    const period = match[1]
    let unsure: true | undefined, reason: string | undefined
    if (period && /下午|晚上|傍晚/.test(period) && hour < 12) hour += 12
    else if (period === '中午' && hour < 5) hour += 12
    else if (!period && evening && hour >= 1 && hour <= 11) hour += 12
    else if (!period && hour >= 1 && hour <= 6) {
      hour += 12
      unsure = true
      reason = `没说上午还是下午，先按 ${hour}:${pad(minute)}`
    }
    return { seg: match[0], time: `${pad(hour)}:${pad(minute)}`, unsure, reason }
  }
  const period = RE_PERIOD.exec(text)?.[1]
  if (period) {
    const hour = PERIOD_DEFAULT[period]!
    return {
      seg: period, time: `${pad(hour)}:00`, unsure: true,
      reason: `“${period}”没说几点，先按 ${hour}:00`,
    }
  }
  return null
}

function splitMulti(text: string): string[] | null {
  const value = text.trim()
  let parts: string[] | null = null
  if (/[①②③④⑤⑥⑦⑧⑨]/.test(value)) {
    parts = value.split(/[①②③④⑤⑥⑦⑧⑨]/)
    parts.shift()
  } else {
    const lines = value.split(/\n+/).map(line => line.trim()).filter(Boolean)
    if (lines.length >= 2) {
      parts = lines
      if (/[:：]$/.test(parts[0]!) && parts[0]!.length <= 12) parts.shift()
    } else if ((value.match(/(?:^|[\s，,；;。])\d[.、．)]/g) ?? []).length >= 2) {
      parts = value.split(/(?:^|[\s，,；;。])\d[.、．)]/)
      parts.shift()
    }
  }
  if (!parts) return null
  const cleaned = parts.map(part => part.replace(/^[\s，,；;。、]+|[\s，,；;。、]+$/g, '')).filter(Boolean)
  return cleaned.length >= 2 ? cleaned : null
}

function joinReasons(...reasons: (string | undefined)[]): string | undefined {
  return reasons.filter(Boolean).join('；') || undefined
}

function trimPunctuation(value: string): string {
  return value.replace(/^[\s\p{P}]+|[\s\p{P}]+$/gu, '')
}

function parseOne(raw: string, ctx: ParseContext): Draft {
  const original = raw.trim()
  let rest = original
  const date = readDate(rest, ctx.today)
  if (date) rest = rest.replace(date.seg, ' ')
  const attemptedTime = RE_TIME.test(rest)
  let time = readTime(rest, Boolean(date?.evening))
  if (time?.seg) rest = rest.replace(time.seg, ' ')
  if (!time && date?.evening && !attemptedTime) time = {
    time: '20:00', unsure: true, reason: '“今晚”没说几点，先按 20:00',
  }
  const wantRemind = /提醒我?/.test(rest)
  rest = rest.replace(/提醒我?/, ' ')

  const issueWords = RE_ISSUE.test(original)
  const candidate: CaptureType = ctx.typeManual && ctx.type
    ? ctx.type : issueWords ? 'SITE_ISSUE' : 'WORK_TASK'
  const { type } = typeForSide(candidate, ctx.side)
  const typeHint = typeForSide(candidate !== 'WORK_NOTE' && issueWords ? 'SITE_ISSUE' : candidate, ctx.side).typeHint
  const typeBy: Draft['typeBy'] = ctx.typeManual && ctx.type
    ? 'user' : type === 'SITE_ISSUE' ? 'rule' : 'default'
  const issue = type === 'SITE_ISSUE'
  const draft: Draft = {
    original, title: original, type, typeBy, ...(typeHint ? { typeHint } : {}),
    domain: 'work', domainLocked: issue, domainBy: issue ? 'rule' : 'side',
    planDate: null, due: null, remind: null,
  }

  if (issue) {
    if (ctx.categoryManual && ctx.category) draft.category = ctx.category
    else {
      const hit = CAT_RE.find(([, re]) => re.test(original))
      if (hit) draft.category = hit[0]
      else {
        draft.category = '质量'
        draft.categoryUnsure = true
        draft.categoryReason = '看不出属于哪一类，先按质量'
      }
    }
  }

  if (!issue) {
    if (ctx.side !== 'all') draft.domain = ctx.side
    else {
      draft.domainBy = 'rule'
      const daily = RE_DAILY.test(original), work = RE_WORK.test(original)
      if (daily && !work) draft.domain = 'daily'
      else if (work && !daily) draft.domain = 'work'
      else {
        draft.domainUnsure = true
        draft.domainReason = daily && work
          ? '两边的词都有，先按工程' : '看不出属于哪一边，先按工程'
      }
    }
  }

  if (date) {
    if (date.deadline) {
      draft.due = date.date
      if (date.unsure) { draft.dueUnsure = true; draft.dueReason = date.reason }
    } else {
      draft.planDate = /提前/.test(original) ? addDays(date.date, -1) : date.date
      const reason = /提前/.test(original) ? '“提前”没说哪天，先按前一天' : date.reason
      if (reason) { draft.planDateUnsure = true; draft.planDateReason = reason }
    }
  }

  if (time) {
    let base = draft.planDate ?? draft.due
    if (!base) {
      base = ctx.today
      const [hour, minute] = time.time.split(':').map(Number)
      const [nowHour, nowMinute] = ctx.now.split(':').map(Number)
      if (hour! * 60 + minute! <= nowHour! * 60 + nowMinute!) {
        base = addDays(base, 1)
        draft.planDateUnsure = true
        draft.planDateReason = '今天这个时间已经过了，先按明天'
      } else {
        draft.planDateUnsure = true
        draft.planDateReason = '没说哪天，先按今天'
      }
      draft.planDate = base
    }
    draft.remind = { date: base, time: time.time }
    const reason = joinReasons(time.reason, draft.planDateReason, draft.dueReason)
    if (reason) { draft.remindUnsure = true; draft.remindReason = reason }
  } else if (wantRemind) {
    const dateMissing = !draft.planDate && !draft.due
    draft.remind = { date: draft.planDate ?? draft.due ?? addDays(ctx.today, 1), time: '09:00' }
    draft.remindUnsure = true
    draft.remindReason = joinReasons('没说几点，先按 9:00',
      dateMissing ? '没说哪天，先按明天' : undefined, draft.planDateReason, draft.dueReason)
  }

  if (type === 'WORK_NOTE') {
    draft.date = date?.date ?? ctx.today
    if (date?.unsure) { draft.dateUnsure = true; draft.dateReason = date.reason }
  }

  const title = trimPunctuation(trimPunctuation(rest.replace(/\s{2,}/g, ' ').replace(/[，,]{2,}/g, '，'))
    .replace(/^(记得|要)/, ''))
  draft.title = title || original
  return draft
}

export function parseCapture(text: string, ctx: ParseContext): Draft[] {
  const trimmed = text.trim()
  if (!trimmed) return []
  parseDateKey(ctx.today)
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(ctx.now)) throw new RangeError('now 必须是 HH:MM 时间')
  const parts = splitMulti(trimmed) ?? [trimmed]
  return parts.map(part => parseOne(part, ctx))
}

/** 随手记提醒跟安排日：缺安排日时沿用提醒那天，供规则界面和 AI 校验共用。 */
export function captureReminderPlan(planDate: string | null, reminderDate: string): { planDate: string; reason?: string } {
  return planDate ? { planDate } : { planDate: reminderDate, reason: '没说哪天，按提醒那天' }
}
