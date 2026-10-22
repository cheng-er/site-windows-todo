// @vitest-environment node
import { testTempDir as mkdtempSync } from './temp-dir.ts'
import { afterEach, expect, test, vi } from 'vitest'
import { copyFileSync, existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { createDatabaseUpgrade, canUpgradeDatabase, upgradeAndRelaunch } from '../src/db-upgrade.ts'
import { openDb } from '../../core/src/db.ts'
import { openAppDb, SchemaVersionError } from '../../core/src/open-app-db.ts'
import { makeV1Db, V2_SCHEMA } from '../../core/test/v1-db.ts'

const V4_SCHEMA = readFileSync(new URL('../../core/schema/004-frozen-v4.sql', import.meta.url), 'utf8')
const V5_SCHEMA = readFileSync(new URL('../../core/schema/005-frozen-v5.sql', import.meta.url), 'utf8')
const V3_SCHEMA = readFileSync(new URL('../../core/schema/003-frozen-v3.sql', import.meta.url), 'utf8')
import { V1_ITEM_COLUMNS } from '../../core/migrate/v1-to-v2.ts'
import { readDatabaseUpgradeBlock, writeDatabaseUpgradeBlock } from '../src/db-upgrade-block.ts'
import { readStartupDatabaseUpgradeBlock } from '../src/db-upgrade-block.ts'
import { describeOpenFailure } from '../src/startup-failure.ts'
import { EXPECTED_SCHEMA_VERSION } from '../../core/src/open-app-db.ts'
import { migrateV4File } from '../../core/migrate/v4-to-v5.ts'
import { migrateV5File } from '../../core/migrate/v5-to-v6.ts'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
    expect(existsSync(dir)).toBe(false)
  }
})
function fixture(version: 1 | 2 | 3 | 4 | 5) {
  const dir = mkdtempSync(join(tmpdir(), 'p141-upgrade-'))
  dirs.push(dir)
  const path = join(dir, '数据 # %25.db')
  if (version === 1) makeV1Db(path)
  else {
    const db = openDb(path)
    try {
      db.exec(version === 5 ? V5_SCHEMA : version === 4 ? V4_SCHEMA : version === 3 ? V3_SCHEMA : V2_SCHEMA)
      db.run(`INSERT INTO items(id,canonical_type,canonical_status,text,business_date,created_at_ms,updated_at_ms,status_updated_at_ms,domain)
        VALUES ('daily','WORK_TASK','OPEN',?,'2026-10-06',1,2,3,'daily')`, '中文\u0000完整文本')
    } finally { db.close() }
  }
  return { dir, path }
}
function inspect(path: string, columns: readonly string[] = V1_ITEM_COLUMNS) {
  const db = openDb(path, { immutable: true })
  try {
    return { version: Number(db.get<{ v: string }>("SELECT v FROM meta WHERE k='schema_version'")!.v),
      rows: db.all(`SELECT ${columns.join(',')} FROM items ORDER BY id`) }
  } finally { db.close() }
}
function files(dir: string) {
  return Object.fromEntries(readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(f => f.isFile()).map(f => [join(f.parentPath, f.name), readFileSync(join(f.parentPath, f.name))]))
}

test.each([4, 5] as const)('原本 v%s 新增表事务失败：旧版不变、备份保留、可重试，状态文案与旧步骤一致', async from => {
  const {path}=fixture(from), before=inspect(path)
  const real=from===4?migrateV4File:migrateV5File
  const options=from===4?{migrateV4:async(source:string,target:string)=>{
    const db=openDb(source);try {db.exec("CREATE TRIGGER fail AFTER UPDATE OF v ON meta WHEN NEW.v='5' BEGIN SELECT RAISE(ABORT,'注入第四步故障'); END")}finally{db.close()}
    return migrateV4File(source,target)
  }}:{migrateV5:async(source:string,target:string)=>{
    const db=openDb(source);try {db.exec("CREATE TRIGGER fail AFTER UPDATE OF v ON meta WHEN NEW.v='6' BEGIN SELECT RAISE(ABORT,'注入第五步故障'); END")}finally{db.close()}
    return migrateV5File(source,target)
  }}
  const result=await createDatabaseUpgrade(path,{canUpgrade:()=>true,...options})()
  expect(result).toMatchObject({ok:false,schemaVersion:from,completedVersion:from,failedStep:`${from}→${from+1}`})
  expect(result.message).toContain(`数据库仍为第 ${from} 版，数据未改动；可再次点按钮重试`)
  expect(result.backupPaths).toHaveLength(1)
  expect(result.message).toContain(result.backupPaths[0])
  expect(inspect(path)).toEqual(before)
  const db=openDb(path);try{db.exec('DROP TRIGGER fail')}finally{db.close()}
  const retried=await createDatabaseUpgrade(path,{canUpgrade:()=>true,...(from===4?{migrateV4:real as typeof migrateV4File}:{migrateV5:real as typeof migrateV5File})})()
  expect(retried).toMatchObject({ok:true,schemaVersion:6})
})

test.each([4,5] as const)('第 %s 版迁移提交后异常：持久阻止标记保留新版本、备份和恢复信息',async from=>{
  const {path}=fixture(from)
  const options=from===4?{migrateV4:async(source:string,target:string)=>{await migrateV4File(source,target);throw new Error('提交后异常')}}
    :{migrateV5:async(source:string,target:string)=>{await migrateV5File(source,target);throw new Error('提交后异常')}}
  const run=createDatabaseUpgrade(path,{canUpgrade:()=>true,...options}), result=await run()
  expect(result).toMatchObject({ok:false,schemaVersion:from+1,completedVersion:from,failedStep:`${from}→${from+1}`})
  expect(result.blocked?.backupPaths).toHaveLength(1)
  expect(result.blocked?.message).toContain('必要时从备份恢复')
  expect(await run()).toBe(result)
  expect(readDatabaseUpgradeBlock(path)).toMatchObject({schemaVersion:from+1,backupPaths:result.backupPaths,reportPath:result.reportPath})
})

test.each([1, 2, 3, 4, 5] as const)('v%s 一键升级到 v6：逐级备份、每条业务行均保留、新列为 0，openAppDb 可打开', async version => {
  const columns = version >= 2 ? [...V1_ITEM_COLUMNS, 'domain'] : V1_ITEM_COLUMNS
  const { dir, path } = fixture(version), before = inspect(path, columns)
  const run = createDatabaseUpgrade(path, { canUpgrade: () => true, frozenV2Sql: V2_SCHEMA })
  const result = await run()
  expect(result).toMatchObject({ ok: true, schemaVersion: 6, completedVersion: 6, failedStep: null })
  expect(inspect(path, columns)).toEqual({ version: 6, rows: before.rows })
  expect(inspect(path, ['manual_urgent']).rows.every(r => (r as { manual_urgent: number }).manual_urgent === 0)).toBe(true)
  expect(result.backupPaths).toHaveLength(6 - version)
  for (const [i, backup] of result.backupPaths.entries()) {
    expect(existsSync(backup)).toBe(true)
    expect(inspect(backup, columns)).toEqual({ version: version + i, rows: before.rows })
  }
  if (version === 1) expect(dirname(result.backupPaths[0]!)).toBe(join(dir, '备份', '迁移前'))
  expect(result.backupPaths.at(-1)).toBe(`${path}.before-v6.db`)
  const report = result.reportPath && readFileSync(result.reportPath, 'utf8')
  if (version <= 2) expect(report).toContain('2 → 3')
  if (version <= 3) expect(report).toContain('3 → 4')
  if (version <= 4) expect(report).toContain('4 → 5')
  expect(report).toContain('5 → 6')
  expect(readdirSync(dir, { recursive: true }).map(String).filter(f => /-(wal|shm|journal)$/.test(f))).toEqual([])
  const opened = openAppDb(path, '')
  expect(opened.schemaVersion).toBe(6)
  opened.db.close()
}, 20000)

test('r3 M1 冻结v2正常关闭→启动拒开found=2→目录及SHA不变→升级v6保留四步备份', async () => {
  const { dir, path } = fixture(2), before = inspect(path, [...V1_ITEM_COLUMNS, 'domain'])
  const names = readdirSync(dir), hash = createHash('sha256').update(readFileSync(path)).digest('hex')
  expect(names).toHaveLength(1)
  expect(() => openAppDb(path, '').db.close()).toThrow(SchemaVersionError)
  try { openAppDb(path, '').db.close() } catch (error) { expect(error).toMatchObject({ found: 2 }) }
  expect(createHash('sha256').update(readFileSync(path)).digest('hex')).toBe(hash)
  expect(readdirSync(dir)).toEqual(names)
  const result = await createDatabaseUpgrade(path, { canUpgrade: () => true })()
  expect(result).toMatchObject({ ok: true, schemaVersion: 6, completedVersion: 6 })
  expect(result.backupPaths).toHaveLength(4)
  for (const backup of result.backupPaths) expect(existsSync(backup)).toBe(true)
  expect(inspect(result.backupPaths[0]!, [...V1_ITEM_COLUMNS, 'domain'])).toEqual(before)
  expect(inspect(result.backupPaths[1]!, [...V1_ITEM_COLUMNS, 'domain'])).toEqual({ version: 3, rows: before.rows })
  expect(inspect(path, [...V1_ITEM_COLUMNS, 'domain'])).toEqual({ version: 6, rows: before.rows })
})

/* 1.5.1：上面几条都把 canUpgrade 写死成 true，跳过了启动时「能不能升级」的判断。
 * 1.5.0 就漏在这一段：describeOpenFailure 只认第 1、2 版，第 3 版库拒开页没有「备份并升级」。
 * 这里从真实的库文件出发，走主进程同一串判断：openAppDb 拒开 → describeOpenFailure →
 * readStartupDatabaseUpgradeBlock → canUpgradeDatabase，再用这个判断结果去升级。 */
test.each([1, 2, 3, 4, 5] as const)('1.5.1：v%s 库启动拒开后拒开页可「备份并升级」，按启动判断升到本版', async version => {
  const { path } = fixture(version)
  let failure: unknown
  try { openAppDb(path, '').db.close() } catch (error) { failure = error }
  expect(failure).toBeInstanceOf(SchemaVersionError)
  const view = describeOpenFailure(failure)
  expect(view.migration).toMatchObject({ found: version, expected: EXPECTED_SCHEMA_VERSION })
  const upgradeBlocked = readStartupDatabaseUpgradeBlock(path)
  expect(upgradeBlocked).toBeUndefined()
  const status = { ok: false, migration: view.migration, upgradeBlocked }
  expect(canUpgradeDatabase(status)).toBe(true)
  const result = await createDatabaseUpgrade(path, { canUpgrade: () => canUpgradeDatabase(status), frozenV2Sql: V2_SCHEMA })()
  expect(result).toMatchObject({ ok: true, schemaVersion: EXPECTED_SCHEMA_VERSION, completedVersion: EXPECTED_SCHEMA_VERSION })
  const opened = openAppDb(path, '')
  expect(opened.schemaVersion).toBe(EXPECTED_SCHEMA_VERSION)
  opened.db.close()
}, 20000)

test('备份名冲突：换时间戳新名，已有备份字节不变', async () => {
  const { path } = fixture(2)
  const old = `${path}.before-v3.db`, bytes = Buffer.from('旧备份绝不能覆盖')
  writeFileSync(old, bytes)
  const result = await createDatabaseUpgrade(path, { canUpgrade: () => true })()
  expect(readFileSync(old)).toEqual(bytes)
  expect(result.ok).toBe(true)
  expect(result.backupPaths[0]).toMatch(/\.before-v3-.+\.db$/)
})

test.each(['-wal', '-shm', '-journal'])('伴随文件 %s：损坏日志拒绝且字节不变，孤立索引先备份再升级', async suffix => {
  const { dir, path } = fixture(2)
  writeFileSync(path + suffix, Buffer.from('必须保留现场'))
  const before = files(dir)
  const result = await createDatabaseUpgrade(path, { canUpgrade: () => true })()
  if (suffix === '-shm') {
    expect(result).toMatchObject({ ok: true, schemaVersion: 6 })
    const group = result.backupPaths[0]!
    expect(readFileSync(join(group, basename(path) + '-shm'))).toEqual(before[path + suffix])
    expect(readFileSync(join(group, basename(path)))).toEqual(before[path])
    return
  }
  expect(result).toMatchObject({ ok: false, failedStep: '检查', backupPaths: [] })
  expect(result.message).toContain('维护者')
  expect(result.message).not.toContain('重新打开再试')
  expect(result.message).toContain('没有开始升级，数据未改动')
  for (const [file, bytes] of Object.entries(before)) expect(readFileSync(file)).toEqual(bytes)
  expect(Object.keys(files(dir)).filter(f => f !== result.reportPath)).toEqual(Object.keys(before))
})

test('第二步事务失败：停在 v2、如实报告，可再次点击继续', async () => {
  const { path } = fixture(1), before = inspect(path)
  const real = (await import('../../core/migrate/v2-to-v3.ts')).migrateV2File
  // 已存在的 v3 表会让真实第二步在事务里失败，不改迁移规则。
  const migrateV2 = vi.fn(real).mockImplementationOnce(async (source: string, target: string) => {
    const db = openDb(source)
    try { db.exec('CREATE TABLE sync_v2_rejections (blocked TEXT)') } finally { db.close() }
    return real(source, target)
  })
  const run = createDatabaseUpgrade(path, { canUpgrade: () => true, migrateV2 })
  const result = await run()
  expect(result).toMatchObject({ ok: false, schemaVersion: 2, completedVersion: 2, failedStep: '2→3' })
  expect(result.message).toContain('已升到第 2 版')
  expect(result.message).toContain('再次点按钮继续')
  expect(result.backupPaths).toHaveLength(2)
  expect(inspect(path)).toEqual({ version: 2, rows: before.rows })
  const db = openDb(path)
  try { db.exec('DROP TABLE sync_v2_rejections') } finally { db.close() }
  expect((await run()).ok).toBe(true)
})

test('无 WAL 的结构迁移遇到占用也只显示中文，原始锁错误写入报告', async () => {
  const { path } = fixture(3)
  const result = await createDatabaseUpgrade(path, { canUpgrade: () => true,
    migrateV3: async () => { throw new Error('database is locked') } })()
  expect(result.ok).toBe(false)
  expect(result.message).toContain('被其他程序占用')
  expect(result.message).not.toContain('database is locked')
  expect(readFileSync(result.reportPath!, 'utf8')).toContain('database is locked')
})

test('连点只执行一次，共享结果；成功后再次调用也不重跑', async () => {
  const { path } = fixture(2)
  const real = (await import('../../core/migrate/v2-to-v3.ts')).migrateV2File
  const migrateV2 = vi.fn(real)
  const run = createDatabaseUpgrade(path, { canUpgrade: () => true, migrateV2 })
  const [a, b] = await Promise.all([run(), run()])
  expect(a.ok).toBe(true)
  expect(a).toBe(b)
  expect(await run()).toBe(a)
  expect(migrateV2).toHaveBeenCalledTimes(1)
})

test('found=7、成功态、其他启动失败都不可升级；门禁拒绝不碰库或报告', async () => {
  for (const status of [{ ok: false, migration: { found: 7, expected: 6 } }, { ok: true, migration: { found: 1, expected: 6 } }, { ok: false }]) {
    expect(canUpgradeDatabase(status)).toBe(false)
    const { dir, path } = fixture(2), before = files(dir)
    expect((await createDatabaseUpgrade(path, { canUpgrade: () => canUpgradeDatabase(status) })()).ok).toBe(false)
    expect(files(dir)).toEqual(before)
  }
  const { path } = fixture(2)
  const db = openDb(path)
  try { db.run("UPDATE meta SET v='7' WHERE k='schema_version'") } finally { db.close() }
  const result = await createDatabaseUpgrade(path, { canUpgrade: () => true })()
  expect(result).toMatchObject({ ok: false, schemaVersion: 7, failedStep: '检查', backupPaths: [] })
})

test('第一步事务失败：v1 不变，备份和错误进入报告，不调用第二步', async () => {
  const { path } = fixture(1), before = inspect(path)
  const real = (await import('../../core/migrate/v1-to-v2.ts')).migrateV1ToV2
  const migrateV2 = vi.fn()
  const result = await createDatabaseUpgrade(path, { canUpgrade: () => true, migrateV2,
    migrateV1: (source, options) => real(source, { ...options, hooks: { inTransaction: () => { throw new Error('注入事务故障') } } }),
  })()
  expect(result).toMatchObject({ ok: false, schemaVersion: 1, completedVersion: 1, failedStep: '1→2' })
  expect(inspect(path)).toEqual(before)
  expect(result.backupPaths).toHaveLength(1)
  expect(readFileSync(result.reportPath!, 'utf8')).toContain('注入事务故障')
  expect(migrateV2).not.toHaveBeenCalled()
})

test('第一步提交后对拍异常不能宣称原库仍为 v1，也不能继续第二步', async () => {
  const { dir, path } = fixture(1)
  const real = (await import('../../core/migrate/v1-to-v2.ts')).migrateV1ToV2
  const migrateV2 = vi.fn()
  const run = createDatabaseUpgrade(path, { canUpgrade: () => true, migrateV2,
    migrateV1: (source, options) => real(source, { ...options, hooks: { afterCommit: db => {
      db.prepare("UPDATE items SET text='人为改变' WHERE id=(SELECT id FROM items LIMIT 1)").run()
    } } }),
  })
  const result = await run()
  expect(result).toMatchObject({ ok: false, schemaVersion: 2, completedVersion: 1, failedStep: '1→2' })
  expect(result.message).toContain('数据库当前为第 2 版')
  expect(result.backupPaths).toHaveLength(1)
  expect(migrateV2).not.toHaveBeenCalled()
  expect(await run()).toBe(result)
  expect(result.ok).toBe(false)
  expect(migrateV2).not.toHaveBeenCalled()
  const marker = JSON.parse(readFileSync(join(dir, 'db-upgrade-blocked.json'), 'utf8'))
  expect(marker).toMatchObject({ dbSha256: createHash('sha256').update(readFileSync(path)).digest('hex'),
    schemaVersion: 2, reportPath: result.reportPath, v1BackupPath: result.backupPaths[0] })
  const restarted = createDatabaseUpgrade(path, { canUpgrade: () => true, migrateV2 })
  const blocked = await restarted()
  expect(blocked.ok).toBe(false)
  expect(blocked.message).toContain('请从备份恢复，或打开诊断报告查看详情')
  expect(blocked.backupPaths).toContain(result.backupPaths[0])
  expect(blocked.reportPath).toBe(result.reportPath)
  expect(migrateV2).not.toHaveBeenCalled()
  const bytes = readFileSync(join(dir, 'db-upgrade-blocked.json'))
  copyFileSync(result.backupPaths[0]!, path)
  expect((await createDatabaseUpgrade(path, { canUpgrade: () => true })()).ok).toBe(true)
  expect(readFileSync(join(dir, 'db-upgrade-blocked.json'))).toEqual(bytes)
})

test('损坏的持久标记阻止新实例升级，不改数据、不删除标记', async () => {
  const { dir, path } = fixture(2), migrateV2 = vi.fn()
  writeFileSync(join(dir, 'db-upgrade-blocked.json'), '{broken')
  const before = files(dir)
  const result = await createDatabaseUpgrade(path, { canUpgrade: () => true, migrateV2 })()
  expect(result.ok).toBe(false)
  expect(result.message).toContain('请从备份恢复，或打开诊断报告查看详情')
  expect(migrateV2).not.toHaveBeenCalled()
  expect(files(dir)).toEqual(before)
})

test('I1 已有持久标记用新名写入，不覆盖；哈希匹配时恢复信息可读取', () => {
  const { dir, path } = fixture(2)
  const result = { ok: false, schemaVersion: 2, completedVersion: 1, failedStep: '1→2' as const,
    message: '核验失败', backupPaths: [join(dir, 'v1.db')], reportPath: join(dir, 'failed.log') }
  writeDatabaseUpgradeBlock(path, result, result.backupPaths[0]!)
  const first = readFileSync(join(dir, 'db-upgrade-blocked.json'))
  writeDatabaseUpgradeBlock(path, result, result.backupPaths[0]!)
  expect(readFileSync(join(dir, 'db-upgrade-blocked.json'))).toEqual(first)
  expect(readdirSync(dir).filter(name => /^db-upgrade-blocked.*\.json$/.test(name))).toHaveLength(2)
  expect(readDatabaseUpgradeBlock(path)).toMatchObject({ schemaVersion: 2,
    backupPaths: result.backupPaths, reportPath: result.reportPath })
})

test('I1 v1 返回 verify-failed，即使版本没有前进也不可重试', async () => {
  const { path } = fixture(1), migrateV2 = vi.fn()
  const real = (await import('../../core/migrate/v1-to-v2.ts')).migrateV1ToV2
  const run = createDatabaseUpgrade(path, { canUpgrade: () => true, migrateV2,
    migrateV1: async (source, options) => ({
      ...await real(source, { ...options, hooks: { inTransaction: () => { throw new Error('注入回滚核验失败') } } }),
      outcome: 'verify-failed', exitCode: 4,
    }),
  })
  const result = await run()
  expect(result).toMatchObject({ ok: false, schemaVersion: 1, completedVersion: 1 })
  expect(result.blocked).toBeTruthy()
  expect(await run()).toBe(result)
  expect((await createDatabaseUpgrade(path, { canUpgrade: () => true, migrateV2 })()).blocked).toBeTruthy()
  expect(migrateV2).not.toHaveBeenCalled()
})

test.each(['{}', '{"dbSha256":false}', '[]'])('I1 JSON 可读但标记格式损坏也阻止（%s）', text => {
  const { dir, path } = fixture(2)
  writeFileSync(join(dir, 'db-upgrade-blocked.json'), text)
  expect(readDatabaseUpgradeBlock(path)?.message).toContain('请从备份恢复，或打开诊断报告查看详情')
})

test('S5 检查失败明确未开始，不调用任何迁移', async () => {
  const { path } = fixture(2), migrateV1 = vi.fn(), migrateV2 = vi.fn()
  const db = openDb(path)
  try { db.run("UPDATE meta SET v='7' WHERE k='schema_version'") } finally { db.close() }
  const before = readFileSync(path)
  const result = await createDatabaseUpgrade(path, { canUpgrade: () => true, migrateV1, migrateV2 })()
  expect(result).toMatchObject({ ok: false, failedStep: '检查' })
  expect(result.message).toContain('没有开始升级，数据未改动')
  expect(migrateV1).not.toHaveBeenCalled()
  expect(migrateV2).not.toHaveBeenCalled()
  expect(readFileSync(path)).toEqual(before)
})

test('原本 v2 的第二步失败：只说仍为第 2 版，数据未改动', async () => {
  const { path } = fixture(2), before = readFileSync(path)
  const result = await createDatabaseUpgrade(path, { canUpgrade: () => true,
    migrateV2: async () => { throw new Error('注入第二步故障') },
  })()
  expect(result.message).toContain('升级未完成，数据库仍为第 2 版，数据未改动；可再次点按钮重试。')
  expect(result.message).not.toContain('已升到第 2 版')
  expect(readFileSync(path)).toEqual(before)
})

test('探针发现已是 v6：不迁移，成功返回并安排同一 relaunch', async () => {
  const { path } = fixture(2)
  expect((await createDatabaseUpgrade(path, { canUpgrade: () => true })()).ok).toBe(true)
  const migrateV1 = vi.fn(), migrateV2 = vi.fn(), migrateV3 = vi.fn(), schedule = vi.fn()
  const result = await upgradeAndRelaunch(createDatabaseUpgrade(path, {
    canUpgrade: () => true, migrateV1, migrateV2, migrateV3,
  }), { relaunch: vi.fn(), quit: vi.fn(), schedule })()
  expect(result).toMatchObject({ ok: true, schemaVersion: 6, failedStep: null, backupPaths: [],
    message: '数据库已是本版，正在重新打开…' })
  expect(migrateV1).not.toHaveBeenCalled()
  expect(migrateV2).not.toHaveBeenCalled()
  expect(migrateV3).not.toHaveBeenCalled()
  expect(schedule).toHaveBeenCalledTimes(1)
})

test('R2 固定时间戳也冲突时选序号新名，两份已有备份字节不变', async () => {
  const { path } = fixture(2)
  const fixedDate = new Date('2026-10-06T12:34:56.789Z')
  const now = () => fixedDate
  const stamped = `${path}.before-v3-2026-10-06T12-34-56-789Z.db`
  const old = `${path}.before-v3.db`
  writeFileSync(old, '旧默认备份')
  writeFileSync(stamped, '旧时间戳备份')
  const before = [readFileSync(old), readFileSync(stamped)]
  const result = await createDatabaseUpgrade(path, { canUpgrade: () => true, now })()
  expect(result.ok).toBe(true)
  expect(result.backupPaths).toEqual([`${path}.before-v3-2026-10-06T12-34-56-789Z-1.db`, `${path}.before-v4.db`, `${path}.before-v5.db`, `${path}.before-v6.db`])
  expect([readFileSync(old), readFileSync(stamped)]).toEqual(before)
})

test('按钮升级报告只给人话，不保留 CLI 下一步或开发库命令提示', async () => {
  const { path } = fixture(1)
  const result = await createDatabaseUpgrade(path, { canUpgrade: () => true })()
  const log = readFileSync(result.reportPath!, 'utf8')
  expect(log).toContain('第 1→2 步完成，闪记将自动继续升级到本版。')
  expect(log).not.toMatch(/npm run|schema 2|%APPDATA%|命令行提示/)
})

test('按钮迁移遇到晚到的伴随文件拒绝提示，也不保留命令行用语', async () => {
  const { path } = fixture(1)
  const result = await createDatabaseUpgrade(path, { canUpgrade: () => true,
    migrateV1: async (_source, options) => {
      options?.log?.('请完全退出后再运行本命令。然后重新运行本命令。迁到 v2 之后继续运行 npm run db:migrate:v3。')
      throw new Error('拒绝迁移')
    },
  })()
  const log = readFileSync(result.reportPath!, 'utf8')
  expect(log).toContain('在闪记中再次尝试升级')
  expect(log).not.toMatch(/npm run|运行本命令/)
})

test('成功结果先返回；仅安排一次 relaunch → quit；失败不重启', async () => {
  const { path } = fixture(2)
  const callbacks: (() => void)[] = [], events: string[] = []
  const run = upgradeAndRelaunch(createDatabaseUpgrade(path, { canUpgrade: () => true }), {
    relaunch: () => { events.push('relaunch') }, quit: () => { events.push('quit') },
    schedule: callback => { callbacks.push(callback) },
  })
  expect((await run()).ok).toBe(true)
  expect((await run()).ok).toBe(true)
  expect(events).toEqual(['relaunch'])
  expect(callbacks).toHaveLength(1)
  callbacks[0]!()
  expect(events).toEqual(['relaunch', 'quit'])
  const schedule = vi.fn()
  await upgradeAndRelaunch(createDatabaseUpgrade(path, { canUpgrade: () => false }), {
    relaunch: vi.fn(), quit: vi.fn(), schedule,
  })()
  expect(schedule).not.toHaveBeenCalled()
})

// 用户关窗发生在 500ms 等待内，也必须已有重启登记。
test.each([true, false])('A 升级 ok=%s 后立即关窗：只成功登记一次重启', async ok => {
  const relaunch = vi.fn(), quit = vi.fn(), callbacks: (() => void)[] = []
  const result = { ok, schemaVersion: ok ? 3 : 2, completedVersion: ok ? 3 : 2,
    failedStep: null, message: '结果', backupPaths: [], reportPath: null }
  const run = upgradeAndRelaunch(async () => result, { relaunch, quit, schedule: cb => { callbacks.push(cb) } })
  await Promise.all([run(), run()])
  quit() // close → window-all-closed → quit，发生在等待回调之前。
  expect(relaunch).toHaveBeenCalledTimes(ok ? 1 : 0)
  expect(callbacks).toHaveLength(ok ? 1 : 0)
  callbacks[0]?.()
  expect(relaunch).toHaveBeenCalledTimes(ok ? 1 : 0)
})


test.each([1, 2] as const)('N1/V4 第 %i 版迁移真实提交后抛异常：阻止、标记、不可重试，文案如实', async version => {
  const { dir, path } = fixture(version)
  const realV1 = (await import('../../core/migrate/v1-to-v2.ts')).migrateV1ToV2
  const realV2 = (await import('../../core/migrate/v2-to-v3.ts')).migrateV2File
  const migrateV2 = vi.fn(async (...args: Parameters<typeof realV2>) => {
    const migrated = await realV2(...args)
    if (version === 2) throw new Error('提交后报告处理异常')
    return migrated
  })
  const run = createDatabaseUpgrade(path, { canUpgrade: () => true, migrateV2,
    migrateV1: async (source, options) => { await realV1(source, options); throw new Error('提交后报告处理异常') },
  })
  const result = await run()
  expect(result).toMatchObject({ ok: false, schemaVersion: version + 1, completedVersion: version })
  expect(result.blocked).toBeTruthy()
  expect(result.blocked?.message).toContain('本次升级已提交，但后续处理出现异常')
  expect(result.blocked?.message).not.toContain('未通过核验')
  expect(JSON.parse(readFileSync(join(dir, 'db-upgrade-blocked.json'), 'utf8'))).toMatchObject({ schemaVersion: version + 1 })
  expect(await run()).toBe(result)
  expect(migrateV2).toHaveBeenCalledTimes(version === 1 ? 0 : 1)
})


test('N1/R7 第一步返回成功但版本复查不符：停止第二步并如实报告', async () => {
  const { path } = fixture(1), migrateV2 = vi.fn()
  const real = (await import('../../core/migrate/v1-to-v2.ts')).migrateV1ToV2
  const result = await createDatabaseUpgrade(path, { canUpgrade: () => true, migrateV2,
    migrateV1: async (source, options) => {
      const migrated = await real(source, options)
      const db = openDb(source)
      try { db.run("UPDATE meta SET v='1' WHERE k='schema_version'") } finally { db.close() }
      return migrated
    },
  })()
  expect(result).toMatchObject({ ok: false, failedStep: '1→2', schemaVersion: 1 })
  expect(result.message).toContain('第 1→2 步返回后版本复查不符')
  expect(migrateV2).not.toHaveBeenCalled()
})

/* ── 四象限 v4：第 3 版也能一键升级，3→4 的失败文案与 1→2、2→3 同一标准 ── */

test('canUpgradeDatabase：第 1–5 版旧库可升级，本版和更新版不可', () => {
  for (const found of [1, 2, 3, 4, 5]) expect(canUpgradeDatabase({ ok: false, migration: { found, expected: 6 } })).toBe(true)
  for (const found of [6, 7, 0]) expect(canUpgradeDatabase({ ok: false, migration: { found, expected: 6 } })).toBe(false)
  expect(canUpgradeDatabase({ ok: false, migration: { found: 2, expected: 3 } })).toBe(false)
})

test('原本 v3 的 3→4 步失败：只说仍为第 3 版，数据未改动；可再次点按钮重试', async () => {
  const { path } = fixture(3), before = readFileSync(path)
  const result = await createDatabaseUpgrade(path, { canUpgrade: () => true,
    migrateV3: async () => { throw new Error('注入第三步故障') },
  })()
  expect(result).toMatchObject({ ok: false, schemaVersion: 3, completedVersion: 3, failedStep: '3→4' })
  expect(result.message).toContain('升级未完成，数据库仍为第 3 版，数据未改动；可再次点按钮重试。')
  expect(result.message).toContain('注入第三步故障')
  expect(result.message).not.toContain('已升到第 3 版')
  expect(result.blocked).toBeUndefined()
  expect(readFileSync(path)).toEqual(before)
})

test.each([1, 2] as const)('原本 v%s 升到第 3 版后 3→4 步事务失败：停在 v3、如实报告、备份齐全，可再次点击继续', async version => {
  const { path } = fixture(version)
  const columns = version === 2 ? [...V1_ITEM_COLUMNS, 'domain'] : V1_ITEM_COLUMNS, before = inspect(path, columns)
  const real = (await import('../../core/migrate/v3-to-v4.ts')).migrateV3File
  // 先占住新列名，真实第三步在事务里 ALTER 失败；不改迁移规则。
  const migrateV3 = vi.fn(real).mockImplementationOnce(async (source: string, target: string) => {
    const db = openDb(source)
    try { db.exec('ALTER TABLE items ADD COLUMN manual_urgent TEXT') } finally { db.close() }
    return real(source, target)
  })
  const run = createDatabaseUpgrade(path, { canUpgrade: () => true, migrateV3 })
  const result = await run()
  expect(result).toMatchObject({ ok: false, schemaVersion: 3, completedVersion: 3, failedStep: '3→4' })
  expect(result.message).toContain('已升到第 3 版，第 3→4 步失败；库仍为第 3 版，可用命令或再次点按钮继续。')
  expect(result.blocked).toBeUndefined()
  // 前面每一步的备份 + 这一步已建好的 v3 备份都在结果里
  expect(result.backupPaths).toHaveLength(4 - version)
  expect(result.backupPaths.at(-1)).toBe(`${path}.before-v4.db`)
  expect(inspect(result.backupPaths.at(-1)!, columns)).toEqual({ version: 3, rows: before.rows })
  expect(inspect(path, columns)).toEqual({ version: 3, rows: before.rows })
  const db = openDb(path)
  try { db.exec('ALTER TABLE items DROP COLUMN manual_urgent') } finally { db.close() }
  const retry = await run()
  expect(retry).toMatchObject({ ok: true, schemaVersion: 6, failedStep: null })
  // 再次点击换新备份名，不覆盖上次那份 v3 备份
  expect(retry.backupPaths).toHaveLength(3)
  expect(retry.backupPaths[0]).toMatch(/\.before-v4-.+\.db$/)
  expect(inspect(path, columns)).toEqual({ version: 6, rows: before.rows })
}, 20000)

test('第 3→4 步真实提交后抛异常：阻止、写标记、不可重试，文案如实', async () => {
  const { dir, path } = fixture(3)
  const real = (await import('../../core/migrate/v3-to-v4.ts')).migrateV3File
  const migrateV3 = vi.fn(async (...args: Parameters<typeof real>) => { await real(...args); throw new Error('提交后报告处理异常') })
  const run = createDatabaseUpgrade(path, { canUpgrade: () => true, migrateV3 })
  const result = await run()
  expect(result).toMatchObject({ ok: false, schemaVersion: 4, completedVersion: 3, failedStep: '3→4' })
  expect(result.message).toContain('数据库当前为第 4 版')
  expect(result.blocked?.message).toContain('本次升级已提交，但后续处理出现异常')
  expect(result.backupPaths).toEqual([`${path}.before-v4.db`])
  expect(JSON.parse(readFileSync(join(dir, 'db-upgrade-blocked.json'), 'utf8'))).toMatchObject({ schemaVersion: 4, completedVersion: 3 })
  expect(await run()).toBe(result)
  expect(migrateV3).toHaveBeenCalledTimes(1)
})
