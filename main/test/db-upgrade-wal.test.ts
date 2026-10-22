// @vitest-environment node
import { afterEach, expect, test, vi } from 'vitest'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { testTempDir } from './temp-dir.ts'
import { makeCrashedWalFixture, startWalProcess, killWalProcess, walProcessCommand, WAL_IDS } from '../../core/test/wal-fixture.ts'
import { openDb } from '../../core/src/db.ts'
import { openAppDb } from '../../core/src/open-app-db.ts'
import { describeOpenFailure } from '../src/startup-failure.ts'
import { readStartupDatabaseUpgradeBlock } from '../src/db-upgrade-block.ts'
import { canUpgradeDatabase, createDatabaseUpgrade } from '../src/db-upgrade.ts'
import { migrateV1ToV2 } from '../../core/migrate/v1-to-v2.ts'
import { migrateV2File } from '../../core/migrate/v2-to-v3.ts'
import { migrateV3File } from '../../core/migrate/v3-to-v4.ts'

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }) })
async function fixture(version: 1 | 2 | 3 = 3) {
  const dir = testTempDir(join(tmpdir(), 'wal-upgrade-')); dirs.push(dir)
  const path = join(dir, '数据 # %25.db')
  await makeCrashedWalFixture(path, version)
  return { dir, path }
}
function hashes(path: string) {
  return Object.fromEntries(['', '-wal', '-shm', '-journal'].map(s => [s, existsSync(path + s)
    ? createHash('sha256').update(readFileSync(path + s)).digest('hex') : null]))
}
function walRows(path: string, immutable = true) {
  const db = openDb(path, { immutable, readonly: !immutable })
  try { return { rows: db.all<{ id: string; text: string }>("SELECT id,text FROM items WHERE id LIKE 'wal-only-%' ORDER BY id"),
    meta: db.get("SELECT v FROM meta WHERE k='wal_only_meta'") } } finally { db.close() }
}

test.each([1, 2, 3] as const)('v%s 异常退出 WAL 独有数据：真实启动判断、升级、三件套逐字备份可还原', async version => {
  const { dir, path } = await fixture(version), before = hashes(path)
  expect(existsSync(path + '-wal')).toBe(true)
  expect(walRows(path).rows).toEqual([])
  let failure: unknown
  try { openAppDb(path, '').db.close() } catch (error) { failure = error }
  const view = describeOpenFailure(failure)
  const status = { ok: false, migration: view.migration, upgradeBlocked: readStartupDatabaseUpgradeBlock(path) }
  expect(canUpgradeDatabase(status)).toBe(true)
  // WAL 索引可能被只读探针重建；主文件和 WAL 不得变化。
  expect(hashes(path)['']).toBe(before['']); expect(hashes(path)['-wal']).toBe(before['-wal'])
  const originals = hashes(path)
  const result = await createDatabaseUpgrade(path, { canUpgrade: () => canUpgradeDatabase(status) })()
  expect(result.ok, result.message).toBe(true)
  expect(result.schemaVersion).toBe(6)
  const after = walRows(path)
  expect(after.rows.map(row => row.id)).toEqual(WAL_IDS)
  expect(after.meta).toEqual({ v: '最近几天的修改' })
  for (const suffix of ['-wal', '-shm', '-journal']) expect(existsSync(path + suffix)).toBe(false)
  const group = result.backupPaths.find(p => p.endsWith('合并日志前'))!
  expect(group).toBeTruthy()
  const restoredDir = join(dir, 'restore'); mkdirSync(restoredDir)
  const restored = join(restoredDir, 'restored.db')
  for (const name of readdirSync(group)) {
    const suffix = name.slice('数据 # %25.db'.length)
    expect(createHash('sha256').update(readFileSync(join(group, name))).digest('hex')).toBe(originals[suffix])
    copyFileSync(join(group, name), restored + suffix)
  }
  expect(walRows(restored, false)).toEqual(after)
  const report = readFileSync(result.reportPath!, 'utf8')
  expect(report).toContain('日志合并：完成')
  expect(report).toContain(group)
  expect(report).toMatch(/检查点.*"busy":0/)
  expect(report).toContain('合并前行数：')
  expect(report).toContain('合并后行数：')
}, 20000)

test.each(['read', 'write', 'idle'] as const)('%s 事务/连接占用时拒绝，主库、WAL、SHM 所有字节不变', async mode => {
  const { path } = await fixture()
  const child = await startWalProcess(path, mode)
  try {
    const before = hashes(path)
    // Windows 写事务锁住 SHM 字节，ReadFile 也被拒。分别在 BEGIN 前和 ROLLBACK 后读取完整哈希，连接始终不关。
    if (mode === 'write') await walProcessCommand(child, 'write')
    const result = await createDatabaseUpgrade(path, { canUpgrade: () => true })()
    expect(result.ok).toBe(false)
    expect(result.message).toContain('请完全退出闪记')
    expect(result.message).not.toContain('database is locked')
    expect(result.backupPaths).toEqual([])
    if (mode === 'write') await walProcessCommand(child, 'rollback')
    expect(hashes(path)).toEqual(before)
  } finally { await killWalProcess(child) }
})

test('合并前备份核验失败时不因 close 自动合并，所有原文件字节不变', async () => {
  const { path } = await fixture(), before = hashes(path)
  const result = await createDatabaseUpgrade(path, { canUpgrade: () => true,
    sidecarHooks: { afterBackup: () => { throw new Error('注入备份核验失败') } } })()
  expect(result.ok).toBe(false)
  expect(result.message).toContain('数据未改动')
  expect(hashes(path)).toEqual(before)
})

test('合并后行数不符：停止迁移，保留三件套、报告和持久阻止标记', async () => {
  const { path } = await fixture(), migrateV3 = vi.fn()
  const run = createDatabaseUpgrade(path, { canUpgrade: () => true, migrateV3,
    sidecarHooks: { afterCounts: counts => ({ ...counts, items: -1 }) } })
  const result = await run()
  expect(result.ok).toBe(false)
  expect(result.message).toContain('行数不符')
  expect(result.message).not.toContain('数据未改动')
  expect(result.blocked).toBeTruthy()
  expect(migrateV3).not.toHaveBeenCalled()
  expect(existsSync(result.backupPaths[0]!)).toBe(true)
  expect(readFileSync(result.reportPath!, 'utf8')).toContain(result.backupPaths[0])
  expect(walRows(path).rows.map(row => row.id)).toEqual(WAL_IDS)
  expect(readStartupDatabaseUpgradeBlock(path)).toBeDefined()
  expect(readStartupDatabaseUpgradeBlock(path)!.message).toContain('尚未开始结构升级')
  expect(result.message).not.toContain('重新打开再试')
  expect(await run()).toBe(result)
})

test.each([1, 2, 3] as const)('v%s 命令行迁移仍拒绝真实 WAL，提示用应用内备份并升级且字节不变', async version => {
  const { path } = await fixture(version), before = hashes(path), lines: string[] = []
  if (version === 1) {
    const result = await migrateV1ToV2(path, { log: line => lines.push(line) })
    expect(result.exitCode).toBe(1)
  } else {
    try { await (version === 2 ? migrateV2File : migrateV3File)(path, path + '.backup') }
    catch (error) { lines.push(String(error)) }
  }
  expect(lines.join('\n')).toContain('请用软件里的「备份并升级」，它会先安全合并临时文件')
  expect(hashes(path)).toEqual(before)
})

test('SQLite 正常留下的零长度 WAL 也能备份后合并并升级', async () => {
  const dir = testTempDir(join(tmpdir(), 'empty-wal-upgrade-')); dirs.push(dir)
  const path = join(dir, 'data.db'), db = openDb(path)
  db.exec(readFileSync(new URL('../../core/schema/003-frozen-v3.sql', import.meta.url), 'utf8'))
  db.close()
  writeFileSync(path + '-wal', '')
  const result = await createDatabaseUpgrade(path, { canUpgrade: () => true })()
  expect(result.ok, result.message).toBe(true)
  expect(result.schemaVersion).toBe(6)
  expect(existsSync(path + '-wal')).toBe(false)
  expect(readFileSync(join(result.backupPaths[0]!, 'data.db-wal'))).toHaveLength(0)
})

test('场景 E：真实 WAL 与零长度 journal 共存，由 SQLite 清理后升级，不写永久标记', async () => {
  const { path } = await fixture()
  writeFileSync(path + '-journal', '')
  const before = hashes(path)
  const result = await createDatabaseUpgrade(path, { canUpgrade: () => true })()
  expect(result.ok, result.message).toBe(true)
  expect(walRows(path).rows.map(row => row.id)).toEqual(WAL_IDS)
  expect(readStartupDatabaseUpgradeBlock(path)).toBeUndefined()
  expect(readFileSync(join(result.backupPaths[0]!, '数据 # %25.db-journal'))).toHaveLength(0)
  expect(createHash('sha256').update(readFileSync(join(result.backupPaths[0]!, '数据 # %25.db-wal'))).digest('hex')).toBe(before['-wal'])
  expect(readFileSync(result.reportPath!, 'utf8')).toMatch(/合并前 WAL 大小：\d+ 字节/)
})

test('只有 SHM 没有 WAL：排他锁内备份索引，清理后安全升级', async () => {
  const dir = testTempDir(join(tmpdir(), 'shm-only-upgrade-')); dirs.push(dir)
  const path = join(dir, 'data.db'), db = openDb(path)
  db.exec(readFileSync(new URL('../../core/schema/003-frozen-v3.sql', import.meta.url), 'utf8'))
  db.close()
  writeFileSync(path + '-shm', Buffer.alloc(32768, 42))
  const result = await createDatabaseUpgrade(path, { canUpgrade: () => true })()
  expect(result.ok, result.message).toBe(true)
  expect(readFileSync(join(result.backupPaths[0]!, 'data.db-shm'))).toEqual(Buffer.alloc(32768, 42))
})

test.each(['journal', 'wal'])('异常 %s 在改库前拒绝，给出保留现场和维护者出路', async kind => {
  const { path } = await fixture()
  writeFileSync(path + (kind === 'journal' ? '-journal' : '-wal'), 'invalid')
  const before = hashes(path)
  const result = await createDatabaseUpgrade(path, { canUpgrade: () => true })()
  expect(result.ok).toBe(false)
  expect(hashes(path)).toEqual(before)
  expect(result.message).toContain('维护者')
  expect(result.message).toContain('尚未创建')
  expect(result.message).not.toContain('重新打开再试')
  expect(result.failureReason).toBe('SIDECAR_NEEDS_REVIEW')
  expect(result.reportPath).toBeTruthy()
  expect(result.blocked).toBeUndefined()
})

test('检查点后清理暂时失败可以重试，不写持久标记，报告保留原始诊断', async () => {
  const { path } = await fixture()
  const result = await createDatabaseUpgrade(path, { canUpgrade: () => true,
    sidecarHooks: { afterCheckpoint: () => { throw new Error('temporary cleanup failure') } } })()
  expect(result.ok).toBe(false)
  expect(result.failureReason).toBe('SIDECAR_RETRYABLE')
  expect(result.blocked).toBeUndefined()
  expect(readStartupDatabaseUpgradeBlock(path)).toBeUndefined()
  expect(result.message).toContain('可重试')
  expect(result.message).toContain(result.backupPaths[0])
  expect(result.message).not.toContain('temporary cleanup failure')
  expect((await createDatabaseUpgrade(path, { canUpgrade: () => true })()).ok).toBe(true)
})

test('合并后另一真实连接插入，版本未知仍给出可重试原因；同一入口重试保留 WAL 数据', async () => {
  const { path } = await fixture()
  let other: ReturnType<typeof openDb> | undefined
  let first = true
  const run = createDatabaseUpgrade(path, { canUpgrade: () => true,
    sidecarHooks: { afterCheckpoint: () => {
      if (!first) return
      first = false
      other = openDb(path)
      other.get('SELECT count(*) FROM items')
    } } })
  try {
    const result = await run()
    expect(result.ok).toBe(false)
    expect(result.schemaVersion).toBeNull()
    expect(result.failureReason).toBe('SIDECAR_RETRYABLE')
    expect(result.blocked).toBeUndefined()
    expect(readStartupDatabaseUpgradeBlock(path)).toBeUndefined()
    expect(result.message).toContain('可重试')
    expect(result.message).toContain(result.backupPaths[0])
    expect(readFileSync(result.reportPath!, 'utf8')).toContain(result.message)
  } finally { other?.close() }
  const retried = await run()
  expect(retried.ok, retried.message).toBe(true)
  expect(retried.failureReason).toBeUndefined()
  expect(walRows(path).rows.map(row => row.id)).toEqual(WAL_IDS)
})

test('检查点后再出现零长度残留：干净开关库清理，重新核验主文件后继续升级', async () => {
  const { path } = await fixture()
  const result = await createDatabaseUpgrade(path, { canUpgrade: () => true,
    sidecarHooks: { afterCheckpoint: () => { for (const suffix of ['-wal', '-shm', '-journal']) writeFileSync(path + suffix, '') } } })()
  expect(result.ok, result.message).toBe(true)
  expect(readStartupDatabaseUpgradeBlock(path)).toBeUndefined()
  expect(walRows(path).rows.map(row => row.id)).toEqual(WAL_IDS)
  expect(readFileSync(result.reportPath!, 'utf8')).toContain('清理检查点：')
})

test('检查点后出现非空未知残留：保留所有字节、允许重试，不再次打开或写持久标记', async () => {
  const { path } = await fixture()
  let mergedHash = ''
  const result = await createDatabaseUpgrade(path, { canUpgrade: () => true,
    sidecarHooks: { afterCheckpoint: () => {
      mergedHash = createHash('sha256').update(readFileSync(path)).digest('hex')
      writeFileSync(path + '-journal', 'unknown-after-checkpoint')
    } } })()
  expect(result.ok).toBe(false)
  expect(result.blocked).toBeUndefined()
  expect(result.message).toContain('可重试')
  expect(result.failureReason).toBe('SIDECAR_RETRYABLE')
  expect(readStartupDatabaseUpgradeBlock(path)).toBeUndefined()
  expect(createHash('sha256').update(readFileSync(path)).digest('hex')).toBe(mergedHash)
  expect(readFileSync(path + '-journal', 'utf8')).toBe('unknown-after-checkpoint')
})

test('工作进程清除继承的 NODE_OPTIONS，不被父环境加载钩子阻止', async () => {
  const { path } = await fixture()
  const previous = process.env.NODE_OPTIONS
  try {
    process.env.NODE_OPTIONS = '--require=definitely-missing-wal-hook'
    const result = await createDatabaseUpgrade(path, { canUpgrade: () => true })()
    expect(result.ok, result.message).toBe(true)
  } finally {
    if (previous === undefined) delete process.env.NODE_OPTIONS
    else process.env.NODE_OPTIONS = previous
  }
})
