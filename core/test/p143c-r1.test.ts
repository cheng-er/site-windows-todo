import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync, existsSync, readdirSync, symlinkSync, renameSync } from 'node:fs'
import fsp from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { openDb } from '../src/db.ts'
import { BackupService } from '../src/backup.ts'
import { checkDataFile } from '../src/service/check-data.ts'
import { exportDataPackage } from '../src/service/data-package.ts'
import { ZipWriter } from '../src/service/zip-writer.ts'
import { ingestV2 } from '../src/sync/v2-ingest.ts'
import { tarBin } from './tar-bin.ts'
import { ownCapabilities, saveSession, type Session } from '../src/sync/v2-protocol.ts'

const schema = readFileSync(new URL('../schema/001-init.sql', import.meta.url), 'utf8')
const dictionaryPath = new URL('../../docs/data/数据字典-v3.md', import.meta.url)
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'p143c-r1-'))
  const db = openDb(join(dir, 'data.db')); db.exec(schema)
  db.run("INSERT INTO items(id,canonical_type,canonical_status,business_date,created_at_ms,updated_at_ms,status_updated_at_ms) VALUES ('one','WORK_TASK','OPEN','2026-10-08',1,1,1)")
  let now = 1_780_000_000_000
  let closed = false
  const closeDb = () => { if (!closed) { db.close(); closed = true } }
  const service = () => new BackupService({ db, userDataDir: dir, nowMs: () => now++, today: () => '2026-10-08' })
  return { dir, db, service, closeDb, setNow: (ms: number) => { now = ms }, close: () => { closeDb(); rmSync(dir, { recursive: true, force: true }) },
    deps: { db, photoRoot: join(dir, '照片'), dictionaryPath, appVersion: 'r1' } }
}
function setRecords(f: ReturnType<typeof fixture>, raw: string) {
  f.db.run("INSERT INTO meta(k,v) VALUES ('backup_status_v1',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", raw)
}
function inventory(dir: string) {
  return Object.fromEntries(readdirSync(dir).toSorted().map(name => [name, createHash('sha256').update(readFileSync(join(dir, name))).digest('hex')]))
}

test('r1 S01 坏 JSON 后 15 份坏备份保留原好备份，警告跨成功与重建保留，修复记录后解除', async () => {
  const f = fixture()
  try {
    const good = await f.service().run('automatic'); assert.equal(good.check?.ok, true)
    const trusted = f.db.get<{ v: string }>("SELECT v FROM meta WHERE k='backup_status_v1'")!.v
    f.db.run("UPDATE items SET my_day_date='2099-02-31'")
    setRecords(f, '{broken')
    const warned: boolean[] = []
    for (let i = 0; i < 15; i++) {
      const service = f.service(); const result = await service.run('automatic')
      assert.equal(result.ok, true)
      /* N03：持续历史警告走独立 historyWarning 字段（不混进本次 warnings）。 */
      warned.push('warnings' in result && Array.isArray(result.warnings) && result.warnings.length > 0 && /记录|JSON|轮换/.test(service.status().historyWarning?.message ?? ''))
    }
    assert.ok(existsSync(join(f.dir, good.relativePath!)), '原好备份不可被删除')
    assert.ok(warned.every(Boolean), '落地成功也应带持久警告')
    assert.equal(readdirSync(join(f.dir, '备份', '自动')).filter(n => n.endsWith('.db')).length, 16)
    setRecords(f, trusted)
    const restored = await f.service().run('automatic')
    assert.equal(restored.ok, true)
    assert.ok(!('warnings' in restored) || !restored.warnings?.length)
    assert.equal(f.service().latestCheckedBackup()?.relativePath, good.relativePath)
  } finally { f.close() }
})

test('r1 I04 坏记录逐元素忽略、保留好元素，备份落地只警告并停止轮换', async () => {
  const f = fixture()
  try {
    const good = await f.service().run('automatic')
    const value = JSON.parse(f.db.get<{ v: string }>("SELECT v FROM meta WHERE k='backup_status_v1'")!.v)
    value.automaticChecks.push(null, { relativePath: 123 }, { ...value.automaticChecks[0], check: { ok: true } })
    setRecords(f, JSON.stringify(value))
    f.db.run("UPDATE items SET my_day_date='2099-02-31'")
    const result = await f.service().run('automatic')
    assert.equal(result.ok, true, result.error)
    assert.ok(existsSync(join(f.dir, result.relativePath!)))
    assert.ok('warnings' in result && Array.isArray(result.warnings) && result.warnings.length)
    assert.equal(f.service().latestCheckedBackup()?.relativePath, good.relativePath)
    const saved = JSON.parse(f.db.get<{ v: string }>("SELECT v FROM meta WHERE k='backup_status_v1'")!.v)
    assert.equal(saved.automaticChecks.length, 2)
    delete value.automaticChecks
    setRecords(f, JSON.stringify(value))
    const missing = await f.service().run('automatic')
    assert.equal(missing.ok, true)
    assert.ok('warnings' in missing && Array.isArray(missing.warnings) && missing.warnings.length, '已有备份的检查数组缺失也不可信')
  } finally { f.close() }
})

test('r1 I01 真实 ingestV2 快照检查通过并成为好备份', async () => {
  const f = fixture()
  try {
    const session: Session = { state: 'ACTIVE', offerId: 'r1-session', offered: ['domain_v1', 'my_day_date_v1'], features: ['domain_v1', 'my_day_date_v1'], revoked: [] }
    saveSession(f.db, session)
    const ingested = ingestV2({ db: f.db, nowMs: () => 1, today: () => '2026-10-08' }, { schema_version: '2.0', protocol_version: '2.0', generated_at: '2026-10-08T00:00:00Z', capabilities: ownCapabilities(), sync_session_id: session.offerId, features: session.features, snapshot_id: 'r1-snapshot', items: [], recent_closed: [], tombstones: [] }, session)
    assert.deepEqual(ingested.malformed, []); assert.equal(ingested.retryable, false)
    const content = JSON.parse(f.db.get<{ content: string }>('SELECT content FROM sync_v2_snapshots')!.content)
    assert.deepEqual(Object.keys(content).toSorted(), ['items', 'recent_closed', 'tombstones'])
    const result = checkDataFile(f.db.path); assert.equal(result.ok, true, JSON.stringify(result.issues))
    const good = await f.service().run('automatic'); assert.equal(good.check?.ok, true)
    assert.equal(f.service().latestCheckedBackup()?.relativePath, good.relativePath)
  } finally { f.close() }
})

test('r1 I02 已关闭 WAL 库检查不改目录文件集合及所有 SHA256，活跃 WAL 提交仍可见', () => {
  const f = fixture()
  try {
    f.db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    f.db.run("UPDATE items SET due_at='2099-02-31'")
    assert.ok(existsSync(`${f.db.path}-wal`))
    const active = inventory(f.dir)
    assert.ok(checkDataFile(f.db.path).issues.some(i => i.itemId === 'one' && i.field === 'due_at'))
    const afterActive = inventory(f.dir)
    assert.deepEqual(Object.keys(afterActive), Object.keys(active))
    assert.equal(afterActive['data.db'], active['data.db'])
    assert.equal(afterActive['data.db-wal'], active['data.db-wal'])
    f.closeDb()
    const closed = inventory(f.dir); assert.deepEqual(Object.keys(closed), ['data.db'])
    assert.ok(checkDataFile(f.db.path).issues.some(i => i.field === 'due_at'))
    assert.deepEqual(inventory(f.dir), closed)
  } finally { f.close() }
})

test('r1 I05 交付 ID 数组类型检查并兼容旧字符串与裸 ID', () => {
  const f = fixture()
  try {
    for (const raw of ['[123]', '{}', 'null', '123', 'true', '["id",null]', '{broken']) {
      f.db.run("INSERT INTO meta(k,v) VALUES ('sync_last_acked_delivery_v1',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", raw)
      assert.ok(checkDataFile(f.db.path).issues.some(i => i.field === 'sync_last_acked_delivery_v1'), raw)
    }
    for (const raw of ['[]', '["id-1","id-2"]', '"old-id"', 'bare-id']) {
      f.db.run("UPDATE meta SET v=? WHERE k='sync_last_acked_delivery_v1'", raw)
      assert.equal(checkDataFile(f.db.path).ok, true, raw)
    }
  } finally { f.close() }
})

test('r1 N01 最近好备份按生成顺序，时钟回拨并重建服务仍选最后生成者', async () => {
  const f = fixture()
  try {
    const first = await f.service().run('automatic')
    f.setNow(1_779_000_000_000)
    const second = await f.service().run('automatic')
    assert.notEqual(first.relativePath, second.relativePath)
    assert.equal(f.service().latestCheckedBackup()?.relativePath, second.relativePath)
  } finally { f.close() }
})

test('r1 S02 判定后打开前祖先被换根外 junction，跳过并记录原因', async () => {
  const f = fixture(); const original = ZipWriter.prototype.addFile
  try {
    const sub = join(f.deps.photoRoot, 'inner'); const outside = join(f.dir, 'outside')
    mkdirSync(sub, { recursive: true }); mkdirSync(outside)
    writeFileSync(join(sub, 'proof'), 'INSIDE'); writeFileSync(join(outside, 'proof'), 'OUTSIDE SECRET')
    let swapped = false
    ZipWriter.prototype.addFile = async function (...args: Parameters<typeof original>) {
      if (args[0] === '照片/inner/proof') { renameSync(sub, sub + '-old'); symlinkSync(outside, sub, 'junction'); swapped = true }
      return original.apply(this, args)
    }
    const target = join(f.dir, 'photos.zip'); const result = await exportDataPackage(f.deps, target)
    assert.ok(swapped); assert.equal(result.ok, true, result.error)
    if (!result.ok) return
    assert.ok(result.manifest.skipped.some(s => s.path === '照片/inner/proof' && /身份|改变|归属/.test(s.reason)))
    const dest = join(f.dir, 'extract'); mkdirSync(dest); execFileSync(tarBin(), ['-xf', target, '-C', dest], { windowsHide: true })
    assert.equal(existsSync(join(dest, '照片', 'inner', 'proof')), false)
  } finally { ZipWriter.prototype.addFile = original; f.close() }
})

test('r1 I03 最后存在性检查后创建目标，无覆盖发布明确失败并保留原内容', async () => {
  const f = fixture(); const original = fsp.access; const target = join(f.dir, 'race.zip')
  let calls = 0; let injected = false
  fsp.access = async (...args: Parameters<typeof original>) => {
    try { return await original(...args) } catch (e) {
      if (args[0] === target && ++calls === 2) { writeFileSync(target, 'OTHER PROCESS'); injected = true }
      throw e
    }
  }
  syncBuiltinESMExports()
  try {
    const result = await exportDataPackage(f.deps, target)
    assert.ok(injected); assert.equal(result.ok, false)
    assert.match(result.error ?? '', /已存在|已被创建|覆盖/)
    assert.equal(readFileSync(target, 'utf8'), 'OTHER PROCESS')
    assert.equal(existsSync(target + '.partial'), false)
  } finally { fsp.access = original; syncBuiltinESMExports(); f.close() }
})

test('r1 I03 link 不可用时 COPYFILE_EXCL 保留竞争目标并正常发布新文件', async () => {
  const f = fixture(); const originalLink = fsp.link; const originalCopy = fsp.copyFile
  let inject = true; let reached = false
  fsp.link = async () => { throw Object.assign(new Error('link unavailable'), { code: 'EXDEV' }) }
  fsp.copyFile = async (...args: Parameters<typeof originalCopy>) => {
    reached = true
    if (inject) writeFileSync(args[1], 'OTHER COPY')
    return originalCopy(...args)
  }
  syncBuiltinESMExports()
  try {
    const target = join(f.dir, 'copy.zip'); const failed = await exportDataPackage(f.deps, target)
    assert.ok(reached); assert.equal(failed.ok, false)
    assert.match(failed.error ?? '', /已存在|已被创建|覆盖/)
    assert.equal(readFileSync(target, 'utf8'), 'OTHER COPY')
    inject = false
    const good = await exportDataPackage(f.deps, join(f.dir, 'copy-good.zip')); assert.equal(good.ok, true, good.error)
    assert.equal(existsSync(join(f.dir, 'copy-good.zip.partial')), false)
  } finally { fsp.link = originalLink; fsp.copyFile = originalCopy; syncBuiltinESMExports(); f.close() }
})

test('r1 N02 交付说明明确 CSV 19 列与旧消费者迁移契约', () => {
  const doc = readFileSync(new URL('../../docs/history/p4/1.4.3/1.4.3-C-数据完整性-说明.md', import.meta.url), 'utf8')
  for (const text of ['r1 返工', '19 列', '17 列', '提醒（北京时间）', '闭环时间（北京时间）', '+08:00', '旧消费者']) assert.ok(doc.includes(text), text)
})
