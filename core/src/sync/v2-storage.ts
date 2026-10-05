import type { Db } from '../db.ts'
import { RpcError } from '../errors.ts'
import type { DownlinkEnvelope } from './export.ts'
import { clearPendingDownlink, readPendingDownlink, writePendingDownlink, type PendingDownlink } from './pending.ts'
import { canonical, FORCE_LEGACY_KEY, forceLegacy, inactive, object, ownCapabilities, readSession, REASONS, same, saveSession,
  type Feature, type Session } from './v2-protocol.ts'
import { rejection } from './v2-ingest.ts'

export function revokeSession(db: Db, reason: string): Session {
  const previous = readSession(db)
  const next = { ...inactive(), revoked: [...new Set([...previous.revoked, ...(previous.offerId ? [previous.offerId] : [])])] }
  db.tx(() => {
    const p = readPendingDownlink(db)
    if (p?.version === 2) {
      db.run('INSERT INTO sync_v2_paused(delivery_id,pending,reason) VALUES (?,?,?) ON CONFLICT(delivery_id) DO NOTHING', p.deliveryId, JSON.stringify(p), reason)
      for (const id of p.rowIds) db.run('INSERT INTO sync_v2_hold(row_id) VALUES (?) ON CONFLICT DO NOTHING', id)
      clearPendingDownlink(db)
    }
    saveSession(db, next)
  })
  return next
}
export function configureForceLegacy(db: Db, force: boolean): void {
  db.tx(() => {
    db.run('INSERT INTO meta(k,v) VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v', FORCE_LEGACY_KEY, JSON.stringify(force))
    if (force) revokeSession(db, 'FORCED_LEGACY_1_1')
  })
}

const DELETED_ITEM_TITLE = '（已删除的事项）'

/** 事项还在就用标题；标题是空的或根本没有这条，退回 id；删过则标明已删除。 */
function entryTitle(db: Db, itemId: string, cache: Map<string, string>): string {
  const cached = cache.get(itemId)
  if (cached !== undefined) return cached
  const item = db.get<{ text: string }>('SELECT text FROM items WHERE id=?', itemId)
  let title = itemId
  if (item) {
    const text = item.text.trim()
    if (text) title = text
  } else if (db.get('SELECT item_id FROM mobile_tombstones WHERE item_id=?', itemId)) {
    title = DELETED_ITEM_TITLE
  }
  cache.set(itemId, title)
  return title
}

/** 对外仅返回待处理证据；后续成功不抹掉拒绝/冲突。handled 只留在本机。 */
export function visibleV2(db: Db) {
  const paused = db.all<{ delivery_id:string; pending:string; reason:string }>('SELECT delivery_id,pending,reason FROM sync_v2_paused WHERE resumed_delivery_id IS NULL')
    .map(row => ({ deliveryId:row.delivery_id,reason:row.reason,events:(JSON.parse(row.pending) as PendingDownlink).envelope.events.length }))
  const titles = new Map<string, string>()
  return {
    forceLegacy11: forceLegacy(db),
    protocolState: readSession(db).state,
    pausedCount: paused.length,
    paused,
    rejections: db.all<{ identity: string; item_id: string; field: string | null; reason: string; evidence: string }>(
      'SELECT identity,item_id,field,reason,evidence FROM sync_v2_rejections WHERE handled=0',
    ).map(row => ({ ...row, title: entryTitle(db, row.item_id, titles) })),
    conflicts: db.all<{ identity: string; item_id: string; field: string; evidence: string }>(
      'SELECT identity,item_id,field,evidence FROM sync_v2_conflicts WHERE handled=0',
    ).map(row => ({ ...row, title: entryTitle(db, row.item_id, titles) })),
  }
}

/** 把没采用 / 冲突标成已处理。不删行，证据留着审计；这个标记不进同步。 */
export type SyncAcknowledge =
  | { all: true }
  | { kind: 'rejection' | 'conflict'; identity: string }

export function acknowledgeV2(db: Db, input: SyncAcknowledge): { acknowledged: number } {
  if ('all' in input) {
    return db.tx(() => {
      const rejections = db.run('UPDATE sync_v2_rejections SET handled=1 WHERE handled=0')
      const conflicts = db.run('UPDATE sync_v2_conflicts SET handled=1 WHERE handled=0')
      return { acknowledged: Number(rejections.changes) + Number(conflicts.changes) }
    })
  }
  const sql = input.kind === 'rejection'
    ? 'UPDATE sync_v2_rejections SET handled=1 WHERE identity=?'
    : 'UPDATE sync_v2_conflicts SET handled=1 WHERE identity=?'
  const result = db.run(sql, input.identity)
  if (Number(result.changes) === 0) {
    throw new RpcError('NOT_FOUND', input.kind === 'rejection' ? '没有这条没采用的记录' : '没有这条冲突记录')
  }
  return { acknowledged: 1 }
}
export function settleReceipt(db: Db, raw: Record<string, unknown>, pending: PendingDownlink | null): { settled: boolean; rejected: boolean; reason?: string } {
  const ack = raw.acked_delivery_id
  if (ack === undefined) return { settled: false, rejected: false }
  const saved = db.get<{ receipt: string | null; session_id: string }>('SELECT receipt,session_id FROM sync_v2_deliveries WHERE delivery_id=? AND settled=1', ack as string)
  if (saved && ack !== pending?.deliveryId) {
    return same(raw.delivery_receipt, JSON.parse(saved.receipt!)) && raw.sync_session_id === saved.session_id
      ? { settled: false, rejected: false } : { settled: false, rejected: false, reason: 'INCOMPLETE_DELIVERY_RECEIPT' }
  }
  if (pending?.version === 1) return { settled: false, rejected: false, reason: 'ACK_GENERATION_MISMATCH' }
  const receipt = raw.delivery_receipt
  if (!pending || !object(receipt) || receipt.delivery_id !== ack || ack !== pending.deliveryId
    || receipt.sync_session_id !== pending.envelope.sync_session_id || receipt.sync_session_id !== raw.sync_session_id
    || !Array.isArray(receipt.results) || receipt.results.length !== pending.envelope.events.length) return { settled: false, rejected: false, reason: 'INCOMPLETE_DELIVERY_RECEIPT' }
  for (const [index, event] of pending.envelope.events.entries()) {
    const result = receipt.results[index]
    if (!object(result) || result.event_index !== index || result.event_id !== event.event_id || result.item_id !== event.item_id || result.event !== event.event
      || !['APPLIED','IDEMPOTENT','STALE','REJECTED'].includes(String(result.outcome))
      || (result.outcome === 'REJECTED' && !REASONS.includes(result.reason as typeof REASONS[number]))
      || (result.reason !== undefined && !REASONS.includes(result.reason as typeof REASONS[number]))
      || !validDetails(result)) return { settled: false, rejected: false, reason: 'INCOMPLETE_DELIVERY_RECEIPT' }
    if (Object.hasOwn(result,'field_results')) {
      if (!Array.isArray(result.field_results) || !result.field_results.every(f => object(f) && typeof f.field === 'string'
        && ['APPLIED','IDEMPOTENT','STALE','REJECTED'].includes(String(f.outcome))
        && (f.outcome !== 'REJECTED' || REASONS.includes(f.reason as typeof REASONS[number]))
        && (f.reason === undefined || REASONS.includes(f.reason as typeof REASONS[number])) && validDetails(f))
        || (result.outcome !== 'REJECTED' && result.field_results.some(f => object(f) && f.outcome === 'REJECTED')))
        return { settled:false,rejected:false,reason:'INCOMPLETE_DELIVERY_RECEIPT' }
    }
  }
  let rejected = false
  const results = receipt.results as Record<string, unknown>[]
  db.tx(() => {
    for (const [index, event] of pending.envelope.events.entries()) {
      const result = results[index]!
      if (result.outcome === 'REJECTED') {
        rejected = true
        rejection(db, 'event:' + event.event_id, event.item_id, event.event, String(result.reason), { event, result })
      }
      if (result.conflict_resolved === true || (Array.isArray(result.field_results) && result.field_results.some(f => object(f) && f.conflict_resolved === true))) {
        rejected = true
        db.run('INSERT INTO sync_v2_conflicts(identity,item_id,field,evidence) VALUES (?,?,?,?) ON CONFLICT DO NOTHING',
          'event:' + event.event_id, event.item_id, event.event, JSON.stringify({ event, result }))
      }
    }
    for (const id of pending.rowIds) {
      if (!db.get('SELECT id FROM sync_outbox WHERE id=? AND delivered=0', id)) throw new Error(`pending rowId ${id} 不存在或已送达`)
      db.run('UPDATE sync_outbox SET delivered=1 WHERE id=?', id)
      db.run('DELETE FROM sync_v2_hold WHERE row_id=?', id)
    }
    db.run('UPDATE sync_v2_deliveries SET receipt=?,settled=1 WHERE delivery_id=?', JSON.stringify(receipt), pending.deliveryId)
    clearPendingDownlink(db)
  })
  return { settled: true, rejected }
}

function validDetails(result: Record<string,unknown>): boolean {
  if (result.conflict_resolved !== undefined && typeof result.conflict_resolved !== 'boolean') return false
  if (result.winner === undefined) return true
  const winner=result.winner
  return object(winner) && typeof winner.field === 'string' && Object.hasOwn(winner,'value')
    && typeof winner.updated_at_ms === 'number' && Number.isSafeInteger(winner.updated_at_ms) && winner.updated_at_ms >= 0
    && (winner.updated_by === 'pc' || winner.updated_by === 'sj')
}

export function storeV2Pending(db: Db, pending: PendingDownlink): void {
  db.tx(() => {
    for (const event of pending.envelope.events) {
      const content = canonical(event)
      const prior = db.get<{ content: string }>('SELECT content FROM sync_v2_events WHERE event_id=?', event.event_id!)
      if (prior && prior.content !== content) throw new Error('EVENT_ID_COLLISION')
      db.run('INSERT INTO sync_v2_events(event_id,content) VALUES (?,?) ON CONFLICT DO NOTHING', event.event_id!, content)
    }
    const content = canonical(pending.envelope.events)
    const prior = db.get<{ content: string }>('SELECT content FROM sync_v2_deliveries WHERE delivery_id=?', pending.deliveryId)
    if (prior && prior.content !== content) throw new Error('DELIVERY_ID_COLLISION')
    if (prior) throw new Error('DELIVERY_ID_REUSED')
    db.run('INSERT INTO sync_v2_deliveries(delivery_id,session_id,content) VALUES (?,?,?)', pending.deliveryId, pending.envelope.sync_session_id!, content)
    writePendingDownlink(db, pending)
  })
}

export function resumePaused(db: Db, session: Session, deliveryId: string, nowMs: number): PendingDownlink | null {
  const rows = db.all<{ delivery_id: string; pending: string }>('SELECT delivery_id,pending FROM sync_v2_paused WHERE resumed_delivery_id IS NULL ORDER BY rowid')
  for (const row of rows) {
    const original = JSON.parse(row.pending) as PendingDownlink
    const required = original.envelope.events.flatMap(e => e.event === 'domain' ? ['domain_v1'] : e.event === 'my_day' ? ['my_day_date_v1']
      : [Object.hasOwn(e.payload,'domain') ? 'domain_v1' : '', Object.hasOwn(e.payload,'my_day_date') ? 'my_day_date_v1' : '']).filter(Boolean)
    if (!required.every(f => session.features.includes(f as Feature))) continue
    const envelope: DownlinkEnvelope = { ...original.envelope, generated_at: new Date(nowMs).toISOString(), delivery_id: deliveryId,
      sync_session_id: session.offerId!, features: session.features, capabilities: ownCapabilities() }
    delete envelope.uplink_receipt
    const pending: PendingDownlink = { ...original, deliveryId, envelope: envelope as PendingDownlink['envelope'],
      createdAtMs: nowMs, successfulPuts: 0, lastPutAtMs: 0 }
    db.tx(() => {
      storeV2Pending(db, pending)
      db.run('UPDATE sync_v2_paused SET resumed_delivery_id=? WHERE delivery_id=?', deliveryId, row.delivery_id)
    })
    return pending
  }
  return null
}

/** 1.1 投影是独立副本，旧 ACK 只结算副本行，原 v2 行继续保留。 */
export function projectPaused(db: Db, deliveryId: string, nowMs: number): PendingDownlink | null {
  for (const row of db.all<{ delivery_id: string; pending: string }>('SELECT delivery_id,pending FROM sync_v2_paused WHERE resumed_delivery_id IS NULL ORDER BY rowid')) {
    if (db.get('SELECT delivery_id FROM sync_v2_projection WHERE source_delivery_id=?', row.delivery_id)) continue
    const source = JSON.parse(row.pending) as PendingDownlink
    const events = source.envelope.events.filter(e => !['domain','my_day'].includes(e.event))
    if (!events.length) continue
    return db.tx(() => {
      const rowIds: number[] = []
      const projected = events.map(e => {
        const payload = { ...e.payload }
        for (const key of ['domain','domain_updated_at_ms','domain_updated_by','my_day_date','my_day_updated_at_ms','my_day_updated_by']) delete payload[key]
        const r = db.run('INSERT INTO sync_outbox(at_ms,event,item_id,payload,delivered) VALUES (?,?,?,?,0)', nowMs, e.event, e.item_id, JSON.stringify(payload))
        rowIds.push(Number(r.lastInsertRowid))
        return { event: e.event, item_id: e.item_id, payload }
      })
      const pending: PendingDownlink = { version: 1, deliveryId, rowIds, createdAtMs: nowMs, successfulPuts: 0, lastPutAtMs: 0,
        envelope: { schema_version: '1.0', protocol_version: '1.1', capabilities: ownCapabilities(true),
          generated_at: new Date(nowMs).toISOString(), delivery_id: deliveryId, events: projected } }
      db.run('INSERT INTO sync_v2_projection(delivery_id,source_delivery_id,mapping) VALUES (?,?,?)', deliveryId, row.delivery_id,
        JSON.stringify(events.map((e,i) => ({ projected_event_index: i, source_event_id: e.event_id }))))
      writePendingDownlink(db, pending)
      return pending
    })
  }
  return null
}
