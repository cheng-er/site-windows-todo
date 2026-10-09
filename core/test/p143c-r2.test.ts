import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync, rmSync, readdirSync, existsSync, statSync, utimesSync } from 'node:fs'
import fsp from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { join, basename } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { openDb } from '../src/db.ts'
import { BackupService, type BackupKind } from '../src/backup.ts'

const schema = readFileSync(new URL('../schema/001-init.sql', import.meta.url), 'utf8')
const sha = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex')
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'p143c-r2-'))
  const db = openDb(join(dir, 'data.db')); db.exec(schema)
  db.run("INSERT INTO items(id,canonical_type,canonical_status,business_date,created_at_ms,updated_at_ms,status_updated_at_ms) VALUES ('one','WORK_TASK','OPEN','2026-10-08',1,1,1)")
  let now = 1_780_000_000_000
  const service = () => new BackupService({ db, userDataDir: dir, nowMs: () => now, today: () => '2026-10-08' })
  const records = () => JSON.parse(db.get<{ v: string }>("SELECT v FROM meta WHERE k='backup_status_v1'")!.v)
  const save = (value: unknown) => db.run("UPDATE meta SET v=? WHERE k='backup_status_v1'", JSON.stringify(value))
  return { dir, db, service, records, save, setNow: (ms: number) => { now = ms }, close: () => { db.close(); rmSync(dir, { recursive: true, force: true }) } }
}

for (const kind of ['automatic', 'manual'] as BackupKind[]) for (const rollback of [false, true]) {
  test(`r2 R-S01 ${kind} ${rollback ? '回拨到同一毫秒' : '同一毫秒连续生成'}不覆盖好备份`, async () => {
    const f = fixture()
    try {
      const first = await f.service().run(kind); assert.equal(first.ok, true)
      const path = join(f.dir, first.relativePath!), before = sha(path)
      f.db.run("UPDATE items SET due_at='2099-02-31'")
      if (rollback) { f.setNow(1_780_000_001_000); await f.service().run(kind); f.setNow(1_780_000_000_000) }
      const second = await f.service().run(kind); assert.equal(second.ok, true, second.error)
      assert.equal(sha(path), before, '原好备份字节必须不变')
      assert.notEqual(second.relativePath, first.relativePath)
      assert.match(second.relativePath!, /-2\.db$/)
      if (kind === 'automatic') {
        assert.equal(second.check?.ok, false)
        assert.equal(f.service().latestCheckedBackup()?.relativePath, first.relativePath)
        const record = f.records().automaticChecks[0]
        assert.equal(record.fileName, basename(path)); assert.equal(record.sha256, before)
      }
    } finally { f.close() }
  })
}

test('r2 R-S01 不可信记录与重复序号仍不覆盖已有备份，恢复记录后查询原好备份', async () => {
  const f = fixture()
  try {
    const good = await f.service().run('automatic'), trusted = f.records()
    const path = join(f.dir, good.relativePath!), before = sha(path)
    f.db.run("UPDATE items SET due_at='2099-02-31'")
    f.db.run("UPDATE meta SET v='{broken' WHERE k='backup_status_v1'")
    for (const suffix of [2, 3]) {
      const result = await f.service().run('automatic')
      assert.equal(result.ok, true); assert.ok(result.warnings?.length)
      assert.equal(sha(path), before); assert.match(result.relativePath!, new RegExp(`-${suffix}\\.db$`))
    }
    f.save(trusted)
    assert.equal(f.service().latestCheckedBackup()?.relativePath, good.relativePath)
  } finally { f.close() }
})

for (const mode of ['文件同大小同mtime篡改', '摘要失配', '文件名失配', '旧记录无摘要']) {
  test(`r2 R-S01 查询遇到${mode}跳过最新记录并回退，无可信文件则返回空`, async () => {
    const f = fixture()
    try {
      const first = await f.service().run('automatic')
      f.setNow(1_780_000_000_001)
      const second = await f.service().run('automatic'), path = join(f.dir, second.relativePath!)
      const value = f.records(), newest = value.automaticChecks[1]
      if (mode === '文件同大小同mtime篡改') {
        const st = statSync(path), bytes = readFileSync(path); bytes[bytes.length - 1] ^= 1
        writeFileSync(path, bytes); utimesSync(path, st.atime, st.mtime)
        assert.equal(statSync(path).size, st.size)
      } else if (mode === '摘要失配') newest.sha256 = '0'.repeat(64)
      else if (mode === '文件名失配') newest.fileName = 'other.db'
      else if (mode === '旧记录无摘要') { delete newest.sha256; delete newest.fileName }
      f.save(value)
      assert.equal(f.service().latestCheckedBackup()?.relativePath, first.relativePath)
      rmSync(path)
      assert.equal(f.service().latestCheckedBackup()?.relativePath, first.relativePath)
      rmSync(join(f.dir, first.relativePath!))
      assert.equal(f.service().latestCheckedBackup(), null)
    } finally { f.close() }
  })
}

test('r2 R-S01 link与COPYFILE_EXCL竞争目标都保留原字节，退路无竞争时正常发布', async () => {
  const f = fixture(), originalLink = fsp.link, originalCopy = fsp.copyFile
  const raced: string[] = []
  let calls = 0
  try {
    fsp.link = async (source, target) => {
      calls++
      if (calls === 1) { writeFileSync(target, 'LINK RACE'); raced.push(String(target)); return originalLink(source, target) }
      throw Object.assign(new Error('不支持硬链接'), { code: 'EXDEV' })
    }
    fsp.copyFile = async (source, target, flags) => {
      if (calls === 2) { writeFileSync(target, 'COPY RACE'); raced.push(String(target)) }
      return originalCopy(source, target, flags)
    }
    syncBuiltinESMExports()
    const result = await f.service().run('automatic')
    assert.equal(result.ok, true, result.error)
    assert.match(result.relativePath!, /-3\.db$/)
    assert.equal(readFileSync(raced[0], 'utf8'), 'LINK RACE')
    assert.equal(readFileSync(raced[1], 'utf8'), 'COPY RACE')
    assert.equal(f.records().automaticChecks[0].sha256, sha(join(f.dir, result.relativePath!)))
    assert.equal(f.service().latestCheckedBackup()?.relativePath, result.relativePath)
    assert.ok(readdirSync(join(f.dir, '备份', '自动')).every(name => name.endsWith('.db')))
  } finally { fsp.link = originalLink; fsp.copyFile = originalCopy; syncBuiltinESMExports(); f.close() }
})

test('r2 R-S01 带序号备份参与轮换并保护原好备份', async () => {
  const f = fixture()
  try {
    const good = await f.service().run('automatic'), path = join(f.dir, good.relativePath!), before = sha(path)
    f.db.run("UPDATE items SET due_at='2099-02-31'")
    for (let i = 0; i < 16; i++) assert.equal((await f.service().run('automatic')).ok, true)
    assert.ok(existsSync(path)); assert.equal(sha(path), before)
    assert.equal(f.service().latestCheckedBackup()?.relativePath, good.relativePath)
    assert.ok(readdirSync(join(f.dir, '备份', '自动')).filter(n => n.endsWith('.db')).length <= 15)
  } finally { f.close() }
})

test('r2 L01 第二段接口明确检查和导出的时点与界面措辞限制', () => {
  const text = readFileSync(new URL('../../docs/history/p4/1.4.3/1.4.3-C-数据完整性-说明.md', import.meta.url), 'utf8')
  const interfaces = text.split('## 第二段接入接口清单')[1].split('## r1 返工')[0]
  assert.match(interfaces, /打开那一刻已落盘/)
  assert.match(interfaces, /期间新写入可能不在本次结果/)
  assert.match(interfaces, /不得.*当前数据完全无误/)
})
