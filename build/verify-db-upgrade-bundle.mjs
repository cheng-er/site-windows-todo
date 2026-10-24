/* npm run build 后运行：真正加载 dist/main/main.cjs，零窗口、隔离 userData。
 * 只替换 Electron 壳：单实例锁返回 false，从而不执行 main()。
 * 数据库服务、冻结 SQL、迁移及其依赖全部来自实际 bundle，不重新编译。
 */
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { openDb } from '../core/src/db.ts'
import { makeV1Db, V2_SCHEMA } from '../core/test/v1-db.ts'
const V4_SCHEMA = readFileSync(new URL('../core/schema/004-frozen-v4.sql', import.meta.url), 'utf8')
const V5_SCHEMA = readFileSync(new URL('../core/schema/005-frozen-v5.sql', import.meta.url), 'utf8')
const V3_SCHEMA = readFileSync(new URL('../core/schema/003-frozen-v3.sql', import.meta.url), 'utf8')
import { V1_ITEM_COLUMNS } from '../core/migrate/v1-to-v2.ts'
import { openAppDb } from '../core/src/open-app-db.ts'
import { makeCrashedWalFixture, WAL_IDS } from '../core/test/wal-fixture.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const bundle = join(root, 'dist/main/main.cjs')
assert.ok(existsSync(bundle), '先运行 npm run build')
const packaged = process.argv.includes('--asar')
const source = packaged
  ? createRequire(bundle)('@electron/asar').extractFile(join(root, 'release/win-unpacked/resources/app.asar'), join('dist', 'main', 'main.cjs')).toString('utf8')
  : readFileSync(bundle, 'utf8')
if (packaged) assert.equal(source, readFileSync(bundle, 'utf8'), 'ASAR 中的实际 main.cjs 必须与本次构建逐字相同')
/* 1.5.2 起 main.cjs 只是引导（启用编译缓存后 require main-runtime.cjs），业务代码在 main-runtime.cjs。
 * --asar 时两份都要和本次构建逐字相同，否则只核到了引导文件。 */
const runtimeBundle = join(root, 'dist/main/main-runtime.cjs')
const runtimeSource = existsSync(runtimeBundle) ? readFileSync(runtimeBundle, 'utf8') : ''
if (packaged && runtimeSource) {
  const asarRuntime = createRequire(bundle)('@electron/asar').extractFile(join(root, 'release/win-unpacked/resources/app.asar'), join('dist', 'main', 'main-runtime.cjs')).toString('utf8')
  assert.equal(asarRuntime, runtimeSource, 'ASAR 中的实际 main-runtime.cjs 必须与本次构建逐字相同')
}
const hash = createHash('sha256').update(source).update(runtimeSource).digest('hex')
const scratch = mkdtempSync(join(tmpdir(), 'p141-bundle-'))
function forbiddenWindow() { throw new Error('禁止创建窗口') }
function inside(path) {
  const part = relative(scratch, resolve(path))
  return part !== '..' && !part.startsWith(`..${sep}`) && !isAbsolute(part)
}
function snapshot(path, columns) {
  const db = openDb(path, { immutable: true })
  try { return { version: Number(db.get("SELECT v FROM meta WHERE k='schema_version'").v),
    rows: db.all(`SELECT ${columns.join(',')} FROM items ORDER BY id`) } }
  finally { db.close() }
}
try {
  let quitCalls = 0, relaunchCalls = 0
  const lifecycleEvents = []
  const paths = { appData: scratch, userData: scratch }
  const electron = {
    app: {
      isPackaged: true,
      commandLine: { getSwitchValue: name => name === 'user-data-dir' ? scratch : '' },
      getPath: name => { assert.ok(name in paths); return paths[name] },
      setPath: (name, path) => { assert.ok(inside(path), `禁止访问隔离目录外路径：${path}`); paths[name] = path },
      requestSingleInstanceLock: () => false,
      quit: () => { quitCalls++; lifecycleEvents.push('quit') },
      relaunch: () => { relaunchCalls++; lifecycleEvents.push('relaunch') },
    },
    protocol: { registerSchemesAsPrivileged: () => {} },
    BrowserWindow: forbiddenWindow,
  }
  const realRequire = createRequire(bundle)
  const exported = { exports: {} }
  const runBundle = vm.runInThisContext(`(function(require,module,exports,__filename,__dirname){${source}\n})`, { filename: bundle })
  runBundle(id => id === 'electron' ? electron : realRequire(id), exported, exported.exports, bundle, dirname(bundle))
  assert.equal(quitCalls, 1, '必须在主进程启动前停住 Electron 壳')
  assert.equal(typeof exported.exports.createBundledDatabaseUpgrade, 'function')
  for (const version of [1, 2, 3, 4, 5]) {
    const path = join(scratch, `v${version} 数据 # %25.db`)
    if (version === 1) makeV1Db(path)
    else {
      const db = openDb(path)
      try {
        db.exec(version === 5 ? V5_SCHEMA : version === 4 ? V4_SCHEMA : version === 3 ? V3_SCHEMA : V2_SCHEMA)
        db.run(`INSERT INTO items(id,canonical_type,canonical_status,text,business_date,created_at_ms,updated_at_ms,status_updated_at_ms,domain)
          VALUES ('v${version}','WORK_TASK','OPEN',?,'2026-10-06',1,2,3,'daily')`, '打包验证\u0000完整文本')
      } finally { db.close() }
    }
    const columns = version >= 2 ? [...V1_ITEM_COLUMNS, 'domain'] : V1_ITEM_COLUMNS
    const before = snapshot(path, columns)
    /* 1.5.1：先走启动时的判断——实际 bundle 的 openAppDb 拒开 → describeOpenFailure 给出 migration →
     * canUpgradeDatabase 放行。1.5.0 漏在这里：第 3 版库拿不到 migration，拒开页没有「备份并升级」。 */
    let refused
    try { exported.exports.openAppDb(path).db.close() } catch (error) { refused = error }
    assert.ok(refused, `v${version} 库必须被拒开`)
    const refusal = exported.exports.describeOpenFailure(refused)
    assert.deepEqual({ found: refusal.migration?.found, expected: refusal.migration?.expected }, { found: version, expected: 6 })
    assert.equal(exported.exports.canUpgradeDatabase({ ok: false, migration: refusal.migration,
      upgradeBlocked: exported.exports.readStartupDatabaseUpgradeBlock(path) }), true, `v${version} 拒开页必须可「备份并升级」`)
    assert.deepEqual(snapshot(path, columns), before)
    console.log(`PASS actual main.cjs: v${version} 启动拒开 → 拒开页可「备份并升级」，库未改动`)
    const callbacks = []
    const guard = exported.exports.createUpgradeExitGuard(() => {})
    const run = exported.exports.wireDatabaseUpgrade(
      exported.exports.createBundledDatabaseUpgrade(path, () => true), guard,
      { relaunch: () => electron.app.relaunch(), quit: () => electron.app.quit(), schedule: cb => callbacks.push(cb) }, () => {})
    const beforeRelaunch = relaunchCalls
    const [result, repeated] = await Promise.all([run(), run()])
    assert.equal(result, repeated)
    assert.equal(relaunchCalls, beforeRelaunch + 1, '成功结果返回时已登记且只登记一次 relaunch')
    assert.equal(callbacks.length, 1)
    const window = new EventEmitter()
    exported.exports.installUpgradeCloseGuard(window, guard, () => electron.app.quit())
    window.emit('close', { preventDefault: () => { throw new Error('成功后关窗不应被拦') } })
    assert.deepEqual(lifecycleEvents.slice(-2), ['relaunch', 'quit'], '等待期关窗前已登记重启')
    callbacks[0]() // 壳只记录，不启动新进程，也不创建窗口。
    await run()
    assert.equal(relaunchCalls, beforeRelaunch + 1, '延迟退出及重复请求不得重复登记')
    assert.equal(result.ok, true, result.message)
    assert.equal(result.schemaVersion, 6)
    assert.deepEqual(snapshot(path, columns), { version: 6, rows: before.rows })
    assert.equal(result.backupPaths.length, 6 - version)
    for (const [i, backup] of result.backupPaths.entries()) {
      assert.ok(inside(backup))
      assert.deepEqual(snapshot(backup, columns), { version: version + i, rows: before.rows })
    }
    assert.ok(inside(result.reportPath))
    if (version <= 2) assert.match(readFileSync(result.reportPath, 'utf8'), /2 → 3/)
    if (version <= 3) assert.match(readFileSync(result.reportPath, 'utf8'), /3 → 4/)
    if (version <= 4) assert.match(readFileSync(result.reportPath, 'utf8'), /4 → 5/)
    assert.match(readFileSync(result.reportPath, 'utf8'), /5 → 6/)
    assert.deepEqual(readdirSync(scratch, { recursive: true }).map(String).filter(f => /-(wal|shm|journal)$/.test(f)), [])
    const opened = openAppDb(path, '')
    assert.equal(opened.schemaVersion, 6)
    opened.db.close()
    console.log(`PASS actual main.cjs: v${version} → v6；${result.backupPaths.length} 份备份；逐行一致；openAppDb 可打开；relaunch 仅登记一次，等待期 close 已登记`)
    const reopen = await exported.exports.createBundledDatabaseUpgrade(path, () => true)()
    assert.equal(reopen.ok, true, reopen.message)
    assert.equal(reopen.message, '数据库已是本版，正在重新打开…')
    assert.deepEqual(reopen.backupPaths, [])
  }
  for (const version of [1, 2, 3]) {
    const directory = join(scratch, `wal-v${version}`)
    mkdirSync(directory)
    const path = join(directory, 'data.db')
    await makeCrashedWalFixture(path, version)
    const columns = version >= 2 ? [...V1_ITEM_COLUMNS, 'domain'] : V1_ITEM_COLUMNS
    assert.ok(existsSync(path + '-wal'))
    assert.equal(snapshot(path, columns).rows.some(row => WAL_IDS.includes(row.id)), false, '独有记录必须只在 WAL 中')
    let failure
    try { exported.exports.openAppDb(path).db.close() } catch (error) { failure = error }
    const refusal = exported.exports.describeOpenFailure(failure)
    const status = { ok: false, migration: refusal.migration, upgradeBlocked: exported.exports.readStartupDatabaseUpgradeBlock(path) }
    assert.equal(exported.exports.canUpgradeDatabase(status), true)
    const originals = Object.fromEntries(['', '-wal', '-shm'].map(suffix => [suffix,
      createHash('sha256').update(readFileSync(path + suffix)).digest('hex')]))
    const result = await exported.exports.createBundledDatabaseUpgrade(path, () => exported.exports.canUpgradeDatabase(status))()
    assert.equal(result.ok, true, result.message)
    assert.equal(result.schemaVersion, 6)
    const after = snapshot(path, columns)
    assert.deepEqual(after.rows.filter(row => WAL_IDS.includes(row.id)).map(row => row.id), WAL_IDS)
    for (const suffix of ['-wal', '-shm', '-journal']) assert.equal(existsSync(path + suffix), false)
    const group = result.backupPaths.find(backupPath => backupPath.endsWith('合并日志前'))
    assert.ok(group && inside(group))
    const restore = join(directory, 'restore'); mkdirSync(restore)
    const restoredPath = join(restore, 'data.db')
    for (const suffix of ['', '-wal', '-shm']) {
      const backupFile = join(group, 'data.db' + suffix)
      assert.equal(createHash('sha256').update(readFileSync(backupFile)).digest('hex'), originals[suffix])
      copyFileSync(backupFile, restoredPath + suffix)
    }
    const restored = openDb(restoredPath)
    try {
      assert.deepEqual(restored.all(`SELECT ${columns.join(',')} FROM items ORDER BY id`), after.rows)
      assert.equal(restored.get("SELECT v FROM meta WHERE k='wal_only_meta'").v, '最近几天的修改')
    } finally { restored.close() }
    const report = readFileSync(result.reportPath, 'utf8')
    assert.match(report, /日志合并：完成/)
    assert.match(report, /检查点.*"busy":0/)
    assert.match(report, /合并前行数：/)
    assert.match(report, /合并后行数：/)
    console.log(`PASS actual main.cjs: v${version} WAL 异常退出 → 启动判断 → v6；WAL 独有记录完整；三件套哈希一致且可恢复；伴随文件消失；合并报告完整`)
  }
  const blockedPath = join(scratch, 'blocked data.db'), markerPath = join(scratch, 'db-upgrade-blocked.json')
  const db = openDb(blockedPath)
  try { db.exec(V2_SCHEMA) } finally { db.close() }
  const bytes = readFileSync(blockedPath)
  writeFileSync(markerPath, JSON.stringify({ dbSha256: createHash('sha256').update(bytes).digest('hex'),
    schemaVersion: 2, completedVersion: 1, reportPath: null, v1BackupPath: null, backupPaths: [] }))
  const blocked = await exported.exports.createBundledDatabaseUpgrade(blockedPath, () => true)()
  assert.equal(blocked.ok, false)
  assert.ok(blocked.blocked)
  assert.deepEqual(readFileSync(blockedPath), bytes)
  const changed = openDb(blockedPath)
  try { changed.run("INSERT INTO meta(k,v) VALUES('restored_marker_probe','changed')") } finally { changed.close() }
  const restored = await exported.exports.createBundledDatabaseUpgrade(blockedPath, () => true)()
  assert.equal(restored.ok, true, restored.message)
  assert.ok(existsSync(markerPath))
  writeFileSync(markerPath, '{broken') // 脚本自己的标记，用于验证读坏时阻止。
  const broken = await exported.exports.createBundledDatabaseUpgrade(blockedPath, () => true)()
  assert.equal(broken.ok, false)
  assert.ok(broken.blocked)
  console.log('PASS actual main.cjs: 已是 v6 不迁移；持久标记拒绝；字节变化后标记失效；标记损坏时拒绝')
  // r1：产物退出闸可注入单调经过时间，页面查询和退出使用同一判定。
  let elapsed = 0, forceQuits = 0, finish
  const timedGuard = exported.exports.createUpgradeExitGuard(() => {}, () => elapsed)
  const pending = timedGuard.run(() => new Promise(done => { finish = done }))
  elapsed = 600000
  assert.equal(timedGuard.canForceQuit(), false)
  elapsed++
  assert.equal(timedGuard.canForceQuit(), true)
  assert.equal(timedGuard.forceQuit(() => { forceQuits++ }), true)
  assert.equal(timedGuard.forceQuit(() => { forceQuits++ }), false)
  assert.equal(forceQuits, 1)
  finish(); await pending
  console.log('PASS actual main.cjs: 单调时钟门槛、后端可用状态、强退一次')
  // 每个 userData 的阻止标记共用目录；报告失败用独立目录，避免借到上面的坏标记。
  const finalDirectory = join(scratch, 'final-report')
  fs.mkdirSync(finalDirectory)
  const finalPath = join(finalDirectory, 'data.db'), finalDb = openDb(finalPath)
  try { finalDb.exec(V2_SCHEMA) } finally { finalDb.close() }
  const oldRows = snapshot(finalPath, [...V1_ITEM_COLUMNS, 'domain']).rows
  const originalAppend = fs.appendFileSync, beforeFailedRelaunch = relaunchCalls
  let injected = false, finalResult
  try {
    fs.appendFileSync = (...args) => {
      if (String(args[1]).startsWith('升级完成')) {
        injected = true
        throw Object.assign(new Error('ENOSPC final report append'), { code: 'ENOSPC' })
      }
      return originalAppend(...args)
    }
    finalResult = await exported.exports.wireDatabaseUpgrade(
      exported.exports.createBundledDatabaseUpgrade(finalPath, () => true),
      exported.exports.createUpgradeExitGuard(() => {}),
      { relaunch: () => electron.app.relaunch(), quit: () => electron.app.quit(),
        schedule: () => { throw new Error('失败不可安排重启') } }, () => {})()
  } finally { fs.appendFileSync = originalAppend }
  assert.equal(injected, true)
  assert.equal(finalResult.ok, false)
  assert.equal(finalResult.schemaVersion, 6)
  assert.equal(finalResult.completedVersion, 6)
  assert.equal(finalResult.message.split('\n')[0], '数据库已升级到第 6 版，但升级报告没能写完；没有自动重启，请退出后重新打开闪记。')
  assert.equal(relaunchCalls, beforeFailedRelaunch)
  assert.deepEqual(snapshot(finalPath, [...V1_ITEM_COLUMNS, 'domain']), { version: 6, rows: oldRows })
  console.log('PASS actual main.cjs: 真实 v2→v6 后最终日志 ENOSPC；保留已提交版本，不登记重启，文案如实')
  // 服务自身保持不可重试规则；启动前检查应允许已修复的本版库。
  const beforeStartup = readFileSync(blockedPath), brokenMarkerBytes = readFileSync(markerPath)
  let markerCalls = 0
  assert.equal(exported.exports.readStartupDatabaseUpgradeBlock(blockedPath, () => { markerCalls++; throw new Error('本版库不应读取标记或计算哈希') }), undefined)
  assert.equal(markerCalls, 0)
  assert.equal(exported.exports.readStartupDatabaseUpgradeBlock(blockedPath), undefined)
  assert.deepEqual(readFileSync(blockedPath), beforeStartup)
  const normal = openAppDb(blockedPath, '')
  try { assert.equal(normal.schemaVersion, 6) } finally { normal.db.close() }
  assert.deepEqual(readFileSync(markerPath), brokenMarkerBytes)
  console.log('PASS actual main.cjs: 本版（v6）库 + 损坏标记可正常打开；启动跳过标记读取与整库哈希')
  console.log(`${packaged ? 'actual ASAR main.cjs' : 'bundle'} SHA256: ${hash}`)
} finally {
  assert.ok(inside(scratch))
  rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  assert.equal(existsSync(scratch), false)
  console.log('临时 userData 已清理；创建窗口 0')
}
