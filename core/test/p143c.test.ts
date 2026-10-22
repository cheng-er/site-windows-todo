import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync, existsSync, readdirSync, symlinkSync, truncateSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { openDb } from '../src/db.ts'
import { BackupService } from '../src/backup.ts'
import { EXPECTED_SCHEMA_VERSION } from '../src/open-app-db.ts'
import { buildExport } from '../src/service/export-file.ts'
import type { Item } from '../src/types.ts'
import { ingestV2 } from '../src/sync/v2-ingest.ts'
import { tarBin } from './tar-bin.ts'
import { ownCapabilities, saveSession, type Session } from '../src/sync/v2-protocol.ts'

const schema = readFileSync(new URL('../schema/001-init.sql', import.meta.url), 'utf8')
const dictPath = new URL('../../docs/data/数据字典-v6.md', import.meta.url)
const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex')
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'site-windows-p143c-'))
  const db = openDb(join(dir, 'data.db')); db.exec(schema)
  const insert = (id: string) => db.run("INSERT INTO items(id,canonical_type,canonical_status,business_date,created_at_ms,updated_at_ms,status_updated_at_ms) VALUES (?,'WORK_TASK','OPEN','2026-10-07',1,1,1)", id)
  return { dir, db, insert, close: () => { db.close(); rmSync(dir, { recursive: true, force: true }) } }
}
const item = (more: Partial<Item> = {}): Item => ({ id: 'long-1', type: 'WORK_TASK', status: 'DONE', text: '长备注', businessDate: '2026-10-07', createdBy: 'pc', createdAtMs: 1, updatedAtMs: 1, statusUpdatedAtMs: 1, photos: [], tags: [], timeline: [], domain: 'work', ...more })
function ingestSnapshot(db: ReturnType<typeof openDb>, snapshotId: string) {
  const session: Session = { state: 'ACTIVE', offerId: 'test-session', offered: ['domain_v1', 'my_day_date_v1'], features: ['domain_v1', 'my_day_date_v1'], revoked: [] }
  saveSession(db, session)
  const result = ingestV2({ db, nowMs: () => 1, today: () => '2026-10-07' }, { schema_version: '2.0', protocol_version: '2.0', generated_at: '2026-10-07T00:00:00Z', capabilities: ownCapabilities(), sync_session_id: session.offerId, features: session.features, snapshot_id: snapshotId, items: [], recent_closed: [], tombstones: [] }, session)
  assert.deepEqual(result.malformed, []); assert.equal(result.retryable, false)
}
function seedLedgers(db: ReturnType<typeof openDb>, itemId: string) {
  const event = { event_id: 'e1', event: 'create', item_id: itemId, payload: {} }
  const envelope = { schema_version: '1.0', protocol_version: '2.0', generated_at: '2026-10-07T00:00:00Z', delivery_id: 'd1', sync_session_id: 's1', events: [event] }
  const result = { item_id: itemId, outcome: 'APPLIED', event_id: 'e1', event_index: 0 }
  const receipt = { delivery_id: 'd1', sync_session_id: 's1', results: [result] }
  const pending = { version: 2, deliveryId: 'd1', rowIds: [1], envelope, createdAtMs: 1, successfulPuts: 1, lastPutAtMs: 1 }
  db.run("INSERT INTO timeline(item_id,at_ms,action) VALUES (?,1,'create')", itemId)
  db.run("INSERT INTO sync_outbox(at_ms,event,item_id,payload,event_id) VALUES (1,'create',?,'{}','e1')", itemId)
  db.run("INSERT INTO mobile_counterparts VALUES (?,'mobile',1,'sync')", itemId)
  db.run("INSERT INTO mobile_tombstones VALUES ('deleted',NULL,1,'mobile','WORK_TASK')")
  db.run("INSERT INTO reminder_fired VALUES (?,'2026-10-07T00:00:00Z',1)", itemId)
  db.run("INSERT INTO saved_filters VALUES ('f1','筛选','{}',0)")
  db.run("INSERT INTO edit_log(at_ms,source,item_id,result) VALUES (1,'ai',?,?)", itemId, '{"provider":"test","model":"test"}')
  ingestSnapshot(db, 'snapshot')
  db.run('INSERT INTO sync_v2_entries VALUES (?,?,?,?)', 'snapshot', 'items', 0, JSON.stringify({ section: 'items', entry_index: 0, item_id: itemId, outcome: 'APPLIED' }))
  db.run('INSERT INTO sync_v2_events VALUES (?,?)', 'e1', JSON.stringify(event))
  db.run('INSERT INTO sync_v2_deliveries VALUES (?,?,?,?,1)', 'd1', 's1', JSON.stringify(envelope), JSON.stringify(receipt))
  db.run('INSERT INTO sync_v2_paused VALUES (?,?,?,NULL)', 'paused', JSON.stringify(pending), 'FORCED_LEGACY_1_1')
  db.run("INSERT INTO sync_v2_rejections VALUES ('r',?,NULL,'TYPE_CONFLICT','{}',0)", itemId)
  db.run("INSERT INTO sync_v2_conflicts VALUES ('c',?,'domain','{}',0)", itemId)
  db.run('INSERT INTO sync_v2_projection VALUES (?,?,?)', 'projected', 'd1', '[{"projected_event_index":0,"source_event_id":"e1"}]')
  db.run('INSERT INTO sync_local_snooze VALUES (?,1,1,2)', itemId)
  db.run('INSERT INTO sync_v2_hold VALUES (1)')
  db.run("INSERT INTO projects(id,name,name_key,created_at_ms,updated_at_ms) VALUES ('prj','工程','工程',1,1)")
  db.run("INSERT INTO item_projects VALUES (?,'prj',1)",itemId)
  db.run("INSERT INTO note_template_snapshots VALUES (?,'meeting',1,'会议','{}',1)",'a'.repeat(64))
  db.run("INSERT INTO notes(id,template_id,def_hash,project_id,business_date,created_at_ms,updated_at_ms,created_by) VALUES ('note','meeting',?,'prj','2026-10-07',1,1,'ui')",'a'.repeat(64))
  db.run("INSERT INTO note_links VALUES ('link','note','action',?,NULL,'t-12345678',1,'ui','batch')",itemId)
  db.run("INSERT INTO note_edit_log(at_ms,source,batch_id,op,note_id,rev_after) VALUES (1,'ui','batch','create','note',1)")
  db.run("INSERT INTO op_batches(id,source,kind,at_ms) VALUES ('batch','ui','note.split',1)")
  db.run("INSERT INTO request_keys VALUES ('request-key','notes.create',?,'{}','batch',1)",'b'.repeat(64))
}

test('CSV 超长单元格定位且正文无损，正常导出无提示', () => {
  const note = '长'.repeat(40_000)
  const result = buildExport([item({ note })], 'csv', '2026-10-07')
  assert.ok(result.content.includes(note))
  assert.deepEqual(result.csvWarnings, [{ itemId: 'long-1', title: '长备注', column: '备注', columnIndex: 15, length: 40_000 }])
  assert.deepEqual(buildExport([item()], 'csv', '2026-10-07').csvWarnings, [])
})

const csvHeader = (out: string) => out.replace(/^\uFEFF/, '').split('\r\n')[0]!.split(',')
const p2 = (n: number) => String(n).padStart(2, '0')

test('CSV 提醒和闭环按本机时间、每格带偏移，保留秒、毫秒及原值（1.4.5 Q3）', () => {
  const ms = Date.parse('2026-10-07T00:00:12.345+08:00')
  const remindAt = '2026-10-06T16:00:12.345Z'
  const code = `import {toCsv} from './core/src/service/export-file.ts'; console.log(toCsv([${JSON.stringify(item({ closedAtMs: ms, remindAt }))}]))`
  const run = (tz: string) => execFileSync(process.execPath, ['--input-type=module', '-e', code], { cwd: process.cwd(), env: { ...process.env, TZ: tz }, encoding: 'utf8' })
  const sh = run('Asia/Shanghai')
  const la = run('America/Los_Angeles')
  // 东八区：与 1.4.4 的数值相同
  assert.ok(sh.includes('2026-10-07 00:00:12.345+08:00'))  // 提醒与闭环恰是同一时刻
  // 太平洋：同一绝对时刻换算成本机钟点，偏移写在格内
  assert.ok(la.includes('2026-10-06 09:00:12.345-07:00'), la)
  // 两地导出都保留原始毫秒列和原始值列
  for (const out of [sh, la]) {
    assert.ok(out.includes(String(ms))); assert.ok(out.includes(remindAt))
    assert.ok(out.includes('提醒（本机时间）')); assert.ok(out.includes('闭环时间（本机时间）'))
    assert.ok(!out.includes('北京时间')); assert.ok(out.includes('闭环时间原始毫秒'))
  }
  // 列数和列序不变
  assert.deepEqual(csvHeader(sh), csvHeader(la))
  assert.equal(csvHeader(sh).length, 19)
  assert.deepEqual(csvHeader(sh).map(h => h.replace('本机时间', '北京时间')), [
    '编号', '类型', '状态', '内容', '业务日', '截止', '提醒（北京时间）',
    '分类', '严重度', '优先级', '标签', '照片数', '闭环结果', '闭环时间（北京时间）', '备注', '归属', '哪天做',
    '闭环时间原始毫秒', '提醒原始值',
  ])
  // 本机时区由外部决定（整套测试可能在别的 TZ 下抽查），这里按当前本机偏移核对 0 毫秒
  const zero = new Date(0)
  const off = -zero.getTimezoneOffset()
  const zeroCell = `${zero.getFullYear()}-${p2(zero.getMonth() + 1)}-${p2(zero.getDate())} ${p2(zero.getHours())}:${p2(zero.getMinutes())}:00.000`
    + `${off < 0 ? '-' : '+'}${p2(Math.floor(Math.abs(off) / 60))}:${p2(Math.abs(off) % 60)}`
  assert.ok(buildExport([item({ closedAtMs: 0 })], 'csv', '').content.includes(zeroCell), zeroCell)
  if (process.env.TZ === 'Asia/Shanghai') assert.equal(zeroCell, '1970-01-01 08:00:00.000+08:00')
})

test('数据字典逐表逐列等于空库 DDL（含 sqlite_sequence）', () => {
  const f = fixture()
  try {
    const doc = readFileSync(dictPath, 'utf8')
    const documented = new Map<string, string[]>()
    for (const part of doc.split(/^### 表：`/m).slice(1)) {
      const name = part.split('`')[0]!
      documented.set(name, [...part.matchAll(/^\| `([a-z_]+)` \|/gm)].map(m => m[1]!).toSorted())
    }
    const tables = f.db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
    const compared: string[] = []
    for (const { name } of tables) {
      compared.push(name)
      const columns = f.db.all<{ name: string }>(`PRAGMA table_info("${name}")`).map(c => c.name).toSorted()
      assert.deepEqual(documented.get(name), columns, name)
    }
    assert.deepEqual(compared.toSorted(), [...documented.keys()].toSorted(), '比对过程必须覆盖所有物理表')
    assert.deepEqual(compared.toSorted(), tables.map(t => t.name).toSorted(), '禁止少比一张表')
  } finally { f.close() }
})

test('v3 恢复指南写清 sidecar、同步和降级限制', () => {
  const guide = readFileSync(new URL('../../docs/guide/数据与备份.md', import.meta.url), 'utf8')
  for (const text of ['-wal', '-shm', '先关闭同步', 'v3 不能就地降回 v2', '恢复点之后的修改不会保留', '跨 Windows 用户要重新填同步凭据']) assert.ok(guide.includes(text), text)
  assert.ok(readFileSync(new URL('../../README.md', import.meta.url), 'utf8').includes('先关闭同步'))
})

test('只读检查定位坏日历、JSON、枚举、外键且哈希不变', async () => {
  const { checkDataFile } = await import('../src/service/check-data.ts')
  const f = fixture()
  try {
    f.insert('bad')
    f.db.exec('PRAGMA ignore_check_constraints=ON; PRAGMA foreign_keys=OFF')
    f.db.run("UPDATE items SET due_at='2099-02-31',tags='{broken',canonical_type='UNKNOWN',created_by='alien',remind_at='2099-02-31T10:00:00+08:00' WHERE id='bad'")
    f.db.run("INSERT INTO timeline(item_id,at_ms,action) VALUES ('orphan',1,'note')")
    f.db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    const before = sha(readFileSync(f.db.path))
    const r = checkDataFile(f.db.path)
    assert.equal(r.ok, false)
    for (const field of ['due_at', 'tags', 'canonical_type', 'created_by', 'remind_at']) assert.ok(r.issues.some(i => i.itemId === 'bad' && i.field === field), field)
    assert.ok(r.issues.some(i => i.table === 'timeline' && i.itemId === 'orphan' && i.field === 'item_id'))
    assert.equal(sha(readFileSync(f.db.path)), before)
    assert.equal(r.totalIssues, r.issues.length)
  } finally { f.close() }
})

test('只读检查正常库、JSON 结构、原值截断、前 50 条与总数', async () => {
  const { checkDataFile } = await import('../src/service/check-data.ts')
  const f = fixture()
  try {
    f.insert('good'); assert.equal(checkDataFile(f.db.path).ok, true)
    f.db.run('UPDATE items SET next_steps=?,repeat_rule=?,photos=?', '[{"id":"s","text":"x","done":"no"}]', '{"kind":"custom","everyDays":0}', JSON.stringify([1]))
    let r = checkDataFile(f.db.path)
    for (const field of ['next_steps', 'repeat_rule', 'photos']) assert.ok(r.issues.some(i => i.field === field), field)
    f.db.tx(() => { for (let i = 0; i < 60; i++) { f.insert(`bad-${i}`); f.db.run('UPDATE items SET tags=? WHERE id=?', 'x'.repeat(500), `bad-${i}`) } })
    r = checkDataFile(f.db.path, { maxIssues: 50 })
    assert.equal(r.issues.length, 50); assert.equal(r.totalIssues, 63)
    assert.ok(r.issues.some(i => i.value.length <= 201 && i.value.endsWith('…')))
  } finally { f.close() }
})

test('只读检查保存筛选、meta 与延期 JSON；合法筛选不误报', async () => {
  const { checkDataFile } = await import('../src/service/check-data.ts')
  const f = fixture()
  try {
    f.insert('json')
    f.db.run("INSERT INTO saved_filters(id,name,filter) VALUES ('f','筛选',?)", JSON.stringify({ severities: ['high'], priority: 'normal' }))
    f.db.run("INSERT INTO timeline(item_id,at_ms,action,content) VALUES ('json',1,'delay',?)", JSON.stringify({ fromDue: '2026-10-07', toDue: null, reason: null, note: '取消截止', trigger: 'due' }))
    assert.equal(checkDataFile(f.db.path).ok, true)
    f.db.run("UPDATE saved_filters SET filter='[]'")
    f.db.run("UPDATE timeline SET content='bad'")
    f.db.run("INSERT INTO meta(k,v) VALUES ('capture_batches','{}')")
    const r = checkDataFile(f.db.path)
    assert.ok(r.issues.some(i => i.field === 'filter'))
    assert.ok(r.issues.some(i => i.itemId === 'json' && i.field === 'content'))
    assert.ok(r.issues.some(i => i.field === 'capture_batches'))
  } finally { f.close() }
})

test('JSON 配置与同步结构逐字段检查，合法历史稀疏配置可读', async () => {
  const { checkDataFile } = await import('../src/service/check-data.ts')
  const f = fixture()
  try {
    f.db.run("INSERT INTO meta(k,v) VALUES ('capture_settings',?)", JSON.stringify({ defaultSide: 'follow' }))
    f.db.run("INSERT INTO meta(k,v) VALUES ('reminder_settings',?)", JSON.stringify({ morningOn: true }))
    ingestSnapshot(f.db, 'unfinished')
    f.db.run("UPDATE sync_v2_snapshots SET receipt='{}' WHERE snapshot_id='unfinished'")
    assert.equal(checkDataFile(f.db.path).ok, true, 'follow 是现有合法默认归属')
    f.db.run("UPDATE meta SET v=? WHERE k='reminder_settings'", JSON.stringify({ morningOn: 'yes' }))
    f.db.run("INSERT INTO meta(k,v) VALUES ('widget_prefs',?)", JSON.stringify({ view: 'invalid' }))
    f.db.run("INSERT INTO sync_v2_deliveries(delivery_id,session_id,content,receipt) VALUES ('d','s',?,?)", JSON.stringify({ schema_version: '1.0', protocol_version: '2.0', generated_at: '2026-10-07T00:00:00Z', events: [] }), JSON.stringify({ results: 'bad' }))
    const r = checkDataFile(f.db.path)
    for (const field of ['reminder_settings', 'widget_prefs', 'receipt']) assert.ok(r.issues.some(i => i.field === field), field)
  } finally { f.close() }
})

test('5 万条合成库只读检查耗时', async () => {
  const { checkDataFile } = await import('../src/service/check-data.ts')
  const f = fixture()
  try {
    f.db.tx(() => { for (let i = 0; i < 50_000; i++) f.insert(`perf-${i}`) })
    const start = performance.now(); const r = checkDataFile(f.db.path)
    console.log(`P143C_PERF rows=50000 elapsedMs=${(performance.now() - start).toFixed(2)}`)
    assert.equal(r.ok, true); assert.equal(r.totalIssues, 0)
  } finally { f.close() }
})

test('15 份坏自动备份后保护最近检查通过的备份并持久化结果', async () => {
  const f = fixture(); let now = 1_780_000_000_000; let day = 1
  const deps = { db: f.db, userDataDir: f.dir, nowMs: () => now++, today: () => `2026-10-${String(day++).padStart(2, '0')}` }
  const service = new BackupService(deps)
  try {
    f.insert('backup-item'); const good = await service.run('automatic'); assert.equal(good.ok, true)
    f.db.run("UPDATE items SET my_day_date='2099-02-31'")
    for (let i = 0; i < 15; i++) assert.equal((await service.run('automatic')).ok, true)
    assert.ok(existsSync(join(f.dir, good.relativePath!)))
    assert.equal(service.latestCheckedBackup()?.relativePath, good.relativePath)
    assert.equal(new BackupService(deps).latestCheckedBackup()?.relativePath, good.relativePath)
    assert.equal(service.status().automatic.check?.ok, false)
    assert.equal(readdirSync(join(f.dir, '备份', '自动')).filter(n => n.endsWith('.db')).length, 15)
  } finally { f.close() }
})

test('完整包 tar 独立解包核对所有表、文件和 manifest；越界联接入跳过清单', async () => {
  const { exportDataPackage } = await import('../src/service/data-package.ts')
  const f = fixture()
  try {
    f.insert('pack'); seedLedgers(f.db, 'pack')
    const { checkDataFile } = await import('../src/service/check-data.ts')
    assert.equal(checkDataFile(f.db.path).ok, true, '非空同步账本结构正常')
    const photos = join(f.dir, '照片'); mkdirSync(join(photos, '附件', '历史'), { recursive: true })
    writeFileSync(join(photos, '附件', '历史', '历史.bin'), Buffer.alloc(2 * 1024 * 1024, 0x6a))
    const outside = join(f.dir, 'outside'); mkdirSync(outside); writeFileSync(join(outside, 'secret.bin'), 'OUTSIDE')
    symlinkSync(outside, join(photos, 'external'), 'junction')
    const output = join(f.dir, 'package.zip')
    const r = await exportDataPackage({ db: f.db, photoRoot: photos, dictionaryPath: dictPath, appVersion: '1.4.2' }, output)
    assert.equal(r.ok, true, r.error); assert.equal(existsSync(`${output}.partial`), false)
    const dest = join(f.dir, 'extract'); mkdirSync(dest); execFileSync(tarBin(), ['-xf', output, '-C', dest])
    const manifest = JSON.parse(readFileSync(join(dest, 'manifest.json'), 'utf8'))
    assert.equal(Object.keys(manifest.tableRows).length, 28)
    assert.ok(Object.values(manifest.tableRows).every(n => Number(n) > 0), '每张物理表都有合成数据，包含 sqlite_sequence')
    assert.match(manifest.generatedAt, /[+-]\d\d:\d\d$/); assert.equal(manifest.schemaVersion, EXPECTED_SCHEMA_VERSION)
    assert.ok(manifest.skipped.some((s: { path: string }) => s.path.includes('external')))
    assert.equal(existsSync(join(dest, '照片', 'external', 'secret.bin')), false)
    const snapshot = openDb(join(dest, 'data.db'), { immutable: true })
    try {
      for (const [table, count] of Object.entries(manifest.tableRows)) {
        assert.equal(snapshot.get<{ n: number }>(`SELECT count(*) n FROM "${table}"`)!.n, count)
        assert.deepEqual(snapshot.all(`SELECT * FROM "${table}" ORDER BY rowid`), f.db.all(`SELECT * FROM "${table}" ORDER BY rowid`), table)
      }
    } finally { snapshot.close() }
    for (const file of manifest.files) { const b = readFileSync(join(dest, file.path)); assert.equal(b.length, file.bytes); assert.equal(sha(b), file.sha256) }
    assert.equal(manifest.files.length, 3, 'data.db、字典、照片；manifest 不自引用')
    assert.deepEqual(readdirSync(f.dir).filter(n => n.includes('snapshot') || n.endsWith('.partial')), [])
  } finally { f.close() }
})

test('zip 写完回读发现损坏；ZIP32 大小边界明确拒绝', async () => {
  const { ZipWriter } = await import('../src/service/zip-writer.ts')
  const f = fixture()
  try {
    const partial = join(f.dir, 'damaged.partial'); const writer = await ZipWriter.create(partial)
    await writer.addBuffer('中文.bin', Buffer.from('abcdef'.repeat(100)))
    const b = readFileSync(partial); b[30 + Buffer.byteLength('中文.bin')]! ^= 0xff; writeFileSync(partial, b)
    await assert.rejects(writer.finish(), /核对|CRC|SHA|zip|ZIP|解压/)
    await writer.close()
    const sparse = join(f.dir, 'large.bin'); writeFileSync(sparse, ''); truncateSync(sparse, 0x1_0000_0000)
    const large = await ZipWriter.create(join(f.dir, 'large.partial'))
    try { await assert.rejects(large.addFile('large.bin', sparse), /4 GiB|ZIP64/) } finally { await large.close() }
  } finally { f.close() }
})

test('完整包中途失败清理，已有目标与他人的 partial 保留', async () => {
  const { exportDataPackage } = await import('../src/service/data-package.ts')
  const f = fixture()
  try {
    const deps = { db: { ...f.db, backupTo: async (path: string) => { writeFileSync(path, 'broken') } }, photoRoot: join(f.dir, '照片'), dictionaryPath: dictPath, appVersion: 'x' }
    const output = join(f.dir, 'failed.zip')
    assert.equal((await exportDataPackage(deps, output)).ok, false)
    assert.equal(existsSync(output), false); assert.equal(existsSync(`${output}.partial`), false)
    const late = await exportDataPackage({ ...deps, db: f.db, dictionaryPath: join(f.dir, 'missing-dictionary.md') }, output)
    assert.equal(late.ok, false); assert.equal(existsSync(`${output}.partial`), false)
    assert.deepEqual(readdirSync(f.dir).filter(n => n.startsWith('.p143c-snapshot-')), [])
    writeFileSync(`${output}.partial`, 'other'); assert.equal((await exportDataPackage(deps, output)).ok, false)
    assert.equal(readFileSync(`${output}.partial`, 'utf8'), 'other')
    writeFileSync(output, 'previous'); assert.equal((await exportDataPackage(deps, output)).ok, false)
    assert.equal(readFileSync(output, 'utf8'), 'previous')
  } finally { f.close() }
})
