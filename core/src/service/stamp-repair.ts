import type { Db } from '../db.ts'
import type { BackupResult } from '../backup.ts'

export const STAMP_REPAIR_KEY = 'p144_stamp_repair_r2'
const REPAIR_SOURCE = 'maintenance'
const REPAIR_OP = 'repair_shared_stamp_r2'
const isRepair = (edit: Edit): boolean => edit.source === REPAIR_SOURCE
  && (edit.op === REPAIR_OP || edit.op === 'repair_shared_stamp_r1')
const NON_CONTENT = new Set([
  'severity', 'note', 'tags', 'priority', 'repeat', 'steps',
  'dueAt', 'dueUpdatedAtMs', 'remindAt', 'remindUpdatedAtMs',
  'status', 'statusUpdatedAtMs', 'result', 'closedAtMs', 'closedBy',
  'domain', 'domainUpdatedAtMs', 'domainUpdatedBy', 'domainAsserted',
  'myDayDate', 'myDayUpdatedAtMs', 'myDayUpdatedBy', 'myDayAsserted', 'myDayOutboundPaused',
])
interface Edit {
  id: number; at_ms: number; source: string; item_id: string; field: string | null
  op: string; old_value: string | null; new_value: string | null; batch_id: string | null; result: string | null
}
export interface StampRecord {
  itemId: string; text: string; from: number; to: number; batchIds: string[]
  reason?: string; backupRelativePath?: string; repairedAtMs?: number
}
export interface StampDiagnostics {
  available: boolean
  completed: boolean
  repaired: StampRecord[]
  suspicious: StampRecord[]
}
const hasTable = (db: Db, name: string): boolean => !!db.get("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", name)
const ms = (raw: string | null): number | null => {
  if (raw === null || !/^\d+$/.test(raw)) return null
  const value = Number(raw)
  return Number.isSafeInteger(value) && value > 0 ? value : null
}
const localBatch = (batch: Edit[]): boolean => batch.length > 1
  && batch.filter(e => e.field === 'updatedAtMs').length === 1
  && batch.every(e => (e.source === 'ui' || e.source === 'ai') && e.op === 'set'
    && e.batch_id !== null && e.at_ms === batch[0]!.at_ms
    && (e.field === 'updatedAtMs' || (e.field !== null && NON_CONTENT.has(e.field))))

/** 只读：审计按自增 id 排序，墙钟回拨不能改变批次先后。 */
export function diagnoseSharedStamps(db: Db): StampDiagnostics {
  const available = hasTable(db, 'edit_log') && hasTable(db, 'items') && hasTable(db, 'meta')
  const result: StampDiagnostics = { available, completed: available && !!db.get('SELECT 1 FROM meta WHERE k=?', STAMP_REPAIR_KEY), repaired: [], suspicious: [] }
  if (!available) return result
  const items = db.all<{ id: string; text: string; updated_at_ms: number; created_at_ms: number; closed_by: string | null }>(
    "SELECT id,text,updated_at_ms,created_at_ms,closed_by FROM items WHERE id IN (SELECT item_id FROM edit_log WHERE field='updatedAtMs')",
  )
  for (const item of items) {
    const edits = db.all<Edit>('SELECT * FROM edit_log WHERE item_id=? ORDER BY id', item.id)
    for (const edit of edits.filter(isRepair)) {
      try {
        const trace = JSON.parse(edit.result!) as { batchIds: string[]; backupRelativePath: string }
        if (!trace || !Array.isArray(trace.batchIds) || !trace.batchIds.every(b => typeof b === 'string')
          || typeof trace.backupRelativePath !== 'string' || ms(edit.old_value) === null || ms(edit.new_value) === null) throw new Error('修复审计结构不完整')
        result.repaired.push({ itemId: item.id, text: item.text, from: Number(edit.old_value), to: Number(edit.new_value),
          batchIds: trace.batchIds, backupRelativePath: trace.backupRelativePath, repairedAtMs: edit.at_ms })
      } catch {
        result.suspicious.push({ itemId: item.id, text: item.text, from: item.updated_at_ms, to: item.updated_at_ms,
          batchIds: [], reason: '历史修复审计损坏，无法核对备份与原值' })
      }
    }
    const latestStamp = edits.findLast(e => e.field === 'updatedAtMs')
    if (!latestStamp || isRepair(latestStamp)) continue
    const latestBatch = edits.filter(e => e.batch_id === latestStamp.batch_id)
    const looksLocal = latestBatch.every(e => e.field === 'updatedAtMs' || (e.field !== null && NON_CONTENT.has(e.field)))
    if (!localBatch(latestBatch) && !looksLocal) continue
    const record: StampRecord = { itemId: item.id, text: item.text, from: item.updated_at_ms,
      to: item.updated_at_ms, batchIds: [] }
    const reject = (reason: string): void => { record.reason = reason }
    if (!localBatch(latestBatch)) reject('批次缺失或本机字段审计不完整')
    if (ms(latestStamp.new_value) !== item.updated_at_ms) reject('当前共享戳与审计新值不匹配')
    let cursor: Edit | undefined = latestStamp
    let earliestId = latestStamp.id
    while (cursor && !record.reason) {
      const batch = edits.filter(e => e.batch_id === cursor!.batch_id)
      if (!localBatch(batch)) { reject('连续链夹有共享字段编辑或非本机批次'); break }
      const old = ms(cursor.old_value), next = ms(cursor.new_value)
      if (old === null || next === null || old >= next || next !== record.to) { reject('审计版本链不完整'); break }
      record.batchIds.unshift(cursor.batch_id!)
      record.to = old
      const firstId = Math.min(...batch.map(e => e.id))
      earliestId = firstId
      const previous = edits.findLast(e => e.id < firstId && e.field === 'updatedAtMs')
      if (!previous) break
      // 修复/创建基线不属于历史编辑链；共享编辑不作为可以盲目越过的边界。
      if (isRepair(previous)) break
      // 链首前的摄取可能没有审计；当前批 old_value 是摄取后真实生效的基线。
      if (ms(previous.new_value) !== old) break
      cursor = previous
    }
    if (!record.reason && record.to < item.created_at_ms) reject('恢复值早于创建版本')
    // 某批之后的独立戳或本地编辑可以保留；任何同步/共享编辑都保守排除。
    if (!record.reason && edits.some(e => e.id >= earliestId && !isRepair(e)
      && ((e.source !== 'ui' && e.source !== 'ai') || (e.field !== 'updatedAtMs' && (e.field === null || !NON_CONTENT.has(e.field)))))) {
      reject('历史链之后夹有摄取或共享编辑')
    }
    // 拒收快照也刷新 observed_at_ms，不能据此排除。正文摄取改共享戳，
    // 会被当前值匹配/连续版本链拦住；不改共享戳的摄取不受降戳影响。
    // 旧 recent_closed 单独出现时未登记 counterpart；当前手机闭环不能证明没有夹摄取。
    if (!record.reason && item.closed_by === 'sj') reject('手机闭环来源无法证明连续本机链')
    // 有待投递的完整状态时，不猜旧污染版本是否已被序列化或发送。
    if (!record.reason && hasTable(db, 'sync_outbox') && db.get(
      "SELECT 1 FROM sync_outbox WHERE item_id=? AND event='create' AND delivered=0", item.id,
    )) reject('存在待投递的完整状态')
    if (!record.reason) {
      const pending = db.get<{ v: string }>("SELECT v FROM meta WHERE k='sync_pending_downlink_v1'")
      const raws = pending ? [pending.v] : []
      if (hasTable(db, 'sync_v2_paused')) raws.push(...db.all<{ pending: string }>(
        'SELECT pending FROM sync_v2_paused WHERE resumed_delivery_id IS NULL',
      ).map(r => r.pending))
      for (const raw of raws) {
        try {
          const saved = JSON.parse(raw) as { envelope?: { events?: { event: string; item_id: string }[] } }
          if (!Array.isArray(saved.envelope?.events)) reject('持久待发批次不可核对')
          else if (saved.envelope.events.some(e => e.item_id === item.id && e.event === 'create')) reject('持久待发批次包含完整状态')
        } catch { reject('持久待发批次不可核对') }
      }
    }
    result.suspicious.push(record)
  }
  return result
}

/** 启动窗口/同步之前调用；失败不落幂等标记，下次启动可重试。 */
export async function repairSharedStamps(deps: {
  db: Db; nowMs: () => number; backup: () => Promise<BackupResult>
}): Promise<{ outcome: 'applied' | 'already_applied' | 'no_edit_log' | 'backup_failed'; repaired: number; error?: string }> {
  if (hasTable(deps.db, 'meta') && deps.db.get('SELECT 1 FROM meta WHERE k=?', STAMP_REPAIR_KEY)) {
    return { outcome: 'already_applied', repaired: 0 }
  }
  const initial = diagnoseSharedStamps(deps.db)
  if (!initial.available) return { outcome: 'no_edit_log', repaired: 0 }
  if (initial.completed) return { outcome: 'already_applied', repaired: 0 }
  const candidates = initial.suspicious.filter(r => !r.reason)
  let backupRelativePath: string | undefined
  if (candidates.length) {
    const backup = await deps.backup()
    if (!backup.ok || backup.skipped || !backup.relativePath) return { outcome: 'backup_failed', repaired: 0, error: backup.error ?? '修复前备份未生成' }
    backupRelativePath = backup.relativePath
  }
  const repaired = deps.db.tx(() => {
    if (deps.db.get('SELECT 1 FROM meta WHERE k=?', STAMP_REPAIR_KEY)) return 0
    const current = diagnoseSharedStamps(deps.db).suspicious.filter(r => !r.reason)
    let count = 0
    for (const record of candidates) {
      if (!current.some(r => JSON.stringify(r) === JSON.stringify(record))) continue
      deps.db.run('UPDATE items SET updated_at_ms=? WHERE id=? AND updated_at_ms=?', record.to, record.itemId, record.from)
      deps.db.run(`INSERT INTO edit_log(at_ms,source,item_id,field,op,old_value,new_value,batch_id,result)
        VALUES (?,?,?,?,?,?,?,?,?)`, deps.nowMs(), REPAIR_SOURCE, record.itemId, 'updatedAtMs', REPAIR_OP,
        String(record.from), String(record.to), `${STAMP_REPAIR_KEY}:${record.itemId}`,
        JSON.stringify({ provider: 'maintenance', model: STAMP_REPAIR_KEY, batchIds: record.batchIds, backupRelativePath }))
      count++
    }
    deps.db.run('INSERT INTO meta(k,v) VALUES (?,?)', STAMP_REPAIR_KEY,
      JSON.stringify({ atMs: deps.nowMs(), repaired: count, backupRelativePath: backupRelativePath ?? null }))
    return count
  })
  return { outcome: 'applied', repaired }
}
