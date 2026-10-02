import type { Db } from '../db.ts'
import type { ItemRow } from '../service/mapper.ts'
import { ingestUplink, type IngestDeps, type IngestStats } from './ingest.ts'
import { EnvelopeError, readMs, readType } from './protocol.ts'
import { isDateKey, normalizeReminderInstant } from '../domain/date.ts'
import { canonical, compareAssertion, object, parseV2Uplink, readAssertions, readSession,
  type Assertion, type Outcome, type Session } from './v2-protocol.ts'

export interface FieldResult { field: string; outcome: Outcome; reason?: string; conflict_resolved?: boolean; winner?: Record<string, unknown> }
export interface EntryResult { section: string; entry_index: number; item_id: string; outcome: Outcome | 'MALFORMED' | 'RETRYABLE_ERROR'; reason?: string; field_results?: FieldResult[] }
export interface V2Ingest extends IngestStats { receipt: Record<string, unknown>; partial: boolean; retryable: boolean; retryErrors: { id:string; reason:string }[] }

export function checkSnapshot(db: Db, raw: Record<string, unknown>): void {
  const content = canonical({ items: raw.items, recent_closed: raw.recent_closed, tombstones: raw.tombstones })
  const saved = db.get<{ content: string }>('SELECT content FROM sync_v2_snapshots WHERE snapshot_id=?', raw.snapshot_id as string)
  if (saved && saved.content !== content) throw new EnvelopeError('SNAPSHOT_ID_COLLISION','相同快照标识换了业务内容')
}

export function ingestV2(deps: IngestDeps, raw: unknown, session: Session = readSession(deps.db)): V2Ingest {
  const env = parseV2Uplink(raw, session)
  checkSnapshot(deps.db, env.raw)
  const stats: V2Ingest = { inserted: 0, updated: 0, skipped: 0, skipReasons: {}, malformed: [], tombstoned: 0,
    counterparts: 0, photoRejects: 0, receipt: {}, partial: false, retryable: false, retryErrors:[] }
  const results: EntryResult[] = []
  const closedIds = new Set(env.sections.recent_closed.filter(object).map(x => x.id ?? x.item_id))
  const content = canonical(env.sections)
  deps.db.tx(() => deps.db.run('INSERT INTO sync_v2_snapshots(snapshot_id,content,receipt) VALUES (?,?,?) ON CONFLICT(snapshot_id) DO NOTHING',
    env.snapshotId, content, '{}'))
  for (const [section, entries] of Object.entries(env.sections)) {
    for (let index = 0; index < entries.length; index++) {
      const entry = entries[index]
      const id = object(entry) && typeof (entry.id ?? entry.item_id) === 'string' ? String(entry.id ?? entry.item_id) : '(无 id)'
      const base = { section, entry_index: index, item_id: id }
      const prior = deps.db.get<{ result: string }>('SELECT result FROM sync_v2_entries WHERE snapshot_id=? AND section=? AND entry_index=?', env.snapshotId, section, index)
      if (prior) { results.push(JSON.parse(prior.result) as EntryResult); stats.skipped++; continue }
      try {
        const result = deps.db.tx((): EntryResult => {
          if (!object(entry) || id === '(无 id)') throw new EnvelopeError('BAD_ITEM','条目不是对象或缺 ID')
          const assertions = readAssertions(entry, session.features)
          const row = deps.db.get<ItemRow & { archived: number }>('SELECT * FROM items WHERE id=?', id)
          if (row && entry.canonical_type !== undefined && entry.canonical_type !== row.canonical_type) {
            const r: EntryResult = { ...base, outcome: 'REJECTED', reason: 'TYPE_CONFLICT' }
            rejection(deps.db, canonical({ id,reason:r.reason,local_type:row.canonical_type,incoming:entry }), id, null, r.reason!, entry)
            saveEntry(deps.db, env.snapshotId, r)
            return r
          }
          const tomb = deps.db.get('SELECT item_id FROM mobile_tombstones WHERE item_id=?', id)
          const forbidden = tomb ? 'TARGET_DELETED' : row?.archived ? 'TARGET_ARCHIVED' : null
          if (forbidden && section !== 'tombstones') {
            const r: EntryResult = { ...base, outcome: 'REJECTED', reason: forbidden }
            rejection(deps.db, canonical({ id,reason:forbidden,incoming:entry }), id, null, forbidden, entry)
            saveEntry(deps.db, env.snapshotId, r)
            return r
          }
          // 旧字段仍交给既有 1.1 摄取器，结构坏项整个 SAVEPOINT 回滚。
          const legacyEntry = { ...entry }
          const times = section === 'items' ? timeResults(entry, row) : []
          for (const field of times) {
            if (field.outcome !== 'APPLIED') delete legacyEntry[field.field]
            if (field.outcome === 'REJECTED') rejection(deps.db, canonical({ id,field:field.field,reason:field.reason,incoming:entry[field.field],
              version:entry[field.field === 'due_at' ? 'due_updated_at_ms' : 'remind_updated_at_ms'],local:row?.[field.field as 'due_at'|'remind_at'],
              local_version:row?.[field.field === 'due_at' ? 'due_updated_at_ms' : 'remind_updated_at_ms'] }),
              id, field.field, field.reason!, { local: row, incoming: entry })
          }
          if (section === 'items' && closedIds.has(id)) legacyEntry.status_updated_at_ms = 0
          const old = ingestUplink(deps, { schema_version: '1.0', capabilities: env.raw.capabilities,
            items: section === 'items' ? [legacyEntry] : [], recent_closed: section === 'recent_closed' ? [legacyEntry] : [],
            tombstones: section === 'tombstones' ? [legacyEntry] : [] })
          if (old.malformed.length) throw new EnvelopeError('BAD_ITEM', old.malformed.map(x => x.reason).join('、'))
          const fields = [...times, ...assertions.map(a => applyAssertion(deps, id, a))]
          const rejected = fields.find(f => f.outcome === 'REJECTED')
          const r: EntryResult = { ...base, outcome: rejected ? 'REJECTED' : old.inserted || old.updated || old.tombstoned || fields.some(f => f.outcome === 'APPLIED') ? 'APPLIED'
            : fields.some(f => f.outcome === 'STALE') ? 'STALE' : 'IDEMPOTENT',
            ...(fields.length ? { field_results: fields } : {}), ...(rejected ? { reason: rejected.reason } : {}) }
          saveEntry(deps.db, env.snapshotId, r)
          for (const k of ['inserted','updated','skipped','tombstoned','counterparts','photoRejects'] as const) stats[k] += old[k]
          if (!old.updated && !old.inserted && fields.some(f => f.outcome === 'APPLIED')) stats.updated++
          return r
        })
        results.push(result)
      } catch (e) {
        if (e instanceof EnvelopeError) {
          stats.malformed.push({ id, reason: e.code }); results.push({ ...base, outcome: 'MALFORMED', reason: e.code })
        } else {
          stats.retryErrors.push({ id,reason:e instanceof Error ? e.message : String(e) })
          stats.retryable = true; results.push({ ...base, outcome: 'RETRYABLE_ERROR', reason: 'RETRYABLE_ERROR' })
        }
      }
    }
  }
  stats.partial = results.some(r => ['REJECTED','MALFORMED','RETRYABLE_ERROR'].includes(r.outcome) || r.field_results?.some(f => f.conflict_resolved))
  stats.receipt = { snapshot_id: env.snapshotId, sync_session_id: env.sessionId, results }
  deps.db.tx(() => deps.db.run('UPDATE sync_v2_snapshots SET receipt=? WHERE snapshot_id=?', JSON.stringify(stats.receipt), env.snapshotId))
  return stats
}

/** v2 细分旧时间字段结果；1.1 摄取器的既有判据保持原样。 */
function timeResults(entry: Record<string, unknown>, row: ItemRow | undefined): FieldResult[] {
  return (['due_at','remind_at'] as const).filter(field => Object.hasOwn(entry,field)).map(field => {
    const raw = entry[field]
    if (raw !== null && typeof raw !== 'string') throw new EnvelopeError('BAD_ITEM', `${field} 不是字符串或 null`)
    const msField = field === 'due_at' ? 'due_updated_at_ms' : 'remind_updated_at_ms'
    let value: string | null = raw === null || raw === '' ? null : raw as string
    if (value !== null) {
      if (field === 'due_at') {
        value = value.slice(0,10)
        if (!isDateKey(value)) throw new EnvelopeError('BAD_ITEM','due_at 不是合法日期')
      } else {
        try { value = normalizeReminderInstant(value) } catch { throw new EnvelopeError('BAD_ITEM','remind_at 不是合法时刻') }
      }
    }
    const version = readMs(entry,msField), localVersion = row?.[msField] ?? 0
    let reason: string | undefined
    if (row && version < localVersion) return { field, outcome:'STALE' }
    if (row && version === localVersion) {
      if (value === row[field]) return { field, outcome:'IDEMPOTENT' }
      reason = 'VERSION_COLLISION'
    } else if (row?.canonical_status === 'DONE') reason = 'TARGET_CLOSED'
    else if ((row?.canonical_type ?? readType(entry)) === 'WORK_NOTE' && value !== null) reason = 'TYPE_NOT_SCHEDULABLE'
    return reason ? { field, outcome:'REJECTED', reason } : { field, outcome:'APPLIED' }
  })
}

function saveEntry(db: Db, snapshotId: string, result: EntryResult): void {
  db.run('INSERT INTO sync_v2_entries(snapshot_id,section,entry_index,result) VALUES (?,?,?,?)',
    snapshotId, result.section, result.entry_index, JSON.stringify(result))
}

export function rejection(db: Db, identity: string, itemId: string, field: string | null, reason: string, evidence: unknown): void {
  db.run('INSERT INTO sync_v2_rejections(identity,item_id,field,reason,evidence) VALUES (?,?,?,?,?) ON CONFLICT(identity) DO NOTHING', identity, itemId, field, reason, JSON.stringify(evidence))
}

function applyAssertion(deps: IngestDeps, id: string, incoming: Assertion): FieldResult {
  const row = deps.db.get<ItemRow>('SELECT * FROM items WHERE id=?', id)
  if (!row) {
    rejection(deps.db, canonical({id,incoming,reason:'TARGET_MISSING'}), id, incoming.field, 'TARGET_MISSING', incoming)
    return { field: incoming.field, outcome: 'REJECTED', reason: 'TARGET_MISSING' }
  }
  if (incoming.field === 'domain' && incoming.value === 'daily' && row.canonical_type === 'SITE_ISSUE') {
    rejection(deps.db, canonical({id,incoming,reason:'ISSUE_MUST_BE_WORK'}), id, incoming.field, 'ISSUE_MUST_BE_WORK', incoming)
    return { field: incoming.field, outcome: 'REJECTED', reason: 'ISSUE_MUST_BE_WORK' }
  }
  const domain = incoming.field === 'domain', prefix = domain ? 'domain' : 'my_day'
  const local: Assertion | null = (domain ? row.domain_asserted : row.my_day_asserted) ? { field: incoming.field,
    value: domain ? row.domain : row.my_day_date, ms: domain ? row.domain_updated_at_ms : row.my_day_updated_at_ms,
    by: domain ? row.domain_updated_by : row.my_day_updated_by } : null
  const outcome = compareAssertion(incoming, local)
  const different = local !== null && incoming.value !== local.value
  const conflict = different && (outcome === 'STALE' || outcome === 'REJECTED' || local.ms === incoming.ms
    || !!deps.db.get('SELECT id FROM sync_outbox WHERE delivered=0 AND item_id=? AND event=?', id, domain ? 'domain' : 'my_day'))
  const winner = outcome === 'APPLIED' ? incoming : local
  if (conflict) {
    const evidence = { local, incoming, adopted: winner, reason: incoming.ms === 0 && local.ms === 0 && !domain
      ? 'MIGRATION_MOBILE_PLAN_PREFERRED' : outcome === 'REJECTED' ? 'VERSION_COLLISION' : 'LWW' }
    deps.db.run('INSERT INTO sync_v2_conflicts(identity,item_id,field,evidence) VALUES (?,?,?,?) ON CONFLICT(identity) DO NOTHING',
      canonical({ id, local, incoming }), id, incoming.field, JSON.stringify(evidence))
  }
  if (outcome === 'REJECTED') rejection(deps.db, canonical({ id, local, incoming }), id, incoming.field, 'VERSION_COLLISION', { local, incoming })
  if (outcome === 'APPLIED') deps.db.run(`UPDATE items SET ${incoming.field}=?, ${prefix}_updated_at_ms=?, ${prefix}_updated_by=?, ${prefix}_asserted=1${domain ? '' : ',my_day_outbound_paused=0'} WHERE id=?`,
    incoming.value, incoming.ms, incoming.by, id)
  if (outcome === 'STALE' && conflict && winner) {
    const event = domain ? 'domain' : 'my_day'
    const payload = JSON.stringify({ [incoming.field]: winner.value, [prefix + '_updated_at_ms']: winner.ms, [prefix + '_updated_by']: winner.by })
    if (!deps.db.get('SELECT id FROM sync_outbox WHERE delivered=0 AND item_id=? AND event=? AND payload=?', id, event, payload))
      deps.db.run('INSERT INTO sync_outbox(at_ms,event,item_id,payload,delivered) VALUES (?,?,?,?,0)', deps.nowMs(), event, id, payload)
  }
  return { field: incoming.field, outcome, ...(outcome === 'REJECTED' ? { reason: 'VERSION_COLLISION' } : {}),
    ...(conflict && outcome !== 'REJECTED' ? { conflict_resolved: true, winner: { field: incoming.field, value: winner?.value,
      updated_at_ms: winner?.ms, updated_by: winner?.by } } : {}) }
}
