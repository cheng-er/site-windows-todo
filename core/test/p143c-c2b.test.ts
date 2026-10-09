/* 1.4.3 C 批第二段-b：
 *   · S4——备份状态把「失败」与「快照已生成但留了警告」分开；
 *   · 最近一份检查通过的备份走异步流式摘要，不把事件循环堵在大文件上；
 *   · 数据完整性四个新 RPC 全部 local-only；
 *   · export.save 把 csvWarnings 透回界面。 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, statSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { openDb, type Db } from '../src/db.ts'
import { BackupService } from '../src/backup.ts'
import { checkDataFile } from '../src/service/check-data.ts'
import { exportDataPackage } from '../src/service/data-package.ts'
import { packageKnownReason } from '../src/service/package-reasons.ts'
import { classifyFailure } from '../src/backup-warnings.ts'
import { ZipWriter } from '../src/service/zip-writer.ts'
import { FilterService } from '../src/service/filters.ts'
import { Rpc, RpcError, METHODS, type Services } from '../src/rpc.ts'
import { makeHarness } from './helpers.ts'

const schema = readFileSync(new URL('../schema/001-init.sql', import.meta.url), 'utf8')
const sha = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex')

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'p143c-c2b-'))
  const db = openDb(join(dir, 'data.db')); db.exec(schema)
  db.run("INSERT INTO items(id,canonical_type,canonical_status,business_date,created_at_ms,updated_at_ms,status_updated_at_ms) VALUES ('one','WORK_TASK','OPEN','2026-10-08',1,1,1)")
  let now = 1_780_000_000_000
  const service = (over: Db = db) => new BackupService({ db: over, userDataDir: dir, nowMs: () => now, today: () => '2026-10-08' })
  const meta = () => db.get<{ v: string }>("SELECT v FROM meta WHERE k='backup_status_v1'")?.v
  const save = (value: unknown) => db.run("INSERT INTO meta(k,v) VALUES('backup_status_v1',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", JSON.stringify(value))
  return { dir, db, service, meta, save, setNow: (ms: number) => { now = ms }, close: () => { db.close(); rmSync(dir, { recursive: true, force: true }) } }
}

/* ── S4：失败与警告分家 ────────────────────────────────────────── */

test('c2b S4 真失败：lastError 放失败原因，warnings 为空，lastAttempt 记失败', async () => {
  const f = fixture()
  try {
    const failing = Object.create(f.db) as Db
    failing.backupTo = () => Promise.reject(new Error('注入备份失败'))
    const r = await f.service(failing).run('manual')
    assert.equal(r.ok, false)
    const s = f.service().status()
    assert.equal(s.lastError, '备份没有完成，请重试。', '白名单：陌生失败原因一律落固定句')
    assert.deepEqual(s.warnings, [])
    assert.equal(s.lastAttempt?.ok, false)
    assert.equal(s.lastAttempt?.kind, 'manual')
    assert.equal(s.checksTrusted, true)
    assert.equal(s.rotationPaused, false)
  } finally { f.close() }
})

test('c2b S4 成功无警告：lastError/warnings 皆空，lastAttempt 记成功', async () => {
  const f = fixture()
  try {
    const r = await f.service().run('automatic')
    assert.equal(r.ok, true, r.error)
    const s = f.service().status()
    assert.equal(s.lastError, null)
    assert.deepEqual(s.warnings, [])
    assert.equal(s.checksTrusted, true)
    assert.equal(s.rotationPaused, false)
    assert.equal(s.rotationPausedReason, null)
    assert.deepEqual(s.legacyFiles, [])
    assert.equal(s.lastAttempt?.ok, true)
    assert.equal(s.lastAttempt?.kind, 'automatic')
    assert.equal(s.rechecking, false)
  } finally { f.close() }
})

test('c2b S4 成功有警告：记录写出失败只进 warnings，不再误报失败，原始异常不进状态', async () => {
  const f = fixture()
  try {
    let calls = 0
    const flaky = Object.create(f.db) as Db
    /* 第一次 meta 写（快照记录）成功，第二次（轮换后回写）失败——
     * 快照本身已落地，属于「成功但留了警告」，不是失败。 */
    flaky.run = (...args: unknown[]) => {
      calls++
      if (calls === 2) throw new Error('注入写失败 SQLITE_INTERNAL')
      return (f.db.run as (...a: unknown[]) => unknown)(...args)
    }
    const r = await f.service(flaky).run('automatic')
    assert.equal(r.ok, true)
    assert.ok(r.warnings?.some(w => w.includes('记录或轮换处理没有完成')), JSON.stringify(r.warnings))
    const s = f.service().status()
    assert.equal(s.lastError, null, '快照已生成的警告不能算失败')
    /* warnings 是 {kind,message} 分类对象：界面按 kind 显示固定中文句，原始异常不出现。 */
    assert.ok(s.warnings.some(w => w.kind === 'records-or-rotation' && w.message.includes('记录或轮换处理没有完成')))
    assert.ok(s.warnings.every(w => !/注入写失败|SQLITE/.test(w.message)), '原始异常只进日志，不进界面状态')
    assert.equal(s.lastAttempt?.ok, true)
  } finally { f.close() }
})

test('c2b-r1 I01 上次失败后，本次快照发布但首次 meta 写失败：仍计本次成功、有警告', async () => {
  const f = fixture()
  try {
    /* 先造一次真实失败：lastError 落库、lastAttempt.ok=false。 */
    const bad = Object.create(f.db) as Db
    bad.backupTo = () => Promise.reject(new Error('prior backup failed'))
    assert.equal((await f.service(bad).run('manual')).ok, false)
    const stale = f.service().status()
    assert.equal(stale.lastError, '备份没有完成，请重试。')
    assert.equal(stale.lastAttempt?.ok, false)

    /* 本次自动备份：快照正式发布，只有第一次 meta 写失败（第二次写警告成功）。
     * 同一服务实例：内存兜底挂在实例上，不是全局状态。 */
    f.setNow(1_780_000_000_100)
    let writes = 0
    const flaky = Object.create(f.db) as Db
    flaky.run = (...args: unknown[]) => {
      writes++
      if (writes === 1) throw new Error('transient first metadata write failure')
      return (f.db.run as (...a: unknown[]) => unknown)(...args)
    }
    const svc = f.service(flaky)
    const r = await svc.run('automatic')
    assert.equal(r.ok, true)
    assert.ok(r.relativePath && existsSync(join(f.dir, r.relativePath)), '快照文件已正式发布')

    const s = svc.status()
    /* I01：不得沿用上次失败。 */
    assert.equal(s.lastError, null, '上次失败必须被本次成功清掉')
    assert.deepEqual(s.lastAttempt, { atMs: 1_780_000_000_100, kind: 'automatic', ok: true, seq: 1 })
    assert.ok(s.warnings.some(w => w.kind === 'records-or-rotation'), JSON.stringify(s.warnings))
    assert.ok(s.warnings.every(w => !/transient/.test(w.message)))
    /* 最近一次成功写不进库时也要有一致表现：内存里记住这份已发布的快照。 */
    assert.equal(s.automatic.lastSuccessAtMs, 1_780_000_000_100)
    assert.equal(s.automatic.exists, true)

    /* 冷视角（新实例/重启后）：最小写已把「成功+警告+记录」落库，不沿用上次失败。 */
    const cold = f.service().status()
    assert.equal(cold.lastError, null)
    assert.deepEqual(cold.lastAttempt, { atMs: 1_780_000_000_100, kind: 'automatic', ok: true, seq: 1 })
    assert.ok(cold.warnings.some(w => w.kind === 'records-or-rotation'))
    assert.equal(cold.automatic.lastSuccessAtMs, 1_780_000_000_100)
  } finally { f.close() }
})

test('c2b-r1 I01 meta 持续写不进去：内存兜底仍报本次成功；随后失败尝试不被掩盖', async () => {
  const f = fixture()
  try {
    /* 同一实例：meta 写永远失败；backupTo 可切换成败。 */
    const dead = Object.create(f.db) as Db
    let failBackup = false
    dead.run = () => { throw new Error('meta write dead SQLITE_INTERNAL') }
    dead.backupTo = (p: string) => failBackup ? Promise.reject(new Error('disk full now')) : f.db.backupTo(p)
    const svc = f.service(dead)
    const r = await svc.run('automatic')
    assert.equal(r.ok, true)
    const s = svc.status()
    assert.equal(s.lastError, null)
    assert.equal(s.lastAttempt?.ok, true)
    assert.equal(s.lastAttempt?.kind, 'automatic')
    assert.ok(s.warnings.some(w => w.kind === 'records-or-rotation'))
    assert.ok(s.warnings.every(w => !/SQLITE_INTERNAL/.test(w.message)), '原始异常不进状态')
    assert.equal(s.automatic.lastSuccessAtMs, 1_780_000_000_000)
    assert.equal(s.automatic.exists, true)

    /* 同一实例上随后的真实失败（同样写不进库）要照常表现为失败，不被兜底盖住。 */
    f.setNow(1_780_000_000_200)
    failBackup = true
    const rf = await svc.run('manual')
    assert.equal(rf.ok, false)
    const s2 = svc.status()
    assert.equal(s2.lastAttempt?.ok, false)
    assert.equal(s2.lastAttempt?.kind, 'manual')
    assert.equal(s2.lastError, '备份没有完成，请重试。', '英文诊断不原样上屏（C2B-R2-N03）')
    /* 内存兜底的成功快照仍在（文件是真的），只是最近一次尝试换成失败。 */
    assert.equal(s2.automatic.lastSuccessAtMs, 1_780_000_000_000)
  } finally { f.close() }
})

test('c2b S4 旧形态兼容：lastError 里本服务写过的警告句读入时归入 warnings 并按分类给固定句', () => {
  const f = fixture()
  try {
    f.save({ automatic: null, manual: null, lastError: '备份已生成，但记录或轮换处理失败：ENOENT 旧写入', automaticChecks: [], checksTrusted: true, historyWarning: null, lastGenerationSequence: 0, legacyFiles: null })
    const s = f.service().status()
    assert.equal(s.lastError, null, '旧形态警告句不再占 lastError')
    /* 原始异常尾巴（ENOENT、绝对路径、SQLITE_*）不进返回状态：按分类给固定中文句。 */
    assert.deepEqual(s.warnings, [{ kind: 'records-or-rotation', message: '备份已生成，但记录或轮换处理没有完成' }])
    f.save({ automatic: null, manual: null, lastError: '当天自动备份校验不过（quick_check=fail），已重新备份', automaticChecks: [], checksTrusted: true, historyWarning: null, lastGenerationSequence: 0, legacyFiles: null })
    assert.equal(f.service().status().lastError, null)
    assert.ok(f.service().status().warnings.some(w => w.kind === 'rebacked' && w.message.includes('已重新备份')))
    assert.ok(f.service().status().warnings.every(w => !/quick_check/.test(w.message)))
    /* 真正的失败句不挪。 */
    f.save({ automatic: null, manual: null, lastError: '磁盘已满', automaticChecks: [], checksTrusted: true, historyWarning: null, lastGenerationSequence: 0, legacyFiles: null })
    assert.equal(f.service().status().lastError, '备份没有完成，请重试。')
    assert.deepEqual(f.service().status().warnings, [])
  } finally { f.close() }
})

test('c2b-r1 I02 旧版自然写进 lastError 的原始异常，升级读取后按分类显示固定句', () => {
  const f = fixture()
  try {
    /* 复验证据：1.4.2/旧实现会把「备份已生成，但记录或轮换处理失败：<原始异常>」写进 lastError。 */
    f.save({ automatic: null, manual: null, lastError: '备份已生成，但记录或轮换处理失败：SQLITE_INTERNAL /private/synthetic-path.sqlite', automaticChecks: [], checksTrusted: true, historyWarning: null, lastGenerationSequence: 0, legacyFiles: null })
    const s = f.service().status()
    assert.equal(s.lastError, null)
    assert.equal(s.warnings.length, 1)
    assert.equal(s.warnings[0]!.kind, 'records-or-rotation')
    assert.equal(s.warnings[0]!.message, '备份已生成，但记录或轮换处理没有完成')
    assert.ok(!/SQLITE_INTERNAL|synthetic-path/.test(JSON.stringify(s)), '原始异常不得进任何返回字段')
  } finally { f.close() }
})

test('c2b-r1 N03 持续历史警告独立字段，不混进本次 warnings；原始读取异常不进状态', () => {
  const f = fixture()
  try {
    /* 人为坏 JSON：historyWarning 曾带「...不是合法 JSON：<原始异常>」原文。 */
    f.db.run("INSERT INTO meta(k,v) VALUES('backup_status_v1','{broken') ON CONFLICT(k) DO UPDATE SET v=excluded.v")
    const s = f.service().status()
    assert.equal(s.checksTrusted, false)
    assert.equal(s.rotationPaused, true)
    assert.equal(s.historyWarning?.kind, 'history-untrusted')
    assert.ok(s.historyWarning!.message.includes('检查记录不可信'))
    assert.ok(!/Unexpected|JSON:|position|token/.test(s.historyWarning!.message), '原始解析异常不进状态')
    assert.ok(!/Unexpected|token/.test(s.rotationPausedReason ?? ''))
    /* 不混进本次 warnings。 */
    assert.ok(s.warnings.every(w => w.kind !== 'history-untrusted'))
    /* 本次警告仍然分得出：与历史警告并存。 */
    f.db.run("UPDATE meta SET v=? WHERE k='backup_status_v1'", JSON.stringify({ automaticChecks: [], checksTrusted: false, historyWarning: '备份检查记录缺失；检查记录不可信，跳过自动备份轮换删除', warnings: ['备份已生成，但记录或轮换处理失败：SQLITE_X /x.db'], lastGenerationSequence: 0, legacyFiles: null }))
    const s2 = f.service().status()
    assert.equal(s2.historyWarning?.message, '备份检查记录缺失；检查记录不可信，跳过自动备份轮换删除')
    assert.deepEqual(s2.warnings, [{ kind: 'records-or-rotation', message: '备份已生成，但记录或轮换处理没有完成' }])
    assert.equal(s2.rotationPausedReason, '备份检查记录缺失；检查记录不可信，跳过自动备份轮换删除')
  } finally { f.close() }
})

test('c2b-r1 I02 重新核实的记录读取异常：orderUncertainReasons 只给固定中文，原文进日志', async () => {
  const f = fixture()
  try {
    mkdirSync(join(f.dir, '备份', '自动'), { recursive: true })
    writeFileSync(join(f.dir, '备份', '自动', 'auto-2026-10-08-1780000000000.db'), 'seed')
    /* meta 键查询抛原始异常（路径/SQLITE_*），核实与 status 都不能透出原文。
     * 只拦 backup_status_v1 那一刀——别的查询（行数统计等）要照常工作。 */
    const broken = Object.create(f.db) as Db
    broken.get = ((sql: string, ...args: unknown[]) => {
      if (sql.includes('FROM meta') && args[0] === 'backup_status_v1') throw new Error('SQLITE_CANTOPEN /private/synthetic.sqlite')
      return (f.db.get as (s: string, ...a: unknown[]) => unknown)(sql, ...args)
    }) as Db['get']
    const logs: string[] = []
    const origError = console.error
    console.error = (...args: unknown[]) => { logs.push(args.map(String).join(' ')) }
    let result
    try { result = await f.service(broken).recheckBackups() } finally { console.error = origError }
    assert.ok(result.ok === true || result.ok === false)
    if (result.ok) {
      assert.ok(result.orderUncertainReasons.every(r => !/SQLITE_CANTOPEN|synthetic\.sqlite/.test(r)), JSON.stringify(result.orderUncertainReasons))
      assert.ok(result.failed.every(x => !/SQLITE_CANTOPEN|synthetic\.sqlite/.test(x.reason)))
    }
    const s = f.service(broken).status()
    assert.ok(!/SQLITE_CANTOPEN|synthetic\.sqlite/.test(s.rotationPausedReason ?? ''))
    assert.ok(!/SQLITE_CANTOPEN|synthetic\.sqlite/.test(s.historyWarning?.message ?? ''))
    assert.ok(logs.some(l => /SQLITE_CANTOPEN|synthetic\.sqlite/.test(l)), '原始异常必须写进日志')
  } finally { f.close() }
})

test('c2b S4 历史不可信：checksTrusted/rotationPaused 独立暴露，不靠文案推断', async () => {
  const f = fixture()
  try {
    mkdirSync(join(f.dir, '备份', '自动'), { recursive: true })
    writeFileSync(join(f.dir, '备份', '自动', 'auto-2026-10-08-1780000000000.db'), 'seed')
    const s = f.service().status()
    assert.equal(s.checksTrusted, false)
    assert.equal(s.rotationPaused, true)
    assert.ok(typeof s.rotationPausedReason === 'string' && s.rotationPausedReason.length > 0)
    /* 「没有检查通过的备份」不等于「磁盘上没有备份」——两者分开。 */
    assert.equal(await f.service().latestCheckedBackupAsync(), null)
    assert.equal(f.service().latestCheckedBackup(), null)
  } finally { f.close() }
})

test('c2b 重新核实有独立忙态 rechecking，running 只管备份本身', async () => {
  const f = fixture()
  try {
    assert.equal((await f.service().run('automatic')).ok, true)
    const svc = f.service()
    const p = svc.recheckBackups()
    /* 调用返回的同一时刻核实已在排队——状态要立即可见。 */
    assert.equal(svc.status().rechecking, true)
    assert.equal(svc.status().running, false)
    const r = await p
    assert.equal(r.ok, true, r.error)
    assert.equal(svc.status().rechecking, false)
  } finally { f.close() }
})

test('c2b 升级登记文件经 status 暴露，界面据此提示手动清理', async () => {
  const f = fixture()
  try {
    const seed = await f.service().run('automatic')
    mkdirSync(join(f.dir, '备份', '自动'), { recursive: true })
    const { copyFileSync, unlinkSync } = await import('node:fs')
    copyFileSync(join(f.dir, seed.relativePath!), join(f.dir, '备份', '自动', 'auto-2026-10-07-1700000000000.db'))
    unlinkSync(join(f.dir, seed.relativePath!))
    /* 回到 1.4.2 形态（没有 automaticChecks）——下一次自动备份把现存文件登记为旧版。 */
    f.save({ automatic: { businessDate: '2026-10-08', lastSuccessAtMs: 1, relativePath: '备份/自动/auto-2026-10-07-1700000000000.db' }, manual: null, lastError: null })
    f.setNow(1_780_000_000_001)
    const r = await f.service().run('automatic')
    assert.equal(r.ok, true, r.error)
    assert.deepEqual(f.service().status().legacyFiles, ['auto-2026-10-07-1700000000000.db'])
  } finally { f.close() }
})

/* ── 异步流式摘要 ─────────────────────────────────────────────── */

test('c2b latestCheckedBackupAsync 与同步版结果一致，坏文件同样回退', async () => {
  const f = fixture()
  try {
    const first = await f.service().run('automatic')
    f.setNow(1_780_000_000_001)
    const second = await f.service().run('automatic')
    assert.equal(first.ok && second.ok, true)
    const sync = f.service().latestCheckedBackup()?.relativePath
    const asyncResult = await f.service().latestCheckedBackupAsync()
    assert.equal(asyncResult?.relativePath, sync)
    assert.equal(asyncResult?.relativePath, second.relativePath)
    assert.equal(asyncResult ? sha(join(f.dir, asyncResult.relativePath)) === asyncResult.sha256 : false, true)
    /* 最新一份坏了回退到上一份，两个实现同样回退。 */
    writeFileSync(join(f.dir, second.relativePath!), 'corrupted bytes')
    assert.equal(f.service().latestCheckedBackup()?.relativePath, first.relativePath)
    assert.equal((await f.service().latestCheckedBackupAsync())?.relativePath, first.relativePath)
  } finally { f.close() }
})

test('c2b 异步摘要在 200MB 备份上不堵事件循环', { timeout: 180_000 }, async (t) => {
  const f = fixture()
  try {
    /* 造 ~200MB 真库：zeroblob 落到真实页，文件确实 200MB，
     * 摘要要读的就是这 200MB 字节。 */
    f.db.exec('CREATE TABLE blobfill(data BLOB)')
    f.db.run('INSERT INTO blobfill VALUES (zeroblob(?))', 200 * 1024 * 1024)
    const r = await f.service().run('automatic')
    assert.equal(r.ok, true, r.error)
    const size = statSync(join(f.dir, r.relativePath!)).size
    assert.ok(size >= 200 * 1024 * 1024, `备份文件 ${size} 字节，应 ≥200MB`)
    const svc = f.service()
    /* 防空转：记录必须带摘要、查询必须命中——否则两条路都瞬时返回，0ms 毫无意义。 */
    assert.ok(svc.latestCheckedBackup() !== null, '同步查询应命中好备份（摘要确实算了）')
    /* 10ms 定时器测事件循环最长卡顿：同步读时定时器整个被压住，ticks 全迟到。
     * 注意 fn() 返回后要再等一拍才 clearInterval——同步阻塞欠下的 tick
     * 要等事件循环空转才补报，立即 clear 会让 syncLag 恒为 0（假阴性）。 */
    const measure = async (fn: () => Promise<unknown> | unknown) => {
      let lag = 0
      let expected = performance.now() + 10
      const timer = setInterval(() => {
        const n = performance.now()
        lag = Math.max(lag, n - expected)
        expected = n + 10
      }, 10)
      try {
        await fn()
        await new Promise(r => setTimeout(r, 25))
      } finally { clearInterval(timer) }
      return lag
    }
    const syncLag = await measure(() => svc.latestCheckedBackup())
    const asyncLag = await measure(() => svc.latestCheckedBackupAsync())
    console.log(`200MB 备份核对最长阻塞：同步 ${syncLag.toFixed(0)}ms → 异步 ${asyncLag.toFixed(0)}ms`)
    /* 同步整读必须实测压住事件循环，否则异步对比是空转——前提不成立时 skip，不放宽阈值。
     * 异步版逐块让出，交付说明定死上限 <25ms。 */
    if (syncLag < 20) { t.skip(`负载下测量前提不成立：syncLag=${syncLag.toFixed(0)}ms < 20，异步对比没有量到东西`); return }
    assert.ok(asyncLag < 25,
      `异步核对的最长阻塞应 <25ms（sync=${syncLag.toFixed(0)}ms async=${asyncLag.toFixed(0)}ms）`)
  } finally { f.close() }
})

/* ── RPC 接线 ────────────────────────────────────────────────── */

test('c2b 数据完整性四个新方法全部 local-only，远程调用一律 FORBIDDEN', () => {
  const names = ['data.check', 'export.dataPackage', 'backup.recheck', 'backup.latestChecked']
  for (const m of names) {
    assert.equal(METHODS[m]?.permission, 'local-only', `${m} 必须是 local-only`)
    const h = makeHarness()
    assert.throws(() => h.rpc.dispatch(m, {}, 'remote'), (e: unknown) => {
      assert.ok(e instanceof RpcError)
      assert.equal(e.code, 'FORBIDDEN')
      return true
    })
  }
})

test('c2b 新方法的 dispatch 走门面，本机拿到门面结果', async () => {
  const h = makeHarness()
  const calls: string[] = []
  const services: Services = {
    items: h.svc,
    filters: new FilterService(h.db, () => 'f-1'),
    templates: h.templates,
    sync: null, saveFile: null, remote: null,
    data: {
      check: () => { calls.push('data.check'); return { ok: true, totalIssues: 0, issues: [] } },
      exportPackage: async () => { calls.push('export.dataPackage'); return { saved: true, path: 'D:/t/闪记完整数据包-2026-10-08.zip' } },
    },
    backup: {
      status: () => ({}),
      runManual: async () => ({}),
      openDirectory: () => ({}),
      recheck: async () => { calls.push('backup.recheck'); return { ok: true, recheckedAtMs: 7, total: 2, passed: 2, failed: [], orderUncertain: false, orderUncertainReasons: [], recordsWritten: true, rotationRestored: true } },
      latestChecked: async () => { calls.push('backup.latestChecked'); return { relativePath: '备份/自动/a.db', lastSuccessAtMs: 1, check: { ok: true, totalIssues: 0, issues: [], checkedAtMs: 1 } } },
    },
  }
  const rpc = new Rpc(services, () => {})
  assert.deepEqual(await rpc.dispatch('data.check', {}, 'local') as never, { ok: true, totalIssues: 0, issues: [] })
  assert.deepEqual(await rpc.dispatch('export.dataPackage', {}, 'local') as never, { saved: true, path: 'D:/t/闪记完整数据包-2026-10-08.zip' })
  assert.deepEqual((await rpc.dispatch('backup.recheck', {}, 'local')) as { recordsWritten: boolean }, { ok: true, recheckedAtMs: 7, total: 2, passed: 2, failed: [], orderUncertain: false, orderUncertainReasons: [], recordsWritten: true, rotationRestored: true })
  assert.deepEqual(await rpc.dispatch('backup.latestChecked', {}, 'local') as never, { relativePath: '备份/自动/a.db', lastSuccessAtMs: 1, check: { ok: true, totalIssues: 0, issues: [], checkedAtMs: 1 } })
  assert.deepEqual(calls.sort(), ['backup.latestChecked', 'backup.recheck', 'data.check', 'export.dataPackage'])
})

test('c2b 未接门面时新方法报稳定 INTERNAL，不抛原始异常', async () => {
  const h = makeHarness()
  for (const m of ['data.check', 'export.dataPackage', 'backup.recheck', 'backup.latestChecked']) {
    assert.throws(() => h.rpc.dispatch(m, {}, 'local'), (e: unknown) => {
      assert.ok(e instanceof RpcError)
      assert.equal(e.code, 'INTERNAL')
      return true
    })
  }
})

test('c2b export.save 把 csvWarnings 合进保存结果返回界面', async () => {
  const h = makeHarness()
  h.seed({ text: 'x'.repeat(33_000) })
  const rpc = new Rpc({
    items: h.svc,
    filters: new FilterService(h.db, () => 'f-1'),
    templates: h.templates,
    sync: null, remote: null,
    saveFile: { save: async () => ({ saved: true, path: 'D:/t/闪记.csv' }) },
  }, () => {})
  const r = await rpc.dispatch('export.save', { format: 'csv' }, 'local') as { saved: boolean; path?: string; csvWarnings?: { itemId: string; title: string; column: string; columnIndex: number }[] }
  assert.equal(r.saved, true)
  assert.equal(r.path, 'D:/t/闪记.csv')
  assert.ok(Array.isArray(r.csvWarnings) && r.csvWarnings.length >= 1, '超长单元格应产生 csvWarnings')
  assert.ok(r.csvWarnings![0]!.columnIndex >= 1)
})

test('c2b-r1 N01 export.save 取消保存时不返回 csvWarnings，界面无从误报完成', async () => {
  const h = makeHarness()
  h.seed({ text: 'x'.repeat(33_000) })
  const rpc = new Rpc({
    items: h.svc,
    filters: new FilterService(h.db, () => 'f-1'),
    templates: h.templates,
    sync: null, remote: null,
    saveFile: { save: async () => ({ saved: false }) },
  }, () => {})
  const r = await rpc.dispatch('export.save', { format: 'csv' }, 'local') as { saved: boolean; csvWarnings?: unknown[] }
  assert.equal(r.saved, false)
  assert.ok(!r.csvWarnings?.length, '取消保存不得带回超长警告（文件根本没写出去）')
})

/* ── 完整数据包错误上屏边界（C2B-I02）───────────────────────────── */

test('c2b-r1 I02 数据包导出失败返回稳定中文原因，原始异常只进日志', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'p143c-c2b-pkg-'))
  const db = openDb(join(dir, 'data.db')); db.exec(schema)
  try {
    const logs: string[] = []
    const origError = console.error
    console.error = (...args: unknown[]) => { logs.push(args.map(String).join(' ')) }
    let result
    try {
      result = await exportDataPackage({
        db,
        photoRoot: join(dir, '照片'),
        dictionaryPath: join(dir, 'missing-dictionary.md'),
        appVersion: 'test',
      }, join(dir, 'out.zip'))
    } finally { console.error = origError }
    assert.equal(result.ok, false)
    assert.ok(result.error!.startsWith('完整数据包导出失败'), result.error)
    /* ENOENT、绝对路径、原始 message 一律不进返回值。 */
    assert.ok(!/ENOENT|no such file|missing-dictionary|p143c-c2b-pkg-/.test(result.error!), result.error)
    assert.ok(logs.some(l => /ENOENT|missing-dictionary/.test(l)), '原始异常必须写进日志')
    assert.ok(!existsSync(join(dir, 'out.zip')) && !existsSync(join(dir, 'out.zip.partial')))
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }) }
})

/* ══════════════ r2 返工 ══════════════
 *  · R1-I01/同类出口：凡是进返回值/界面的字符串只能是固定中文句，原始异常只进日志；
 *  · R1-I02：最新一次尝试按本实例操作序号 seq 论新旧，不按墙钟 atMs；
 *  · R1-N01：内存警告属于某一次尝试，新 run 开始即清；
 *  · R1-N02：性能断言固定阈值 asyncLag<25（见上方 200MB 用例）。 */

const RAW_MARK = 'RAW-MARK SQLITE_IOERR C:/secret/path'
const MARKED_RE = /RAW-MARK|SQLITE_IOERR|secret\/path/
const spyErrors = () => {
  const logs: string[] = []
  const orig = console.error
  console.error = (...args: unknown[]) => { logs.push(args.map(String).join(' ')) }
  return { logs, restore: () => { console.error = orig } }
}
const pkgFixture = () => {
  const dir = mkdtempSync(join(tmpdir(), 'p143c-c2b-r2pkg-'))
  const db = openDb(join(dir, 'data.db')); db.exec(schema)
  db.run("INSERT INTO items(id,canonical_type,canonical_status,business_date,created_at_ms,updated_at_ms,status_updated_at_ms) VALUES ('one','WORK_TASK','OPEN','2026-10-08',1,1,1)")
  const photoRoot = join(dir, '照片'); mkdirSync(photoRoot, { recursive: true })
  const dictionaryPath = join(dir, '数据字典.md'); writeFileSync(dictionaryPath, '# 字典')
  return { dir, db, deps: { db, photoRoot, dictionaryPath, appVersion: 'r2' }, close: () => { db.close(); rmSync(dir, { recursive: true, force: true }) } }
}

/* ── 出口 1：check-data 打开/读取失败 ── */

test('c2b-r2 I01 检查数据打不开库：reason 固定句、原始异常只进日志', () => {
  const dir = mkdtempSync(join(tmpdir(), 'p143c-c2b-r2cd-'))
  try {
    const bad = join(dir, 'corrupt.db')
    writeFileSync(bad, `not a database ${RAW_MARK}`)
    const spy = spyErrors()
    let result!: ReturnType<typeof checkDataFile>
    try { result = checkDataFile(bad) } finally { spy.restore() }
    assert.equal(result.ok, false)
    assert.equal(result.issues.find(i => i.field === 'database')?.reason, '无法打开或读取数据库，检查没有完成')
    /* 返回给界面的字段整体不含原文痕迹（错误码、原始 message、绝对路径、SQLITE_*）。 */
    assert.ok(!/RAW-MARK|SQLITE|not a database|unable to open|ENOENT|EPERM|[A-Za-z]:[\\/]/.test(JSON.stringify(result)), JSON.stringify(result))
    assert.equal(spy.logs.length, 1, '原始诊断必须只记一次日志')
    assert.ok(/原始诊断/.test(spy.logs[0]!) && /not a database/.test(spy.logs[0]!), spy.logs.join('\n'))
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

/* ── 出口 2：数据包 manifest.skipped[].reason 与 error ── */

test('c2b-r2 I01 照片读取失败/打开后归属改变：skipped 只留固定分类句，原文进日志', async () => {
  const f = pkgFixture()
  writeFileSync(join(f.deps.photoRoot, 'read-fail.jpg'), 'x')
  writeFileSync(join(f.deps.photoRoot, 'changed.jpg'), 'y')
  const original = ZipWriter.prototype.addFile
  const spy = spyErrors()
  try {
    ZipWriter.prototype.addFile = async function (...args: Parameters<typeof original>) {
      const [name, , validate] = args
      if (name === '照片/read-fail.jpg') throw Object.assign(new Error(RAW_MARK), { code: 'EACCES' })
      if (name === '照片/changed.jpg') {
        await validate?.({} as never, { dev: -1, ino: -1 } as never)
        return { path: name, bytes: 0, sha256: '0', crc: 0, compressedBytes: 0, offset: 0 }
      }
      return original.apply(this, args)
    }
    const result = await exportDataPackage(f.deps, join(f.dir, 'out.zip'))
    assert.equal(result.ok, true, result.error)
    if (!result.ok) return
    const skipped = Object.fromEntries(result.manifest.skipped.map(s => [s.path, s.reason]))
    assert.equal(skipped['照片/read-fail.jpg'], '照片读取失败，已跳过')
    assert.equal(skipped['照片/changed.jpg'], '照片在导出期间发生变化或归属改变，已跳过')
    assert.ok(!MARKED_RE.test(JSON.stringify(result.manifest)), JSON.stringify(result.manifest.skipped))
    assert.ok(spy.logs.some(l => l.includes('RAW-MARK')), '照片读取的原始异常必须进日志')
  } finally { ZipWriter.prototype.addFile = original; spy.restore(); f.close() }
})

test('c2b-r2 N03 数据包已知原因白名单：固定业务句原样透出，陌生原文落通用句', async () => {
  const f = pkgFixture()
  const original = ZipWriter.prototype.addFile
  const spy = spyErrors()
  try {
    let i = 0
    for (const reason of [
      '数据包达到 4 GiB 或 ZIP32 边界，当前不支持 ZIP64；请分开保留数据库与照片',
      'ZIP 回读核对失败：目录、CRC 或 SHA256 不一致',
      'ZIP 解压核对失败',
      'ZIP 解压大小不一致',
      'ZIP 写入未完成',
      'ZIP 已关闭',
      'ZIP 路径不合法',
      'ZIP 文件名过长',
    ]) {
      ZipWriter.prototype.addFile = async () => { throw new Error(reason) }
      const result = await exportDataPackage(f.deps, join(f.dir, `o${i++}.zip`))
      assert.equal(result.ok, false)
      assert.equal(result.error, `完整数据包导出失败：${reason}`, `「${reason}」必须在白名单里原样透出`)
      assert.equal(packageKnownReason(reason), true)
    }
    /* 前缀型固定句（拼包内文件名——界面允许拼文件名）放行。 */
    ZipWriter.prototype.addFile = async () => { throw new Error('导出期间文件发生变化：照片/x.jpg') }
    const changed = await exportDataPackage(f.deps, join(f.dir, 'changed.zip'))
    assert.equal(changed.error, '完整数据包导出失败：导出期间文件发生变化：照片/x.jpg')
    /* 陌生原文（含标记）落通用句。 */
    ZipWriter.prototype.addFile = async () => { throw new Error(RAW_MARK) }
    const raw = await exportDataPackage(f.deps, join(f.dir, 'raw.zip'))
    assert.equal(raw.error, '完整数据包导出失败：写入没有完成，请重试')
    assert.ok(!MARKED_RE.test(raw.error!))
    assert.ok(spy.logs.some(l => l.includes('RAW-MARK')))
  } finally { ZipWriter.prototype.addFile = original; spy.restore(); f.close() }
})

test('c2b-r2 N03 数据包：导出期间目标被创建/已有导出进行，返回固定中文句', async () => {
  const f = pkgFixture()
  try {
    /* 已有导出在进行：挡住第一次 addFile 让第一单在飞，第二单直接拒。 */
    const original = ZipWriter.prototype.addFile
    let release!: () => void
    const gate = new Promise<void>(r => { release = r })
    let held = false
    ZipWriter.prototype.addFile = async function (...args: Parameters<typeof original>) {
      if (!held) { held = true; await gate }
      return original.apply(this, args)
    }
    try {
      const first = exportDataPackage(f.deps, join(f.dir, 'first.zip'))
      while (!held) await new Promise(r => setTimeout(r, 0))
      const busy = await exportDataPackage(f.deps, join(f.dir, 'second.zip'))
      release()
      await first
      assert.equal(busy.ok, false)
      assert.equal(busy.error, '正在导出完整数据包，请等本次完成')
      assert.equal(packageKnownReason(busy.error!), true)
    } finally { ZipWriter.prototype.addFile = original; release() }

    /* 导出期间目标被创建：finish 之后、发布之前落一个同名文件。 */
    const target = join(f.dir, 'race.zip')
    const origFinish = ZipWriter.prototype.finish
    ZipWriter.prototype.finish = async function (...args: Parameters<typeof origFinish>) {
      const r = await origFinish.apply(this, args)
      writeFileSync(target, 'OTHER PROCESS')
      return r
    }
    try {
      const raced = await exportDataPackage(f.deps, target)
      assert.equal(raced.ok, false)
      assert.equal(raced.error, '完整数据包导出失败：输出文件在导出期间已被创建，请选择新的文件名')
      assert.equal(readFileSync(target, 'utf8'), 'OTHER PROCESS', '不许覆盖')
    } finally { ZipWriter.prototype.finish = origFinish }
  } finally { f.close() }
})

/* ── 出口 3：备份 run 失败 / 重新核实 / 复用校验 ── */

test('c2b-r2 I01 备份 run 失败：原文不进返回值与 status，日志留原文', async () => {
  const f = fixture()
  const spy = spyErrors()
  try {
    const bad = Object.create(f.db) as Db
    bad.backupTo = () => Promise.reject(new Error(RAW_MARK))
    const r = await f.service(bad).run('manual')
    assert.equal(r.ok, false)
    assert.ok(!MARKED_RE.test(JSON.stringify(r)), `result 含原文：${JSON.stringify(r)}`)
    assert.equal(r.error, '备份没有完成，请重试。')
    const s = f.service().status()
    assert.ok(!MARKED_RE.test(JSON.stringify(s)), `status 含原文：${JSON.stringify(s)}`)
    assert.equal(s.lastError, '备份没有完成，请重试。')
    assert.ok(spy.logs.some(l => l.includes('RAW-MARK')), '原始异常必须进日志')
    /* 白名单：陌生的中文原因同样落固定句，不原样透（C2B-R2-N03）。 */
    const clean = Object.create(f.db) as Db
    clean.backupTo = () => Promise.reject(new Error('磁盘已满'))
    const r2 = await f.service(clean).run('manual')
    assert.equal(r2.error, '备份没有完成，请重试。')
    assert.equal(f.service().status().lastError, '备份没有完成，请重试。')
  } finally { spy.restore(); f.close() }
})

test('c2b-r2 I01 重新核实：旁文件/坏文件/记录读失败的返回字段全是固定句', async () => {
  const f = fixture()
  const spy = spyErrors()
  try {
    const autoDir = join(f.dir, '备份', '自动')
    mkdirSync(autoDir, { recursive: true })
    writeFileSync(join(autoDir, 'auto-2026-10-08-1780000000000.db'), 'seed bytes')
    writeFileSync(join(autoDir, 'auto-2026-10-08-1780000000000.db-wal'), 'leftover')
    writeFileSync(join(autoDir, 'auto-2026-10-08-1780000000001.db'), 'corrupt not sqlite')
    /* meta 记录读失败注入同一个标记。 */
    const broken = Object.create(f.db) as Db
    broken.get = ((sql: string, ...args: unknown[]) => {
      if (sql.includes('FROM meta') && args[0] === 'backup_status_v1') throw new Error(RAW_MARK)
      return (f.db.get as (s: string, ...a: unknown[]) => unknown)(sql, ...args)
    }) as Db['get']
    const result = await f.service(broken).recheckBackups()
    assert.ok(!MARKED_RE.test(JSON.stringify(result)), JSON.stringify(result))
    assert.ok(result.orderUncertainReasons.every(r => !MARKED_RE.test(r)))
    assert.ok(result.failed.every(x => !MARKED_RE.test(x.reason)))
    /* 失败原因逐个是固定中文句。 */
    for (const x of result.failed) {
      assert.ok(x.reason === '无法核实：旁边存在未合并的 -wal/-shm 文件，文件已保留'
        || x.reason === '无法核实：读取或检查没有完成'
        || /^只读检查发现 \d+ 个问题$/.test(x.reason), x.reason)
    }
    const s = f.service(broken).status()
    assert.ok(!MARKED_RE.test(JSON.stringify(s)))
    assert.ok(spy.logs.some(l => l.includes('RAW-MARK')), '原始异常必须进日志')
  } finally { spy.restore(); f.close() }
})

test('c2b-r2 I01 当天备份校验不过重备：警告只留固定句，probe 细节进日志', async () => {
  const f = fixture()
  const spy = spyErrors()
  try {
    const seed = await f.service().run('automatic')
    assert.equal(seed.ok, true, seed.error)
    /* 发布的当天文件换成坏库 → #probe 校验不过 → 重备 + 固定警告。 */
    writeFileSync(join(f.dir, seed.relativePath!), 'corrupt not sqlite')
    const r = await f.service().runAutomatic()
    assert.equal(r.ok, true, r.error)
    const s = f.service().status()
    assert.ok(s.warnings.some(w => w.kind === 'rebacked' && w.message === '当天自动备份校验不过，已重新备份'))
    assert.ok(s.warnings.every(w => !/schema_version|quick_check|not a database|integrity/.test(w.message)), JSON.stringify(s.warnings))
    assert.ok(spy.logs.length > 0, '校验不过的原始诊断要进日志')
  } finally { spy.restore(); f.close() }
})

/* ── 总扫描：同一标记注入每个出口，返回值整体不含标记 ── */

test('c2b-r2 I01 原始异常总扫描：RAW-MARK 注入各出口，返回给界面的字段整体不含标记', async (t) => {
  const noMark = (v: unknown, where: string) =>
    assert.ok(!MARKED_RE.test(JSON.stringify(v)), `${where} 泄漏 RAW-MARK：${JSON.stringify(v).slice(0, 400)}`)

  await t.test('检查数据打开失败', () => {
    const dir = mkdtempSync(join(tmpdir(), 'p143c-c2b-scan-'))
    try {
      writeFileSync(join(dir, 'bad.db'), `RAW-MARK SQLITE_IOERR C:/secret/path not a database`)
      const r = checkDataFile(join(dir, 'bad.db'))
      noMark(r, 'checkDataFile')
      assert.equal(r.issues.find(i => i.field === 'database')?.reason, '无法打开或读取数据库，检查没有完成')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  await t.test('数据包导出失败', async () => {
    const f = pkgFixture()
    try {
      const bad = Object.create(f.db) as Db
      bad.backupTo = () => Promise.reject(new Error(RAW_MARK))
      noMark(await exportDataPackage({ ...f.deps, db: bad }, join(f.dir, 'o.zip')), 'exportDataPackage')
    } finally { f.close() }
  })

  await t.test('数据包照片读取跳过', async () => {
    const f = pkgFixture()
    writeFileSync(join(f.deps.photoRoot, 'p.jpg'), 'x')
    const original = ZipWriter.prototype.addFile
    try {
      ZipWriter.prototype.addFile = async function (...args: Parameters<typeof original>) {
        if (args[0] === '照片/p.jpg') throw Object.assign(new Error(RAW_MARK), { code: 'EPERM' })
        return original.apply(this, args)
      }
      const r = await exportDataPackage(f.deps, join(f.dir, 'o.zip'))
      noMark(r, 'manifest.skipped')
      assert.ok(r.ok && r.manifest.skipped.some(s => s.reason === '照片读取失败，已跳过'))
    } finally { ZipWriter.prototype.addFile = original; f.close() }
  })

  await t.test('备份 run 失败', async () => {
    const f = fixture()
    try {
      const bad = Object.create(f.db) as Db
      bad.backupTo = () => Promise.reject(new Error(RAW_MARK))
      const svc = f.service(bad)
      noMark(await svc.run('manual'), 'BackupResult')
      noMark(svc.status(), 'BackupStatus')
      noMark(f.service().status(), 'BackupStatus(冷视角)')
    } finally { f.close() }
  })

  await t.test('重新核实记录读失败', async () => {
    const f = fixture()
    try {
      mkdirSync(join(f.dir, '备份', '自动'), { recursive: true })
      writeFileSync(join(f.dir, '备份', '自动', 'auto-2026-10-08-1780000000000.db'), 'seed')
      const broken = Object.create(f.db) as Db
      broken.get = ((sql: string, ...args: unknown[]) => {
        if (sql.includes('FROM meta') && args[0] === 'backup_status_v1') throw new Error(RAW_MARK)
        return (f.db.get as (s: string, ...a: unknown[]) => unknown)(sql, ...args)
      }) as Db['get']
      const svc = f.service(broken)
      noMark(await svc.recheckBackups(), 'RecheckBackupsResult')
      noMark(svc.status(), 'BackupStatus')
    } finally { f.close() }
  })

  await t.test('复用校验不过重备', async () => {
    const f = fixture()
    try {
      const seed = await f.service().run('automatic')
      writeFileSync(join(f.dir, seed.relativePath!), 'corrupt')
      const svc = f.service()
      const r = await svc.runAutomatic()
      noMark(r, 'BackupResult')
      noMark(svc.status(), 'BackupStatus')
    } finally { f.close() }
  })
})

/* ── R1-I02：最新尝试按操作次序 seq，不按墙钟 ── */

test('c2b-r2 I02 时钟回拨：本次成功带警告仍盖过上次持久化失败（seq 而非 atMs）', async () => {
  const f = fixture()
  const spy = spyErrors()
  try {
    /* 同一实例先失败（持久化 atMs=T），时钟回拨到 T-60000 后成功发布但 meta 写失败。 */
    let mode: 'fail' | 'metaFail' = 'fail'
    const dbLike = Object.create(f.db) as Db
    dbLike.backupTo = (p: string) => mode === 'fail' ? Promise.reject(new Error('注入备份失败')) : f.db.backupTo(p)
    dbLike.run = (...args: unknown[]) => {
      if (mode === 'metaFail') throw new Error(`meta write down ${RAW_MARK}`)
      return (f.db.run as (...a: unknown[]) => unknown)(...args)
    }
    const T = 1_780_000_000_000
    f.setNow(T)
    const svc = f.service(dbLike)
    assert.equal((await svc.run('manual')).ok, false)
    const stale = svc.status()
    assert.equal(stale.lastAttempt?.ok, false)
    assert.equal(stale.lastError, '备份没有完成，请重试。')

    f.setNow(T - 60_000)   // 墙钟回拨
    mode = 'metaFail'
    const r = await svc.run('automatic')
    assert.equal(r.ok, true, r.error)
    assert.ok(r.warnings?.some(w => w.includes('记录或轮换处理没有完成')))
    const s = svc.status()
    /* 本实例的尝试结果必须赢过持久态里的上次失败——哪怕墙钟更小。 */
    assert.equal(s.lastAttempt?.ok, true, '本次成功被上次失败盖住（墙钟比较）')
    assert.equal(s.lastAttempt?.atMs, T - 60_000)
    assert.equal(s.lastError, null)
    assert.ok(s.warnings.some(w => w.kind === 'records-or-rotation'))
    assert.ok(s.warnings.every(w => !MARKED_RE.test(w.message)))
    /* 界面据此画「备份已完成」：lastError null + 有 warnings。 */
    assert.equal(s.automatic.exists, true)
  } finally { spy.restore(); f.close() }
})

/* ── R1-N01：内存警告属于某一次尝试 ── */

test('c2b-r2 N01 警告随尝试生灭：meta 写恢复后的成功 run 不带上次警告', async () => {
  const f = fixture()
  const spy = spyErrors()
  try {
    let failMeta = true
    const dbLike = Object.create(f.db) as Db
    dbLike.run = (...args: unknown[]) => {
      if (failMeta) throw new Error(`meta down ${RAW_MARK}`)
      return (f.db.run as (...a: unknown[]) => unknown)(...args)
    }
    const svc = f.service(dbLike)
    const r1 = await svc.run('automatic')
    assert.equal(r1.ok, true, r1.error)
    const s1 = svc.status()
    assert.ok(s1.warnings.some(w => w.kind === 'records-or-rotation'), 'meta 写失败的本次警告必须在')
    f.setNow(1_780_000_001_000)
    failMeta = false
    const r2 = await svc.run('automatic')
    assert.equal(r2.ok, true, r2.error)
    const s2 = svc.status()
    assert.equal(s2.lastError, null)
    assert.deepEqual(s2.warnings, [], '上一次尝试的警告不得带进本次')
    /* 冷视角同样干净：持久层已被本次成功重写。 */
    assert.deepEqual(f.service().status().warnings, [])
  } finally { spy.restore(); f.close() }
})

/* ── r3（设计方接手）：本进程做过备份就以本进程最后一次结果为准；提示文字白名单 ── */

/** meta 写入可开关失败的库视图；读照常。 */
function switchable(db: Db) {
  const view = Object.create(db) as Db
  const state = { metaFail: false, backupFail: false }
  view.run = (sql: string, ...args: unknown[]) => {
    if (state.metaFail && /meta/i.test(sql)) throw new Error('RAW-MARK SQLITE_IOERR C:/secret/meta')
    return db.run(sql, ...(args as []))
  }
  view.backupTo = (path: string) => state.backupFail ? Promise.reject(new Error('RAW-MARK database is locked')) : db.backupTo(path)
  return { view, state }
}

test('c2b-r3 R2-I01 重启后：旧进程最后一次失败，新进程本次成功但记录全写不进——显示本次成功带警告', async () => {
  const f = fixture()
  try {
    const old = switchable(f.db)
    const oldSvc = f.service(old.view)
    assert.equal((await oldSvc.run('manual')).ok, true)
    f.setNow(1_780_000_000_100)
    old.state.backupFail = true
    assert.equal((await oldSvc.run('manual')).ok, false)
    assert.equal(f.service().status().lastAttempt?.ok, false, '存盘里最后一次是失败')
    // 「重启」：新实例，本次快照正常发布，但 meta 完整写与最小写都失败
    const fresh = switchable(f.db)
    const svc = f.service(fresh.view)
    f.setNow(1_780_000_000_200)
    fresh.state.metaFail = true
    const r = await svc.run('manual')
    assert.equal(r.ok, true)
    assert.ok(existsSync(join(f.dir, r.relativePath!)))
    const s = svc.status()
    assert.deepEqual([s.lastAttempt?.ok, s.lastAttempt?.atMs, s.lastError], [true, 1_780_000_000_200, null])
    assert.equal(s.manual.relativePath, r.relativePath, '最近成功行指向本次快照')
    assert.ok(s.warnings.some(w => w.kind === 'records-or-rotation'))
    assert.ok(!/RAW-MARK/.test(JSON.stringify(s)))
  } finally { f.close() }
})

test('c2b-r3 R2-I01 重启后：旧进程两次成功，新进程本次真失败且记录写不进——显示失败，不被旧成功掩盖', async () => {
  const f = fixture()
  try {
    const oldSvc = f.service()
    assert.equal((await oldSvc.run('manual')).ok, true)
    f.setNow(1_780_000_000_100)
    assert.equal((await oldSvc.run('manual')).ok, true)
    const fresh = switchable(f.db)
    const svc = f.service(fresh.view)
    f.setNow(1_780_000_000_200)
    fresh.state.backupFail = true
    fresh.state.metaFail = true
    const r = await svc.run('manual')
    assert.equal(r.ok, false)
    const s = svc.status()
    assert.deepEqual([s.lastAttempt?.ok, s.lastAttempt?.atMs, s.lastError], [false, 1_780_000_000_200, '备份没有完成，请重试。'])
    assert.deepEqual(s.warnings, [])
    assert.ok(!/RAW-MARK/.test(JSON.stringify(s)) && !/RAW-MARK/.test(JSON.stringify(r)))
  } finally { f.close() }
})

test('c2b-r3 R2-N01 同进程回拨后成功、记录全写不进：最近成功行指向本次新快照，不按墙钟挑旧的', async () => {
  const f = fixture()
  try {
    const sw = switchable(f.db)
    const svc = f.service(sw.view)
    const first = await svc.run('automatic')
    assert.equal(first.ok, true)
    f.setNow(1_780_000_000_000 - 60_000)
    sw.state.metaFail = true
    const second = await svc.run('manual')
    const third = await (async () => { f.setNow(1_780_000_000_000 - 30_000); return svc.run('automatic') })()
    assert.equal(second.ok, true); assert.equal(third.ok, true)
    const s = svc.status()
    assert.equal(s.automatic.relativePath, third.relativePath, '自动备份行指向本次（回拨后）快照')
    assert.equal(s.automatic.lastSuccessAtMs, 1_780_000_000_000 - 30_000)
    assert.equal(s.lastAttempt?.ok, true)
  } finally { f.close() }
})

test('c2b-r3 R2-N02 上次成功留下的警告不挂到下一次失败上（同进程与重启后都一样）', async () => {
  const f = fixture()
  try {
    // 第一次 meta 完整写失败、最小写成功 → 警告落盘
    let calls = 0
    const once = Object.create(f.db) as Db
    once.run = (sql: string, ...args: unknown[]) => {
      if (/meta/i.test(sql) && calls++ === 0) throw new Error('RAW-MARK first write')
      return f.db.run(sql, ...(args as []))
    }
    const svc = f.service(once)
    assert.equal((await svc.run('manual')).ok, true)
    assert.ok(f.service().status().warnings.some(w => w.kind === 'records-or-rotation'), '警告已落盘')
    // 下一次真失败
    const bad = Object.create(f.db) as Db
    bad.backupTo = () => Promise.reject(new Error('RAW-MARK disk'))
    const badSvc = f.service(bad)
    f.setNow(1_780_000_000_100)
    assert.equal((await badSvc.run('manual')).ok, false)
    assert.deepEqual(badSvc.status().warnings, [], '同进程：失败不带上次警告')
    assert.deepEqual(f.service().status().warnings, [], '重启后：存盘的失败记录也不带上次警告')
    assert.equal(f.service().status().lastError, '备份没有完成，请重试。')
  } finally { f.close() }
})

test('c2b-r3 R2-N03 白名单：陌生警告、陌生历史警告、英文失败原因都不原样出 status 与返回值', async () => {
  const f = fixture()
  try {
    assert.equal((await f.service().run('automatic')).ok, true)
    const stored = JSON.parse(f.meta()!)
    stored.warnings = ['RAW-MARK database is locked']
    stored.historyWarning = 'RAW-MARK disk malfunction'; stored.checksTrusted = false
    stored.lastError = 'RAW-MARK something odd'
    f.save(stored)
    const s = f.service().status()
    assert.ok(!/RAW-MARK/.test(JSON.stringify(s)), JSON.stringify(s))
    assert.equal(s.warnings[0]?.message, '备份已生成，但有处理没有完成')
    assert.equal(s.historyWarning?.message, '备份检查记录不可信，跳过自动备份轮换删除')
    assert.equal(s.lastError, '备份没有完成，请重试。')
    const locked = Object.create(f.db) as Db
    locked.backupTo = () => Promise.reject(new Error('database is locked'))
    const r = await f.service(locked).run('manual')
    assert.equal(r.error, '备份没有完成，请重试。')
  } finally { f.close() }
})

test('c2b-r3 N01 失败分类幂等：已分类的句子重启后再分类不变', () => {
  for (const raw of ['备份 schema_version=0', '备份 integrity_check=bad', '备份目标被目录占用', '备份文件摘要计算失败', 'RAW-MARK database is locked', '']) {
    const once = classifyFailure(raw)
    assert.equal(classifyFailure(once), once, raw)
  }
  assert.equal(classifyFailure('备份 schema_version=0'), '备份校验没有通过，请重试。')
})
