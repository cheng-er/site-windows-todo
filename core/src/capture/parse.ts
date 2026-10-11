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
  index: number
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
// 拒绝形状和正常日期在同一轮扫描中消费，不逐候选重扫范围或长后缀。
const RE_DATE = /(?<range>(?:下周|周|星期)[一二三四五六日天](?:\s*(?:到|至|[-—~～])\s*(?:下周|周|星期)?[一二三四五六日天])+)|(?<frequency>(?:下周|周|星期)[一二两三四五六七八九十日天\d]+\s*次(?!数))|(?<daily>(?:周|星期)日\s*常(?!规|去))|(?<past>上\s*(?:周|星期)[一二三四五六日天])|(?<relativeRejected>[之负/-]\s*(?:\d+|[一二两三四五六七八九十]{1,3})天后)|(?<word>大后天|后天|明天|今天|今晚|下周[一二三四五六日天]?|(?:周|星期)[一二三四五六日天]|(?<!\d)(?<month>\d+)月(?<monthDay>\d+)[日号]|(?<![\d月])(?<day>\d+)[日号](?![楼院栋线房])|月底|(?<![\d零一二两三四五六七八九十百千万亿.．点+\-/／eE负－−﹣＋])(?<days>\d+|[一二两三四五六七八九十]{1,3})天后)(?<deadline>之前|以前|前(?![往台门期面])|截止)?/g
// 中文分钟仅在分后为句末、标点、空白或钟时消费；分公司等仍留给标题。
// 时段词只定义一次：RE_TIME、RE_PERIOD 与冒号例外共用，加词时不会只在部分地方生效。
const CLOCK_PERIOD_WORDS = ['早上', '上午', '中午', '下午', '晚上', '傍晚']
const RE_TIME = new RegExp(String.raw`(?<!\d)(?:(${CLOCK_PERIOD_WORDS.join('|')})\s*)?(\d+|[一二两三四五六七八九十]{1,3}|零(?=\s*点\s*(?:半|\d+分|[零一二两三四五六七八九十]{1,3}分(?=$|[\s\p{P}\p{Z}]|钟)|[^\d零一二两三四五六七八九十几]|$)))\s*(?:点|:)\s*(半|\d+分?|(?<chineseMinute>[零一二两三四五六七八九十]{1,3})分(?=$|[\s\p{P}\p{Z}]|钟))?(?!\d)`, 'gu')
const RE_PERIOD = new RegExp(`(${CLOCK_PERIOD_WORDS.join('|')})`, 'g')
const RE_VAGUE = /过两天|过几天|这两天|改天|抽空/g
const RE_RELATIVE_NUMBER = /^(?:\d+|[一二两三四五六七八九]|十[一二两三四五六七八九]?|[一二两三四五六七八九]十[一二两三四五六七八九]?)$/
const RE_CLOCK_SEPARATOR = /[\s\p{P}\p{S}\p{Z}]/u
const RE_CLOCK_END = /^(?:$|[\s\p{P}\p{Z}])/u
// 这些时段仅为中文零点提供紧邻依据，不增加非零钟点或默认时段语法。
const ZERO_PERIOD_WORDS = ['凌晨', '夜里', '午夜', '半夜', '深夜', '清晨', '早晨', '夜晚']
const RE_ZERO_PERIOD = new RegExp(ZERO_PERIOD_WORDS.join('|'), 'g')
// 冒号后无分钟时，数字前紧挨任一时段词（含日期词「今晚」）即按「X点」处理。
const RE_PERIOD_TAIL = new RegExp(`(?:${[...CLOCK_PERIOD_WORDS, ...ZERO_PERIOD_WORDS, '今晚'].join('|')})[ \t\u3000]*$`)
const MAX_PERIOD_WORD_LENGTH = Math.max(...[...CLOCK_PERIOD_WORDS, ...ZERO_PERIOD_WORDS, '今晚'].map(word => word.length))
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

interface DateScan { read: DateRead | null; clockStarts: Set<number> }

function nextClockStart(text: string, start: number): number {
  while (start < text.length) {
    const character = String.fromCodePoint(text.codePointAt(start)!)
    if (!RE_CLOCK_SEPARATOR.test(character)) break
    start += character.length
  }
  return start
}

function readDate(text: string, today: string): DateScan {
  const scan: DateScan = { read: null, clockStarts: new Set() }
  // 保持基线的模糊日期优先级，同时记录每个日期词后紧邻的钟点位置。
  for (const vague of text.matchAll(RE_VAGUE)) {
    if (!scan.read) scan.read = {
      index: vague.index, seg: vague[0], date: addDays(today, 2), deadline: false,
      unsure: true, reason: `「${vague[0]}」没说哪天，先按后天`,
    }
    scan.clockStarts.add(nextClockStart(text, vague.index + vague[0].length))
  }
  for (const match of text.matchAll(RE_DATE)) {
    const groups = match.groups!
    if (groups.range || groups.frequency || groups.daily || groups.past || groups.relativeRejected) continue
    if (groups.days && /第\s*$/.test(text.slice(Math.max(0, match.index - 16), match.index))) continue
    const date = resolveDate(match, today)
    if (!date) continue
    if (!scan.read) scan.read = date
    scan.clockStarts.add(nextClockStart(text, match.index + match[0].length))
  }
  return scan
}

function resolveDate(match: RegExpExecArray, today: string): DateRead | null {
  const groups = match.groups!
  const word = groups.word!
  let resolved: Pick<DateRead, 'date' | 'unsure' | 'reason'>
  if (word === '今天' || word === '今晚') resolved = { date: today }
  else if (word === '明天') resolved = { date: addDays(today, 1) }
  else if (word === '后天') resolved = { date: addDays(today, 2) }
  else if (word === '大后天') resolved = { date: addDays(today, 3) }
  else if (word === '下周') resolved = {
    date: weekdayDate(1, true, today).date, unsure: true, reason: '「下周」没说周几，先按周一',
  }
  else if (word.startsWith('下周')) resolved = weekdayDate(WDN[word[2]!]!, true, today)
  else if (/^(周|星期)/.test(word)) resolved = weekdayDate(WDN[word[word.length - 1]!]!, false, today)
  else if (groups.days) {
    if (!RE_RELATIVE_NUMBER.test(groups.days)) return null
    const days = cnNum(groups.days)
    if (days < 1 || days > 999) return null
    resolved = { date: addDays(today, days) }
  }
  else if (groups.month) {
    if (groups.month.length > 2 || groups.monthDay!.length > 2) return null
    const { year, month: todayMonth, day: todayDay } = parseDateKey(today)
    const month = Number(groups.month), day = Number(groups.monthDay)
    const nextYear = month < todayMonth || (month === todayMonth && day < todayDay)
    const targetYear = year + Number(nextYear)
    if (!validDay(targetYear, month, day)) return null
    resolved = nextYear
      ? { date: dateKey({ year: targetYear, month, day }), unsure: true, reason: '今年这天已经过了，先按明年' }
      : { date: dateKey({ year: targetYear, month, day }) }
  } else if (groups.day) {
    if (groups.day.length > 2) return null
    const { year, month } = parseDateKey(today)
    const day = Number(groups.day)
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
    index: match.index, seg: match[0], date: resolved.date, deadline: Boolean(groups.deadline), evening: word === '今晚',
    unsure: resolved.unsure, reason: resolved.reason,
  }
}

interface TimeScan { read: TimeRead | null; attempted: boolean; abandoned: number[] }

function readTime(text: string, date: DateRead | null, clockStarts: Set<number>): TimeScan {
  const dateEnd = date ? date.index + date.seg.length : -1
  // 等长遮住已取出的日期，避免\u201C下周三：\u201D和\u201C周三三点\u201D被拼进钟点数字。
  const clockText = date ? text.slice(0, date.index) + ' '.repeat(date.seg.length) + text.slice(dateEnd) : text
  const periods: { index: number; name: string }[] = []
  for (const match of text.matchAll(RE_PERIOD)) {
    periods.push({ index: match.index, name: match[1]! })
    clockStarts.add(nextClockStart(text, match.index + match[0].length))
  }
  const zeroClockStarts = new Set<number>()
  for (const match of text.matchAll(RE_ZERO_PERIOD)) {
    zeroClockStarts.add(nextClockStart(text, match.index + match[0].length))
  }
  const invalidPeriods = new Set<number>()
  let attempted = false
  const abandoned: number[] = []
  let read: TimeRead | null = null
  for (const match of clockText.matchAll(RE_TIME)) {
    const clockStart = match.index + match[0].search(/\S/)
    const before = text.slice(Math.max(0, clockStart - 16), clockStart)
    const after = text.slice(match.index + match[0].length, match.index + match[0].length + 32)
    const period = match[1]
    // 冒号后没有分钟数字或「半」不算钟点；紧挨时段词（含今晚）时按「X点」处理。
    // 只跨过紧邻横向空白，遇换行即停，再回看最长时段词；既不截断空白，也不逐候选重扫整个前缀。
    let periodEnd = clockStart
    while (periodEnd > 0 && /[ \t\u3000]/u.test(text[periodEnd - 1]!)) periodEnd--
    const adjacentPeriod = Boolean(period) || RE_PERIOD_TAIL.test(text.slice(Math.max(0, periodEnd - MAX_PERIOD_WORD_LENGTH), periodEnd))
    if (match[0].includes(':') && match[3] === undefined && !adjacentPeriod) {
      abandoned.push(match.index + match[0].indexOf(':'))
      continue
    }
    // 首个有效钟点仍优先；继续扫描仅为收集后面的废弃冒号。
    if (read) continue
    const clockContext = /:/.test(match[0]) || Boolean(period) || clockStarts.has(clockStart)
      || /^(?:之前|以前|前|以后|左右|整(?!改))/.test(after)
    if (match[2] === '零') {
      const clockEnd = match.index + match[0].trimEnd().length
      const adjacent = Boolean(period) || clockStarts.has(clockStart) || zeroClockStarts.has(clockStart)
      if (!adjacent && !RE_CLOCK_END.test(text.slice(clockEnd, clockEnd + 2))) continue
    }
    if (!clockContext) {
      if (/第\s*$/.test(before)) continue
      if (cnNum(match[2]!) === 1 && !match[3] && (/^(?:儿|点)/.test(after)
        || /有\s*$/.test(before) || (match[2] === '一' && !before.trim() && !after))) continue
      if (cnNum(match[2]!) === 0 && ((match[3] && /^\d+$/.test(match[3]))
        || /^[零一二两三四五六七八九十几]/.test(after))) continue
      if (/^(?:建议|意见|问题|原因|要求|注意(?:事项|$))/.test(after)) continue
      const point = match[0].indexOf('点')
      const decimal = point >= 0 && /^[\d零一二两三四五六七八九十几]/.test(text[match.index + point + 1] ?? '')
      if (decimal && /^(?:[零一二两三四五六七八九十几\d]+\s*)?(?:米|毫米|厘米|公里|吨|公斤|万元|百分点)/.test(after)) continue
    }
    attempted = true
    let hour = cnNum(match[2]!)
    const chineseMinute = match.groups?.chineseMinute
    const minute = chineseMinute
      ? chineseMinute === '零' || RE_RELATIVE_NUMBER.test(chineseMinute) ? cnNum(chineseMinute) : NaN
      : match[3] === '半' ? 30 : match[3] ? parseInt(match[3], 10) : 0
    if (/^\d{3,}$/.test(match[2]!) || /^\d{3,}/.test(match[3] ?? '')
      || !Number.isInteger(hour) || !Number.isInteger(minute) || hour > 23 || minute > 59) {
      // 只标记无效钟点自身附着的时段，独立时段仍能在后面默认识别。
      if (period) invalidPeriods.add(match.index + match[0].indexOf(period))
      continue
    }
    let unsure: true | undefined, reason: string | undefined
    if (match[2] === '零') hour = 0
    else if (period && /下午|晚上|傍晚/.test(period) && hour < 12) hour += 12
    else if (period === '中午' && hour < 5) hour += 12
    else if (!period && date?.evening && hour >= 1 && hour <= 11) hour += 12
    else if (!period && hour >= 1 && hour <= 6) {
      hour += 12
      unsure = true
      reason = `没说上午还是下午，先按 ${hour}:${pad(minute)}`
    }
    read = { seg: match[0].trimStart(), time: `${pad(hour)}:${pad(minute)}`, unsure, reason }
  }
  if (read) return { read, attempted, abandoned }
  for (const candidate of periods) {
    if (invalidPeriods.has(candidate.index)) continue
    const period = candidate.name
    const hour = PERIOD_DEFAULT[period]!
    return { read: {
      seg: period, time: `${pad(hour)}:00`, unsure: true,
      reason: `「${period}」没说几点，先按 ${hour}:00`,
    }, attempted, abandoned }
  }
  return { read: null, attempted, abandoned }
}

interface TextPart { text: string; start: number }

function splitParts(text: string, separator: RegExp): TextPart[] {
  const parts: TextPart[] = []
  let start = 0
  for (const match of text.matchAll(separator)) {
    parts.push({ text: text.slice(start, match.index), start })
    start = match.index + match[0].length
  }
  parts.push({ text: text.slice(start), start })
  return parts
}

function trimmedPart(part: TextPart, text: string): TextPart {
  return { text, start: part.start + part.text.indexOf(text) }
}

function splitMulti(value: string): TextPart[] | null {
  let parts: TextPart[] | null = null
  if (/[①②③④⑤⑥⑦⑧⑨]/.test(value)) {
    parts = splitParts(value, /[①②③④⑤⑥⑦⑧⑨]/g)
    parts.shift()
  } else {
    const lines = splitParts(value, /\n+/g).map(part => trimmedPart(part, part.text.trim())).filter(part => part.text)
    if (lines.length >= 2) {
      parts = lines
      if (/[:：]$/.test(parts[0]!.text) && parts[0]!.text.length <= 12) parts.shift()
    } else if ((value.match(/(?:^|[\s，,；;。])\d[.、．)]/g) ?? []).length >= 2) {
      parts = splitParts(value, /(?:^|[\s，,；;。])\d[.、．)]/g)
      parts.shift()
    }
  }
  if (!parts) return null
  const cleaned = parts.map(part => trimmedPart(part, part.text.replace(/^[\s，,；;。、]+|[\s，,；;。、]+$/g, '')))
    .filter(part => part.text)
  return cleaned.length >= 2 ? cleaned : null
}

function joinReasons(...reasons: (string | undefined)[]): string | undefined {
  return reasons.filter(Boolean).join('；') || undefined
}

/** 成对括号/引号：开 → 合。1.4.4 F2（上屏次要-2）：首尾的这些符号只要配得上对，就是标题的一部分，不能去。
 *  中文弯引号用转义写：这里匹配的是用户输入，不是界面文案（check-copy 只拦字面弯引号）。 */
const PAIRED_PUNCTUATION: Record<string, string> = {
  '（': '）', '(': ')', '【': '】', '[': ']', '「': '」', '《': '》', '\u201C': '\u201D',
}
const CLOSING_PUNCTUATION = new Set(Object.values(PAIRED_PUNCTUATION))

/** 配上对、且里面有正文的括号/引号所在位置（按嵌套配对；配不上的、交叉的、空的都不算）。
 *  返工 r1（终验 M1）：只和栈顶配对——闭符对上更深的开符即为交叉（「（【复核资料）】」），两边都不算；
 *  里面只有空白/标点的一对（「（）」「“”」，或剪掉日期后剩下的「（）」）是装饰，不保护。 */
function pairedPositions(value: string): Set<number> {
  const kept = new Set<number>()
  const stack: { at: number; close: string }[] = []
  for (let index = 0; index < value.length; index++) {
    const character = value[index]!
    const close = PAIRED_PUNCTUATION[character]
    if (close) { stack.push({ at: index, close }); continue }
    if (!CLOSING_PUNCTUATION.has(character)) continue
    const match = stack.findLastIndex(open => open.close === character)
    if (match < 0) continue
    const open = stack[match]!
    if (match === stack.length - 1 && /[^\s\p{P}]/u.test(value.slice(open.at + 1, index))) {
      kept.add(open.at); kept.add(index)
    }
    stack.length = match
  }
  return kept
}

/** 去掉首尾的空白和标点；成对的括号/引号保留（「临边防护栏杆缺失（3号楼西侧）」「（重要）明天交资料」）。
 *  剩下的全是标点（如一对空括号）时视为装饰，和原来一样返回空串。 */
function trimPunctuation(value: string): string {
  const kept = pairedPositions(value)
  const strippable = (index: number): boolean => !kept.has(index) && /[\s\p{P}]/u.test(value[index]!)
  let start = 0
  let end = value.length
  while (start < end && strippable(start)) start++
  while (end > start && strippable(end - 1)) end--
  const trimmed = value.slice(start, end)
  return /^[\s\p{P}]*$/u.test(trimmed) ? '' : trimmed
}

/** 识别剪掉日期/时间后会在原处留空格；括号现在保留了，就把贴着括号的空格收掉：
 *  全角括号/引号内外都不留（「（ 建议）」「（重要） 交资料」），半角只收括号里侧。 */
function tidyBracketSpaces(value: string): string {
  return value
    .replace(/([（【「《\u201C])[ \t\u3000]+/g, '$1').replace(/[ \t\u3000]+([）】」》\u201D])/g, '$1')
    .replace(/([）】」》\u201D])[ \t\u3000]+/g, '$1').replace(/[ \t\u3000]+([（【「《\u201C])/g, '$1')
    .replace(/([([])[ \t\u3000]+/g, '$1').replace(/[ \t\u3000]+([)\]])/g, '$1')
}

function parseOne(raw: string, ctx: ParseContext, original: string): Draft {
  let rest = raw
  const dates = readDate(rest, ctx.today)
  const date = dates.read
  const scan = readTime(raw, date, dates.clockStarts)
  let time = scan.read
  // 标记在原文中不存在，只替换废弃位置；其他时间被采用也不应剪掉这些冒号。
  let colonMarker = ''
  if (scan.abandoned.length) {
    const usedPrivateCharacters = new Set<number>()
    for (let index = 0; index < raw.length; index++) {
      const code = raw.charCodeAt(index)
      if (code >= 0xE000 && code <= 0xF8FF) usedPrivateCharacters.add(code)
    }
    let code = 0xE000
    while (code <= 0xF8FF && usedPrivateCharacters.has(code)) code++
    if (code <= 0xF8FF) colonMarker = String.fromCharCode(code)
    else {
      // BMP私用区全部用尽时，单次收集已有标记；选取过程仍为线性，不逐候选重扫全文。
      const usedIds = new Set(Array.from(raw.matchAll(/\uE000(\d+)\uE001/g), match => match[1]!))
      let markerId = 0
      while (usedIds.has(String(markerId))) markerId++
      colonMarker = `\uE000${markerId}\uE001`
    }
    const chars = raw.split('')
    for (const index of scan.abandoned) chars[index] = colonMarker
    rest = chars.join('')
  }
  if (date) rest = rest.replace(date.seg, ' ')
  if (time?.seg) rest = rest.replace(time.seg, ' ')
  if (!time && date?.evening && !scan.attempted) time = {
    time: '20:00', unsure: true, reason: '「今晚」没说几点，先按 20:00',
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
      const reason = /提前/.test(original) ? '「提前」没说哪天，先按前一天' : date.reason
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

  const title = tidyBracketSpaces(trimPunctuation(trimPunctuation(rest.replace(/\s{2,}/g, ' ').replace(/[，,]{2,}/g, '，'))
    .replace(/^(记得|要)/, '')))
  draft.title = (scan.abandoned.length ? title.replaceAll(colonMarker, ':') : title) || original
  return draft
}

export function parseCapture(text: string, ctx: ParseContext): Draft[] {
  // 拆条前仅统一全角数字和冒号；等长转换让各条原话按位置保留。
  const normalized = text.replace(/[０-９：]/g, character => character === '：'
    ? ':' : String(character.charCodeAt(0) - 0xff10))
  const trimmed = normalized.trim()
  const original = text.trim()
  if (!trimmed) return []
  parseDateKey(ctx.today)
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(ctx.now)) throw new RangeError('now 必须是 HH:MM 时间')
  const parts = splitMulti(trimmed) ?? [{ text: trimmed, start: 0 }]
  return parts.map(part => parseOne(part.text, ctx, original.slice(part.start, part.start + part.text.length)))
}

/** 随手记提醒跟安排日：缺安排日时沿用提醒那天，供规则界面和 AI 校验共用。 */
export function captureReminderPlan(planDate: string | null, reminderDate: string): { planDate: string; reason?: string } {
  return planDate ? { planDate } : { planDate: reminderDate, reason: '没说哪天，按提醒那天' }
}
