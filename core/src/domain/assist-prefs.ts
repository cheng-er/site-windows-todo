/* 页边 AI 助手在 ui-prefs 里的形状（P2 线 D1）
 *
 * 只存本机界面偏好；不进事项数据库、不进同步协议。
 * 全部按业务日失效：`day` 对不上今天就当没有——解析时整个丢掉（返工 r2 / R1-I2）。
 *
 * 这里只管**形状与解析**，生成/校验逻辑在 `core/src/service/assist.ts`。
 */

import { todayKey } from './date.ts'

/** 「先做这 3 件」/「还没排进今天」里的一条建议；reason 已截到 40 字。 */
export interface AssistPick {
  id: string
  reason: string
}

/** 四象限 AI 体检的建议。plan 才有 date（YYYY-MM-DD）。 */
export type AssistSugKind = 'up' | 'down' | 'plan'
export interface AssistSug extends AssistPick {
  kind: AssistSugKind
  date?: string
}

/** 集合签名（返工 r2 / M-9）：不落完整 id 列表，只记「条数 + 排序后 id 串的哈希」。
 *  只用来判断「集合变没变」——变了出「重新检查」。500 条以上照常能存。 */
export interface SetSig {
  n: number
  h: string
}

/** 「我的一天」旁注的当日缓存。sig 是当时发出去依据的待办集合，变了就该「重新检查」。 */
export interface MyDayAssistCache {
  day: string
  domain: 'work' | 'daily' | 'all'
  /** 发请求时今天待办的集合签名，「重新检查」的依据。 */
  sig: SetSig
  first: AssistPick[]
  addToday: AssistPick[]
  /** 回答卡片底部的来源标注 */
  provider: string
  model: string
  /** 「采纳顺序」留下的 1/2/3 标记（数组顺序即序号）；只当天有效。 */
  order: string[]
  /** 「知道了」当天收起旁注 */
  dismissed: boolean
}

/** 四象限体检盒的 AI 块当日缓存。
 *  建议的「不用」沿用 `checkup-prefs` 的按天失效清单（键 `ai:{kind}:{id}`），这里不重复记。 */
export interface QuadAssistCache {
  day: string
  domain: 'work' | 'daily' | 'all'
  sig: SetSig
  suggestions: AssistSug[]
  provider: string
  model: string
}

/* 缓存按 `day|domain` 分槽（返工 r1 / I-3）：每个归属各自一条，
 * 切换归属来回不重发、「知道了」和 1/2/3 号码各记各的。
 * 每天每侧最多 3 个槽（work/daily/all 正好），落盘和解析都只留当天的（R1-I2）。 */
export type AssistDomain = 'work' | 'daily' | 'all'
export type AssistSlotKey = string   // `${day}|${domain}`

export interface AssistPrefs {
  myday?: Record<AssistSlotKey, MyDayAssistCache>
  quad?: Record<AssistSlotKey, QuadAssistCache>
}

const DAY = /^\d{4}-\d{2}-\d{2}$/
const isDay = (s: unknown): s is string =>
  typeof s === 'string' && DAY.test(s) && Number.isFinite(Date.parse(s))
  && new Date(s).toISOString().slice(0, 10) === s

const isIdList = (v: unknown, max: number): v is string[] =>
  Array.isArray(v) && v.length <= max && v.every(x => typeof x === 'string' && x.length > 0 && x.length <= 128)

/** sig：条数有限整数（500 条以上照样能存——这正是换签名的原因），哈希是短字符串。 */
const isSig = (v: unknown): v is SetSig =>
  !!v && typeof v === 'object'
  && Number.isInteger((v as SetSig).n) && (v as SetSig).n >= 0 && (v as SetSig).n <= 100000
  && typeof (v as SetSig).h === 'string' && (v as SetSig).h.length > 0 && (v as SetSig).h.length <= 32

const isPick = (v: unknown): v is AssistPick =>
  !!v && typeof v === 'object'
  && typeof (v as AssistPick).id === 'string' && (v as AssistPick).id.length <= 128
  && typeof (v as AssistPick).reason === 'string' && (v as AssistPick).reason.length <= 100

const isSug = (v: unknown): v is AssistSug =>
  isPick(v)
  && ['up', 'down', 'plan'].includes((v as AssistSug).kind)
  && ((v as AssistSug).date === undefined || isDay((v as AssistSug).date))

const pick = (v: unknown): AssistPick => ({ id: (v as AssistPick).id, reason: (v as AssistPick).reason })
const sug = (v: unknown): AssistSug => {
  const s = v as AssistSug
  return s.date === undefined ? { kind: s.kind, id: s.id, reason: s.reason } : { kind: s.kind, id: s.id, reason: s.reason, date: s.date }
}

function parseMyDay(raw: unknown): MyDayAssistCache | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const v = raw as Record<string, unknown>
  if (!isDay(v['day']) || !['work', 'daily', 'all'].includes(v['domain'] as string)
    || !isSig(v['sig'])) return undefined
  if (!Array.isArray(v['first']) || v['first'].length > 3 || !v['first'].every(isPick)) return undefined
  if (!Array.isArray(v['addToday']) || v['addToday'].length > 2 || !v['addToday'].every(isPick)) return undefined
  if (typeof v['provider'] !== 'string' || v['provider'].length > 128
    || typeof v['model'] !== 'string' || v['model'].length > 256
    || !isIdList(v['order'], 3) || typeof v['dismissed'] !== 'boolean') return undefined
  return {
    day: v['day'], domain: v['domain'] as MyDayAssistCache['domain'],
    sig: { n: (v['sig'] as SetSig).n, h: (v['sig'] as SetSig).h },
    first: (v['first'] as AssistPick[]).map(pick),
    addToday: (v['addToday'] as AssistPick[]).map(pick),
    provider: v['provider'], model: v['model'],
    order: v['order'] as string[], dismissed: v['dismissed'],
  }
}

function parseQuad(raw: unknown): QuadAssistCache | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const v = raw as Record<string, unknown>
  if (!isDay(v['day']) || !['work', 'daily', 'all'].includes(v['domain'] as string)
    || !isSig(v['sig'])) return undefined
  if (!Array.isArray(v['suggestions']) || v['suggestions'].length > 5 || !v['suggestions'].every(isSug)) return undefined
  if (typeof v['provider'] !== 'string' || v['provider'].length > 128
    || typeof v['model'] !== 'string' || v['model'].length > 256) return undefined
  return {
    day: v['day'], domain: v['domain'] as QuadAssistCache['domain'],
    sig: { n: (v['sig'] as SetSig).n, h: (v['sig'] as SetSig).h },
    suggestions: (v['suggestions'] as AssistSug[]).map(sug),
    provider: v['provider'], model: v['model'],
  }
}

/** 槽表：`{ "YYYY-MM-DD|domain": 缓存 }`——逐条解析，键与内容 day/domain 对不上、
 *  或内容不是当天（R1-I2）就丢；一条坏了不连坐别的。 */
function parseSlots<T extends { day: string; domain: string }>(
  raw: unknown, one: (v: unknown) => T | undefined, day: string,
): Record<AssistSlotKey, T> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const out: Record<AssistSlotKey, T> = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const c = one(v)
    if (!c || c.day !== day || k !== `${c.day}|${c.domain}`) continue
    out[k] = c
  }
  return Object.keys(out).length ? out : undefined
}

/** `day` 缺省取当前业务日；只留 `day` 当天的槽（R1-I2）。 */
export function parseAssistPrefs(raw: unknown, day = todayKey(Date.now())): AssistPrefs | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const v = raw as Record<string, unknown>
  const out: AssistPrefs = {}
  const myday = parseSlots(v['myday'], parseMyDay, day)
  const quad = parseSlots(v['quad'], parseQuad, day)
  if (myday) out.myday = myday
  if (quad) out.quad = quad
  if (!myday && !quad && (v['myday'] !== undefined || v['quad'] !== undefined)) return undefined
  return out
}
