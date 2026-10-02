import { EnvelopeError, parseCapabilities, parseUplink } from './protocol.ts'
import { isDateKey } from '../domain/date.ts'
import type { Db } from '../db.ts'

export const FEATURES = ['domain_v1', 'my_day_date_v1'] as const
export type Feature = typeof FEATURES[number]
export type Writer = 'pc' | 'sj'
export type Field = 'domain' | 'my_day_date'
export type Outcome = 'APPLIED' | 'IDEMPOTENT' | 'STALE' | 'REJECTED'
export const REASONS = ['ISSUE_MUST_BE_WORK','VERSION_COLLISION','TARGET_MISSING','TARGET_DELETED',
  'TARGET_ARCHIVED','TARGET_CLOSED','TYPE_NOT_SCHEDULABLE','TYPE_CONFLICT'] as const
export const V2_STATE_KEY = 'sync_v2_state'
export const FORCE_LEGACY_KEY = 'sync_force_legacy_1_1'
export interface Session {
  state: 'INACTIVE' | 'OFFER_SAVED' | 'ACCEPT_SAVED' | 'ACTIVE_WAIT_UPLINK' | 'ACTIVE'
  offerId: string | null
  offered: Feature[]
  features: Feature[]
  revoked: string[]
}
export const inactive = (): Session => ({ state: 'INACTIVE', offerId: null, offered: [], features: [], revoked: [] })
export const object = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === 'object' && !Array.isArray(x)
export const identifier = (x: unknown): x is string => typeof x === 'string' && /^[\x20-\x7e]{1,128}$/.test(x)
export function canonical(x: unknown): string {
  if (Array.isArray(x)) return '[' + x.map(canonical).join(',') + ']'
  if (object(x)) return '{' + Object.keys(x).toSorted().map(k => JSON.stringify(k) + ':' + canonical(x[k])).join(',') + '}'
  return JSON.stringify(x) ?? 'null'
}
export const same = (a: unknown, b: unknown): boolean => canonical(a) === canonical(b)
export function ownCapabilities(force = false): Record<string, boolean> {
  return { canonical_three_types: true, canonical_three_statuses: true, field_presence: true,
    tombstones: true, downlink_ack_v1: true, item_pool_v2: !force, delivery_receipt_v2: true,
    domain_v1: true, my_day_date_v1: true }
}
export function basicV2(raw: unknown): boolean {
  if (!object(raw)) return false
  const c = parseCapabilities(raw)
  return c.canonicalThreeTypes && c.canonicalThreeStatuses && c.fieldPresence && c.tombstones && c.downlinkAckV1
    && raw.item_pool_v2 === true && raw.delivery_receipt_v2 === true
}
export function enabledFeatures(raw: unknown): Feature[] {
  return object(raw) && raw.field_presence === true ? FEATURES.filter(f => raw[f] === true) : []
}
export function readSession(db: Db): Session {
  const raw = db.get<{ v: string }>('SELECT v FROM meta WHERE k=?', V2_STATE_KEY)?.v
  if (raw === undefined) return inactive()
  const s: unknown = JSON.parse(raw)
  if (!object(s) || !['INACTIVE','OFFER_SAVED','ACCEPT_SAVED','ACTIVE_WAIT_UPLINK','ACTIVE'].includes(String(s.state))
    || !Array.isArray(s.revoked) || !s.revoked.every(identifier) || !Array.isArray(s.features) || !Array.isArray(s.offered)
    || !s.features.every(f => FEATURES.includes(f as Feature)) || !s.offered.every(f => FEATURES.includes(f as Feature))
    || (s.state !== 'INACTIVE' && !identifier(s.offerId))) throw new Error('持久 v2 会话损坏')
  return s as unknown as Session
}
export function saveSession(db: Db, s: Session): void {
  db.run('INSERT INTO meta(k,v) VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v', V2_STATE_KEY, JSON.stringify(s))
}
export const forceLegacy = (db: Db): boolean => db.get<{ v: string }>('SELECT v FROM meta WHERE k=?', FORCE_LEGACY_KEY)?.v === 'true'
export function setForceLegacy(db: Db, on: boolean): void {
  db.run('INSERT INTO meta(k,v) VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v', FORCE_LEGACY_KEY, JSON.stringify(on))
}
export function parseV2Uplink(raw: unknown, session: Session) {
  if (!object(raw)) throw new EnvelopeError('BAD_ENVELOPE','上行不是对象')
  if (raw.schema_version !== '2.0') throw new EnvelopeError('BAD_SCHEMA_VERSION','不是 v2 信封')
  if (raw.protocol_version !== '2.0') throw new EnvelopeError('BAD_PROTOCOL_VERSION','v2 需要 protocol_version=2.0')
  if (!identifier(raw.sync_session_id) || raw.sync_session_id !== session.offerId
    || !['ACTIVE_WAIT_UPLINK','ACTIVE'].includes(session.state) || session.revoked.includes(raw.sync_session_id)
    || !same(raw.features, session.features) || !basicV2(raw.capabilities)
    || !same(session.offered.filter(f => enabledFeatures(raw.capabilities).includes(f)), session.features)) throw new EnvelopeError('BAD_SYNC_SESSION','v2 会话或能力不匹配')
  if (!identifier(raw.snapshot_id)) throw new EnvelopeError('BAD_SNAPSHOT_ID','快照标识非法')
  for (const key of ['items','recent_closed','tombstones']) if (!Array.isArray(raw[key])) throw new EnvelopeError('BAD_ENVELOPE',`${key} 必须是数组`)
  if ('acked_delivery_id' in raw && !identifier(raw.acked_delivery_id)) throw new EnvelopeError('BAD_DELIVERY_ID','ACK 标识非法')
  // 仅复用 1.1 的能力读取与信封基本校验；业务数组保留原索引，包括非对象畸形项。
  const legacy = parseUplink({ ...raw, schema_version: '1.0' })
  return { ...legacy, raw, snapshotId: raw.snapshot_id, sessionId: raw.sync_session_id,
    features: session.features, sections: { items: raw.items as unknown[], recent_closed: raw.recent_closed as unknown[], tombstones: raw.tombstones as unknown[] } }
}
export interface Assertion { field: Field; value: string | null; ms: number; by: Writer }
export function readAssertions(raw: Record<string, unknown>, features: readonly Feature[]): Assertion[] {
  const assertions: Assertion[] = []
  for (const field of ['domain','my_day_date'] as const) {
    const prefix = field === 'domain' ? 'domain' : 'my_day'
    const has = Object.hasOwn(raw, field), msKey = prefix + '_updated_at_ms', byKey = prefix + '_updated_by'
    const version = Object.hasOwn(raw, msKey) || Object.hasOwn(raw, byKey)
    if (!has && version) throw new EnvelopeError('VERSION_WITHOUT_VALUE', field)
    if (!has) continue
    if (!features.includes(field === 'domain' ? 'domain_v1' : 'my_day_date_v1')) throw new EnvelopeError('UNNEGOTIATED_FEATURE', field)
    if (!Object.hasOwn(raw, msKey) || !Object.hasOwn(raw, byKey)) throw new EnvelopeError('MISSING_FIELD_VERSION', field)
    const ms = raw[msKey], by = raw[byKey], value = raw[field]
    if (typeof ms !== 'number' || !Number.isSafeInteger(ms) || ms < 0 || (by !== 'pc' && by !== 'sj')) throw new EnvelopeError('INVALID_FIELD_VERSION',field)
    if (ms === 0 && (value === null || (field === 'domain' && value === 'work'))) throw new EnvelopeError('INVALID_ZERO_VERSION', field)
    if (field === 'domain' ? value !== null && value !== 'work' && value !== 'daily'
      : value !== null && (typeof value !== 'string' || !isDateKey(value))) throw new EnvelopeError(field === 'domain' ? 'INVALID_DOMAIN' : 'INVALID_MY_DAY_DATE',field)
    assertions.push({ field, value: field === 'domain' && value === null ? 'work' : value as string | null, ms, by })
  }
  return assertions
}
export function compareAssertion(a: Assertion, b: Assertion | null): Outcome {
  if (!b) return 'APPLIED'
  if (a.ms === b.ms && a.by === b.by) return a.value === b.value ? 'IDEMPOTENT' : 'REJECTED'
  if (a.ms === 0 && b.ms === 0 && a.field === 'my_day_date') return a.by === 'sj' ? 'APPLIED' : 'STALE'
  return a.ms > b.ms || (a.ms === b.ms && a.by === 'pc') ? 'APPLIED' : 'STALE'
}
