import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeHarness } from './helpers.ts'
import { diagnoseSharedStamps, repairSharedStamps, STAMP_REPAIR_KEY } from '../src/service/stamp-repair.ts'
import { ingestUplink } from '../src/sync/ingest.ts'
import { BackupService } from '../src/backup.ts'
import { openDb } from '../src/db.ts'

type Harness = ReturnType<typeof makeHarness>
// 忠实重建旧程序：同一批次写业务字段和精确的 updatedAtMs old/new。
function legacy(h: Harness, id: string, field = 'note', value = '历史备注') {
  const old = h.svc.get(id).updatedAtMs
  h.clock.tick()
  const next = h.clock.nowMs(), batch = `legacy-${id}-${next}`
  h.db.tx(() => {
    h.db.run('INSERT INTO edit_log(at_ms,source,item_id,field,op,old_value,new_value,batch_id) VALUES (?,\'ui\',?,?,\'set\',NULL,?,?)', next, id, field, value, batch)
    h.db.run('INSERT INTO edit_log(at_ms,source,item_id,field,op,old_value,new_value,batch_id) VALUES (?,\'ui\',?,\'updatedAtMs\',\'set\',?,?,?)', next, id, String(old), String(next), batch)
    h.db.run('UPDATE items SET updated_at_ms=? WHERE id=?', next, id)
  })
  return next
}
const incoming = (id: string, ms: number, photos: string[] = []) => ({
  schema_version: '1.0', protocol_version: '1.1',
  capabilities: { canonical_three_types: true, canonical_three_statuses: true, field_presence: true, tombstones: true },
  items: [{ id, canonical_type: 'WORK_TASK', canonical_status: 'OPEN', business_date: '2026-02-01',
    text: '手机正文补齐', updated_at_ms: ms, status_updated_at_ms: 1000, photos }], recent_closed: [],
})
const ingest = (h: Harness, data: unknown) => ingestUplink({ db: h.db, nowMs: () => h.clock.nowMs(), today: () => h.clock.today() }, data)
function programBackup(h: Harness, t: { after(fn: () => void): void }) {
  const dir = mkdtempSync(join(tmpdir(), 'p144-r1-backup-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const svc = new BackupService({ db: h.db, userDataDir: dir, nowMs: () => h.clock.nowMs(), today: () => h.clock.today() })
  return { dir, run: () => svc.run('manual') }
}

test('连续历史卡住批次：真实程序备份先于修复，仅改共享戳，下一轮补上正文和照片，二次幂等', async t => {
  const h = makeHarness()
  t.after(() => h.db.close())
  const id = h.seed(), t1 = h.clock.nowMs()
  legacy(h, id)
  legacy(h, id, 'severity', 'high')
  const original = h.db.get<Record<string, unknown>>('SELECT * FROM items WHERE id=?', id)!
  const backup = programBackup(h, t)
  let called = 0
  const deps = { db: h.db, nowMs: () => h.clock.nowMs(), backup: async () => {
    called++
    assert.equal(h.svc.get(id).updatedAtMs, original.updated_at_ms)
    assert.equal(h.db.get('SELECT 1 FROM meta WHERE k=?', STAMP_REPAIR_KEY), undefined)
    return backup.run()
  } }
  assert.deepEqual(await repairSharedStamps(deps), { outcome: 'applied', repaired: 1 })
  const diag = diagnoseSharedStamps(h.db)
  assert.equal(diag.repaired.length, 1)
  assert.deepEqual(diag.suspicious, [])
  assert.equal(diag.repaired[0]!.to, 1000)
  assert.equal(diag.repaired[0]!.batchIds.length, 2)
  const saved = openDb(join(backup.dir, diag.repaired[0]!.backupRelativePath!), { immutable: true })
  try {
    assert.deepEqual(saved.get('SELECT * FROM items WHERE id=?', id), original)
    assert.equal(diagnoseSharedStamps(saved).suspicious.length, 1)
    assert.equal(diagnoseSharedStamps(saved).completed, false)
  } finally { saved.close() }
  assert.deepEqual({ ...h.db.get<Record<string, unknown>>('SELECT * FROM items WHERE id=?', id) }, { ...original, updated_at_ms: 1000 })
  const frozen = h.db.all('SELECT * FROM edit_log ORDER BY id')
  assert.deepEqual(await repairSharedStamps(deps), { outcome: 'already_applied', repaired: 0 })
  assert.deepEqual(h.db.all('SELECT * FROM edit_log ORDER BY id'), frozen)
  assert.equal(called, 1)
  const photo = `2026-02-01/原图/${id}/fixed.jpg`
  assert.deepEqual(ingest(h, incoming(id, t1, [photo])).malformed, [])
  assert.equal(h.svc.get(id).text, '手机正文补齐')
  assert.deepEqual(h.svc.get(id).photos, [photo])
})

test('历史正文已先到达 t1：恢复为 t1 后接收等戳照片', async t => {
  const h = makeHarness()
  t.after(() => h.db.close())
  const id = h.seed(), t1 = h.clock.nowMs()
  ingest(h, incoming(id, t1))
  legacy(h, id)
  const backup = programBackup(h, t)
  assert.equal((await repairSharedStamps({ db: h.db, nowMs: () => h.clock.nowMs(), backup: backup.run })).repaired, 1)
  const photo = `2026-02-01/原图/${id}/same.jpg`
  ingest(h, incoming(id, t1, [photo]))
  assert.deepEqual(h.svc.get(id).photos, [photo])
})

for (const boundary of ['共享编辑', '仅闭环摄取', '同步审计', '不匹配当前戳', '待发完整状态', '持久待发批次', '暂停待发批次', '缺失批次', '坏旧值'] as const) {
  test(`保守排除${boundary}，诊断保留原因，业务行不变`, async t => {
    const h = makeHarness()
    t.after(() => h.db.close())
    const id = h.seed()
    const first = legacy(h, id)
    if (boundary === '共享编辑') { h.clock.tick(); h.svc.patch(id, { text: '合法电脑正文' }) }
    if (boundary === '仅闭环摄取') {
      h.clock.tick()
      ingest(h, { ...incoming(id, first), items: [], recent_closed: [{ id, status_updated_at_ms: h.clock.nowMs(), closed_at_ms: h.clock.nowMs() }] })
    }
    if (boundary === '同步审计') h.db.run("INSERT INTO edit_log(at_ms,source,item_id,field,op) VALUES (?,'sync',?,'dueAt','set')", first, id)
    legacy(h, id, 'tags', '["标签"]')
    if (boundary === '不匹配当前戳') h.db.run('UPDATE items SET updated_at_ms=updated_at_ms+1 WHERE id=?', id)
    if (boundary === '待发完整状态') h.db.run("INSERT INTO sync_outbox(at_ms,event,item_id,payload) VALUES (?,'create',?,'{}')", first, id)
    if (boundary === '持久待发批次') h.db.run('INSERT INTO meta(k,v) VALUES (?,?)', 'sync_pending_downlink_v1', JSON.stringify({ envelope: { events: [{ event: 'create', item_id: id }] } }))
    if (boundary === '暂停待发批次') h.db.run('INSERT INTO sync_v2_paused(delivery_id,pending,reason) VALUES (?,?,?)', 'paused-stamp', JSON.stringify({ envelope: { events: [{ event: 'create', item_id: id }] } }), 'test')
    if (boundary === '缺失批次') h.db.run('UPDATE edit_log SET batch_id=NULL WHERE item_id=?', id)
    if (boundary === '坏旧值') h.db.run("UPDATE edit_log SET old_value='not-a-stamp' WHERE item_id=? AND field='updatedAtMs'", id)
    const row = h.db.get('SELECT * FROM items WHERE id=?', id)
    const before = diagnoseSharedStamps(h.db)
    assert.equal(before.suspicious.length, 1)
    assert.ok(before.suspicious[0]!.reason)
    const result = await repairSharedStamps({ db: h.db, nowMs: () => h.clock.nowMs(), backup: async () => { throw new Error('不应备份') } })
    assert.equal(result.repaired, 0)
    assert.deepEqual(h.db.get('SELECT * FROM items WHERE id=?', id), row)
  })
}

for (const mode of ['新正文摄取', '等戳摄取']) {
  test(`链首之前${mode}：采用当前批 old_value，不越过摄取基线`, async t => {
    const h = makeHarness()
    t.after(() => h.db.close())
    const id = h.seed(), first = legacy(h, id)
    h.clock.tick()
    const baseline = mode === '新正文摄取' ? h.clock.nowMs() : first
    ingest(h, incoming(id, baseline))
    legacy(h, id, 'tags', '["标签"]')
    const backup = programBackup(h, t)
    assert.equal((await repairSharedStamps({ db: h.db, nowMs: () => h.clock.nowMs(), backup: backup.run })).repaired, 1)
    assert.equal(h.svc.get(id).updatedAtMs, mode === '新正文摄取' ? baseline : 1000)
    if (mode === '新正文摄取') assert.equal(h.svc.get(id).text, '手机正文补齐')
  })
}

for (const field of ['dueAt', 'remindAt', 'status', 'steps', 'repeat', 'domain', 'myDayDate']) {
  test(`历史${field}独立戳批次也可以窄修复`, async t => {
    const h = makeHarness()
    t.after(() => h.db.close())
    const id = h.seed()
    legacy(h, id, field)
    assert.equal(diagnoseSharedStamps(h.db).suspicious[0]!.reason, undefined)
    const backup = programBackup(h, t)
    assert.equal((await repairSharedStamps({ db: h.db, nowMs: () => h.clock.nowMs(), backup: backup.run })).repaired, 1)
    assert.equal(h.svc.get(id).updatedAtMs, 1000)
  })
}

test('备份失败不修改共享戳、不落标记；重试成功后才修复', async t => {
  const h = makeHarness()
  t.after(() => h.db.close())
  const id = h.seed(), current = legacy(h, id)
  const result = await repairSharedStamps({ db: h.db, nowMs: () => h.clock.nowMs(), backup: async () => ({ ok: false, kind: 'manual', error: '磁盘不可写' }) })
  assert.equal(result.outcome, 'backup_failed')
  assert.equal(h.svc.get(id).updatedAtMs, current)
  assert.equal(h.db.get('SELECT 1 FROM meta WHERE k=?', STAMP_REPAIR_KEY), undefined)
  const backup = programBackup(h, t)
  assert.equal((await repairSharedStamps({ db: h.db, nowMs: () => h.clock.nowMs(), backup: backup.run })).repaired, 1)
})

test('没有 edit_log 的旧库安全跳过，诊断只读且不写标记', async t => {
  const db = openDb(':memory:')
  t.after(() => db.close())
  db.exec('CREATE TABLE meta(k TEXT PRIMARY KEY,v TEXT); CREATE TABLE items(id TEXT PRIMARY KEY,updated_at_ms INTEGER); INSERT INTO items VALUES (\'old\',2000)')
  assert.deepEqual(diagnoseSharedStamps(db), { available: false, completed: false, repaired: [], suspicious: [] })
  assert.deepEqual(await repairSharedStamps({ db, nowMs: () => 3000, backup: async () => { throw new Error('不应备份') } }), { outcome: 'no_edit_log', repaired: 0 })
  assert.equal(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM meta')!.n, 0)
  assert.equal(db.get<{ updated_at_ms: number }>('SELECT updated_at_ms FROM items')!.updated_at_ms, 2000)
})
