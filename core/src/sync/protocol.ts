/* 事项池协议 1.1 —— 线格式的类型、常量与解析
 *
 * **本文件的每一条都出自契约，不是设计。** 出处：
 *   `site-windows-r2\设计\契约\03-同步协议（现行）.md`
 *   `site-windows-r2\设计\契约\02-数据字典（现行）.md`
 *   `site-windows-r2\设计\契约\item-pool-contract.json`
 *   金标 fixture（副本在 `core/test/fixtures/`）
 *
 * 方向别搞反（读契约时最容易错的一处）：
 *   **上行 = 手机 → 电脑，是快照**（`items` ＋ `recent_closed` ＋ `tombstones`）
 *   **下行 = 电脑 → 手机，是事件**（create/due/close/status/promote/remind/delete）
 * 所以 `sync_outbox` 里存的是下行事件。
 */

import type { CanonicalStatus, CanonicalType, IssueCategory } from '../types.ts'
import { WIRE_TZ_OFFSET_MIN } from '../domain/date.ts'

export const ENVELOPE_SCHEMA_VERSION = '1.0'
export const PROTOCOL_VERSION = '1.1'

/** 能力位线名。缺省或非对象 = legacy 对端。 */
export const CAPABILITIES = [
  'canonical_three_types',
  'canonical_three_statuses',
  'field_presence',
  'tombstones',
  'downlink_ack_v1',
] as const
export type Capability = typeof CAPABILITIES[number]

/** 旧位名视为同义（契约 v2 `capability_aliases`），两端升级先后无关。 */
const CAPABILITY_ALIASES: Record<string, Capability> = {
  canonical_five_types: 'canonical_three_types',
  canonical_six_statuses: 'canonical_three_statuses',
}

/* ── 兼容读取：**只读不写**，永不出现在上行/下行/库写入 ───────────
 * 出自 CR-099 的 frozen_note。旧 APK 残留数据里还有这些值，
 * 读进来要映射，但**我们自己发出去的一律是三类三状态**。 */
const COMPAT_TYPE: Record<string, CanonicalType> = {
  DAILY_REMINDER: 'WORK_TASK',
  SITE_FACT: 'WORK_NOTE',
}
const COMPAT_STATUS: Record<string, CanonicalStatus> = {
  IN_PROGRESS: 'FOLLOW_UP',
  WAITING: 'FOLLOW_UP',
  CANCELLED: 'DONE',
}

/** legacy 投影：三类三状态与它 **1:1 双向可逆**。 */
const LEGACY_TYPE_TO_CANONICAL: Record<string, CanonicalType> = {
  issue: 'SITE_ISSUE', task: 'WORK_TASK', note: 'WORK_NOTE',
}
export const CANONICAL_TO_LEGACY_TYPE: Record<CanonicalType, string> = {
  SITE_ISSUE: 'issue', WORK_TASK: 'task', WORK_NOTE: 'note',
}
const LEGACY_STATUS_TO_CANONICAL: Record<string, CanonicalStatus> = {
  未处理: 'OPEN', 跟进中: 'FOLLOW_UP', 已闭环: 'DONE',
}
export const CANONICAL_TO_LEGACY_STATUS: Record<CanonicalStatus, string> = {
  OPEN: '未处理', FOLLOW_UP: '跟进中', DONE: '已闭环',
}

export const VALID_TYPES = new Set<string>(['SITE_ISSUE', 'WORK_TASK', 'WORK_NOTE'])
export const VALID_STATUSES = new Set<string>(['OPEN', 'FOLLOW_UP', 'DONE'])
export const VALID_CATEGORIES = new Set<string>(['安全', '质量', '进度', '协调'])

/** 下行事件名 */
export const DOWNLINK_EVENTS = [
  'create', 'due', 'close', 'status', 'promote', 'remind', 'delete',
] as const
export type DownlinkEvent = typeof DOWNLINK_EVENTS[number]

/* ── 能力位 ──────────────────────────────────────────────────── */

export interface PeerCapabilities {
  canonicalThreeTypes: boolean
  canonicalThreeStatuses: boolean
  fieldPresence: boolean
  tombstones: boolean
  downlinkAckV1: boolean
  /** 契约原话：「缺省或非对象 = legacy 对端」 */
  legacy: boolean
}

export function parseCapabilities(raw: unknown): PeerCapabilities {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      canonicalThreeTypes: false, canonicalThreeStatuses: false,
      fieldPresence: false, tombstones: false, downlinkAckV1: false, legacy: true,
    }
  }
  const on = new Set<Capability>()
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (v !== true) continue
    const name = (CAPABILITY_ALIASES[k] ?? k) as Capability
    if ((CAPABILITIES as readonly string[]).includes(name)) on.add(name)
  }
  return {
    canonicalThreeTypes: on.has('canonical_three_types'),
    canonicalThreeStatuses: on.has('canonical_three_statuses'),
    fieldPresence: on.has('field_presence'),
    tombstones: on.has('tombstones'),
    downlinkAckV1: on.has('downlink_ack_v1'),
    legacy: false,
  }
}

/* ── 类型 / 状态归一 ─────────────────────────────────────────── */

/**
 * 把线上的类型读成三类之一。
 *
 * 优先级：`canonical_type`（含兼容别名）→ `item_type` 的 legacy 投影。
 * 两个都给不出合法值就返回 null，**调用方按畸形处理，不要猜一个默认值**——
 * 猜错会把一条问题记成待办，而且没有任何迹象。
 */
export function readType(raw: Record<string, unknown>): CanonicalType | null {
  const c = raw['canonical_type']
  if (typeof c === 'string') {
    if (VALID_TYPES.has(c)) return c as CanonicalType
    const compat = COMPAT_TYPE[c]
    if (compat) return compat
  }
  const legacy = raw['item_type']
  if (typeof legacy === 'string') {
    const t = LEGACY_TYPE_TO_CANONICAL[legacy]
    if (t) return t
  }
  return null
}

/** 同上，状态。 */
export function readStatus(raw: Record<string, unknown>): CanonicalStatus | null {
  const c = raw['canonical_status']
  if (typeof c === 'string') {
    if (VALID_STATUSES.has(c)) return c as CanonicalStatus
    const compat = COMPAT_STATUS[c]
    if (compat) return compat
  }
  const legacy = raw['status']
  if (typeof legacy === 'string') {
    const s = LEGACY_STATUS_TO_CANONICAL[legacy]
    if (s) return s
  }
  return null
}

export function readCategory(raw: Record<string, unknown>): IssueCategory | null {
  const c = raw['category']
  return typeof c === 'string' && VALID_CATEGORIES.has(c) ? c as IssueCategory : null
}

/* ── 时间戳 ──────────────────────────────────────────────────── */

/**
 * 读一个毫秒戳。
 *
 * **缺失一律当 0，不是「当前时间」也不是「无穷大」。**
 * 版本戳是 LWW 的胜负依据，缺失意味着对端没有主张——
 * 给它一个当前时间等于让一条没有版本信息的数据赢过所有本地修改。
 * 0 是最弱主张，这是安全的一侧。
 */
export function readMs(raw: Record<string, unknown>, key: string): number {
  const v = raw[key]
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return Math.trunc(v)
  return 0
}

/** ms → 线上的 ISO 串。协议要求每个时间戳都带 ISO 与 ms 两份。偏移固定线上锚点 +08:00，与本机时区无关。 */
export function isoOf(ms: number, tzOffsetMinutes = WIRE_TZ_OFFSET_MIN): string {
  if (!ms) return ''
  const sign = tzOffsetMinutes >= 0 ? '+' : '-'
  const abs = Math.abs(tzOffsetMinutes)
  const hh = String(Math.floor(abs / 60)).padStart(2, '0')
  const mm = String(abs % 60).padStart(2, '0')
  const d = new Date(ms + tzOffsetMinutes * 60_000)
  const p = (n: number): string => String(n).padStart(2, '0')
  /* **毫秒要保留。**
   *
   * 阶段 6 离线对拍抓到的：老 C# 版发的是 `…T09:11:56.708+08:00`，
   * 我们发的是 `…T09:11:56+08:00` —— 其余字段（含 `closed_at_ms`）全都一致，
   * 只差这三位。**语义没丢**（毫秒在 `closed_at_ms` 里），
   * 但**零差异永远达不到**：每一条 close 事件都会被判为不一致，
   * 于是真正的差异就淹没在噪声里了。
   *
   * 金标 fixture 两种形态都有（`"…T12:00:00+08:00"` 与 `"…T10:00:00.456+08:00"`），
   * 所以带毫秒不违约。**跟老版对齐，让对拍能收敛到零。**
   *
   * 毫秒为 0 时也补 `.000`：不补的话同一个字段在不同时刻形态不同，
   * 对拍脚本还得为它开特例。 */
  const ms3 = String(d.getUTCMilliseconds()).padStart(3, '0')
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`
    + `T${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}.${ms3}`
    + `${sign}${hh}:${mm}`
}

/* ── 字段 presence ───────────────────────────────────────────── */

export type Presence<T> =
  /** 键缺失 = 无断言，本地值不动 */
  | { kind: 'absent' }
  /** 空串 / null = 显式清空（需 field_presence 能力） */
  | { kind: 'clear' }
  | { kind: 'value'; value: T }

/**
 * 读一个可 presence 的字段。
 *
 * 契约原话：「键缺失 = 无断言；空串/null = 显式清空（需 `field_presence`）」。
 *
 * **没有 field_presence 能力的对端，空串只能当「无断言」**——
 * 否则一个 legacy 对端的空字段会把本地的截止日期清掉，
 * 而它其实只是不支持这个字段而已。
 */
export function readPresence(
  raw: Record<string, unknown>, key: string, caps: PeerCapabilities,
): Presence<string> {
  if (!(key in raw)) return { kind: 'absent' }
  const v = raw[key]
  if (v === null || v === '') {
    return caps.fieldPresence ? { kind: 'clear' } : { kind: 'absent' }
  }
  if (typeof v === 'string') return { kind: 'value', value: v }
  return { kind: 'absent' }
}

/* ── 信封 ────────────────────────────────────────────────────── */

export interface UplinkEnvelope {
  caps: PeerCapabilities
  ackedDeliveryId: string | null
  generatedAt: string
  items: Record<string, unknown>[]
  recentClosed: Record<string, unknown>[]
  tombstones: Record<string, unknown>[]
}

export class EnvelopeError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
    this.name = 'EnvelopeError'
  }
}

/**
 * 解析上行信封。
 *
 * **信封级错误是硬失败**（契约：「信封版本非法仍是整文件硬失败」）——
 * 与单条畸形不同，那个只记 malformed 然后继续。
 * 区别的理由：信封坏了说明整个文件不可信，继续解析等于拿垃圾当数据。
 */
export function parseUplink(raw: unknown): UplinkEnvelope {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new EnvelopeError('BAD_ENVELOPE', '上行不是对象')
  }
  const o = raw as Record<string, unknown>

  if (o['schema_version'] !== ENVELOPE_SCHEMA_VERSION) {
    throw new EnvelopeError('BAD_SCHEMA_VERSION',
      `schema_version 必须是 ${ENVELOPE_SCHEMA_VERSION}，实得 ${String(o['schema_version'])}`)
  }
  if (!Array.isArray(o['items'])) {
    throw new EnvelopeError('BAD_ENVELOPE', 'items 必须是数组')
  }
  if (!Array.isArray(o['recent_closed'])) {
    throw new EnvelopeError('BAD_ENVELOPE', 'recent_closed 必须是数组')
  }
  // tombstones 可选
  const tomb = o['tombstones']
  if (tomb !== undefined && !Array.isArray(tomb)) {
    throw new EnvelopeError('BAD_ENVELOPE', 'tombstones 若存在必须是数组')
  }
  const ackedDeliveryId = readOptionalDeliveryId(o, 'acked_delivery_id')

  const objs = (a: unknown[]): Record<string, unknown>[] =>
    a.filter((x): x is Record<string, unknown> =>
      x !== null && typeof x === 'object' && !Array.isArray(x))

  return {
    caps: parseCapabilities(o['capabilities']),
    ackedDeliveryId,
    generatedAt: typeof o['generated_at'] === 'string' ? o['generated_at'] : '',
    items: objs(o['items']),
    recentClosed: objs(o['recent_closed']),
    tombstones: tomb ? objs(tomb) : [],
  }
}

export const MAX_DELIVERY_ID_LENGTH = 128

export function isValidDeliveryId(value: string): boolean {
  return value.length >= 1 && value.length <= MAX_DELIVERY_ID_LENGTH
}

function readOptionalDeliveryId(raw: Record<string, unknown>, key: string): string | null {
  if (!(key in raw)) return null
  const value = raw[key]
  if (typeof value === 'string' && isValidDeliveryId(value)) return value
  throw new EnvelopeError('BAD_DELIVERY_ID', `${key} 必须是 1..${MAX_DELIVERY_ID_LENGTH} 个字符`)
}
