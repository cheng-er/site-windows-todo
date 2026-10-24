// @vitest-environment node
import { testTempDir as mkdtempSync } from './temp-dir.ts'
import { afterEach, expect, test, vi } from 'vitest'
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { openDb } from '../../core/src/db.ts'
import { openAppDb, NotAppDatabaseError, SchemaVersionError, EXPECTED_SCHEMA_VERSION } from '../../core/src/open-app-db.ts'
import { V2_SCHEMA } from '../../core/test/v1-db.ts'
import { readDatabaseUpgradeBlock, readStartupDatabaseUpgradeBlock, writeDatabaseUpgradeBlock } from '../src/db-upgrade-block.ts'

const initSql = readFileSync(new URL('../../core/schema/001-init.sql', import.meta.url), 'utf8')
const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
    expect(existsSync(dir)).toBe(false)
  }
})
function fixture(version?: number) {
  const dir = mkdtempSync(join(tmpdir(), 'p141-startup-'))
  dirs.push(dir)
  const path = join(dir, 'data.db'), marker = join(dir, 'db-upgrade-blocked.json')
  if (version !== undefined) {
    const db = openDb(path)
    try { db.exec(version === EXPECTED_SCHEMA_VERSION ? initSql : V2_SCHEMA); db.run("UPDATE meta SET v=? WHERE k='schema_version'", String(version)) }
    finally { db.close() }
  }
  return { dir, path, marker }
}
function matchingMarker(path: string, version: number) {
  writeDatabaseUpgradeBlock(path, { ok: false, schemaVersion: version, completedVersion: 1, failedStep: '1→2',
    message: 'verify-failed', backupPaths: ['v1-backup.db'], reportPath: 'upgrade.log' }, 'v1-backup.db')
}

test.each(['损坏', '匹配哈希'])('r2 v6（本版）+ %s旧标记正常打开，跳过标记读取和整库哈希', kind => {
  const { dir, path, marker } = fixture(EXPECTED_SCHEMA_VERSION)
  if (kind === '损坏') writeFileSync(marker, '{broken')
  else matchingMarker(path, 2)
  const bytes = readFileSync(path), markerBytes = readFileSync(marker), readBlock = vi.fn(readDatabaseUpgradeBlock)
  expect(readStartupDatabaseUpgradeBlock(path, readBlock)).toBeUndefined()
  expect(readBlock).not.toHaveBeenCalled() // 不进入标记读取函数，就不会读取标记或计算 SHA256。
  expect(readFileSync(path)).toEqual(bytes)
  expect(readdirSync(dir).filter(f => /-(wal|shm|journal)$/.test(f))).toEqual([])
  const opened = openAppDb(path, initSql)
  try { expect(opened.schemaVersion).toBe(EXPECTED_SCHEMA_VERSION); expect(opened.fresh).toBe(false) }
  finally { opened.db.close() }
  expect(readFileSync(marker)).toEqual(markerBytes)
})

test.each(['损坏', '匹配哈希'])('r2 v2 + %s标记仍阻止，原库和标记不变', kind => {
  const { path, marker } = fixture(2)
  if (kind === '损坏') writeFileSync(marker, '{}')
  else matchingMarker(path, 2)
  const bytes = readFileSync(path), markerBytes = readFileSync(marker), readBlock = vi.fn(readDatabaseUpgradeBlock)
  expect(readStartupDatabaseUpgradeBlock(path, readBlock)).toMatchObject({ message: expect.stringContaining('请从备份恢复，或打开诊断报告查看详情') })
  expect(readBlock).toHaveBeenCalledExactlyOnceWith(path)
  expect(readFileSync(path)).toEqual(bytes)
  expect(readFileSync(marker)).toEqual(markerBytes)
})

test('r2 无 data.db：不读坏标记、不创建探针文件，openAppDb 照常新建', () => {
  const { path, marker } = fixture()
  writeFileSync(marker, '{broken')
  const readBlock = vi.fn(readDatabaseUpgradeBlock)
  expect(readStartupDatabaseUpgradeBlock(path, readBlock)).toBeUndefined()
  expect(readBlock).not.toHaveBeenCalled()
  expect(existsSync(path)).toBe(false)
  const opened = openAppDb(path, initSql)
  try { expect(opened.fresh).toBe(true); expect(opened.schemaVersion).toBe(EXPECTED_SCHEMA_VERSION) }
  finally { opened.db.close() }
})

test('r2 外部有表库缺 items 时跳过损坏标记；身份闸拒开、文件不变', () => {
  const { path, marker } = fixture()
  const empty = openDb(path)
  empty.exec('CREATE TABLE external(id TEXT)')
  empty.close()
  writeFileSync(marker, '{broken')
  const readBlock = vi.fn(readDatabaseUpgradeBlock), bytes = readFileSync(path)
  expect(readStartupDatabaseUpgradeBlock(path, readBlock)).toBeUndefined()
  expect(readBlock).not.toHaveBeenCalled()
  expect(readFileSync(path)).toEqual(bytes)
  /* r4：只要有任何表，缺必需表仍拒开；零表库另由备份恢复回归覆盖。 */
  expect(() => openAppDb(path, initSql)).toThrow(NotAppDatabaseError)
  expect(readFileSync(path)).toEqual(bytes)
  expect(readdirSync(join(path, '..')).filter(f => /-(wal|shm|journal)$/.test(f))).toEqual([])
})

test('r2 比本版新的库跳过标记，仍由 openAppDb 报版本错误', () => {
  const { path, marker } = fixture(EXPECTED_SCHEMA_VERSION + 1)
  writeFileSync(marker, '{broken')
  const readBlock = vi.fn(readDatabaseUpgradeBlock)
  expect(readStartupDatabaseUpgradeBlock(path, readBlock)).toBeUndefined()
  expect(readBlock).not.toHaveBeenCalled()
  expect(() => openAppDb(path, initSql)).toThrow(SchemaVersionError)
})

test('r2 探针读不出版本且没有标记：不引入新错误，正常开库仍报原始错误', () => {
  const { path } = fixture()
  writeFileSync(path, 'not a sqlite database')
  const bytes = readFileSync(path), readBlock = vi.fn(readDatabaseUpgradeBlock)
  expect(readStartupDatabaseUpgradeBlock(path, readBlock)).toBeUndefined()
  expect(readBlock).toHaveBeenCalledExactlyOnceWith(path)
  expect(readFileSync(path)).toEqual(bytes)
  // 原有 openAppDb 的损坏库异常路径可能持有句柄；用子进程验证后释放，保证临时库可清理。
  const opened = spawnSync(process.execPath, ['--input-type=module', '-e',
    `import { openAppDb } from ${JSON.stringify(new URL('../../core/src/open-app-db.ts', import.meta.url).href)};
     try { openAppDb(process.argv[1], '') } catch (e) { console.log(e.message) }`, path], { encoding: 'utf8', timeout: 10000 })
  expect(opened.status).toBe(0)
  expect(opened.stdout).toMatch(/not a database/)
})

test('r2 版本读不出且标记损坏时保持保守阻止', () => {
  const { path, marker } = fixture(2)
  const db = openDb(path)
  try { db.exec('DROP TABLE meta') } finally { db.close() }
  writeFileSync(marker, '{broken')
  expect(readStartupDatabaseUpgradeBlock(path)).toBeDefined()
})

test('r2 WAL 中为 v6（本版）、主库仍是 v2：immutable 看到 v2 后继续标记检查，不改伴随文件', () => {
  const { dir, path, marker } = fixture(2)
  const live = openDb(path)
  try {
    live.run("UPDATE meta SET v=? WHERE k='schema_version'", String(EXPECTED_SCHEMA_VERSION))
    expect(existsSync(path + '-wal')).toBe(true)
    writeFileSync(marker, '{broken')
    const before = Object.fromEntries(readdirSync(dir).map(name => [name, readFileSync(join(dir, name))]))
    const readBlock = vi.fn(readDatabaseUpgradeBlock)
    expect(readStartupDatabaseUpgradeBlock(path, readBlock)).toBeDefined()
    expect(readBlock).toHaveBeenCalledExactlyOnceWith(path)
    expect(Object.fromEntries(readdirSync(dir).map(name => [name, readFileSync(join(dir, name))]))).toEqual(before)
  } finally { live.close() }
})
