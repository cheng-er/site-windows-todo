import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs, { mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync, copyFileSync, utimesSync, readdirSync, unlinkSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { spawnSync } from 'node:child_process'
import { join, basename } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { openDb } from '../src/db.ts'
import { BackupService } from '../src/backup.ts'
import { checkDataFile } from '../src/service/check-data.ts'

const schema = readFileSync(new URL('../schema/001-init.sql', import.meta.url), 'utf8')
const sha = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex')
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'p143c-c2a-'))
  const db = openDb(join(dir, 'data.db')); db.exec(schema)
  db.run("INSERT INTO items(id,canonical_type,canonical_status,business_date,created_at_ms,updated_at_ms,status_updated_at_ms) VALUES ('one','WORK_TASK','OPEN','2026-10-08',1,1,1)")
  let now = 1_780_000_000_000
  const service = () => new BackupService({ db, userDataDir: dir, nowMs: () => now, today: () => '2026-10-08' })
  const meta = () => db.get<{ v: string }>("SELECT v FROM meta WHERE k='backup_status_v1'")!.v
  const records = () => JSON.parse(meta())
  const save = (value: unknown) => db.run("UPDATE meta SET v=? WHERE k='backup_status_v1'", JSON.stringify(value))
  /* 1.4.2 及更早形态：没有 automaticChecks/checksTrusted/generationSequence，更没有 sha256/fileName。 */
  const legacy = (relativePath: string, lastSuccessAtMs: number) =>
    save({ automatic: { businessDate: '2026-10-08', lastSuccessAtMs, relativePath }, manual: null, lastError: null })
  /* 升级前的旧版自动备份：先借一次备份得到合法库字节，复制成给定文件名后删掉种子，
   * 再把记录改回 1.4.2 形态——之后本版第一次自动备份会把这些文件登记为旧版。 */
  const legacyFiles = async (names: string[]) => {
    const seed = await service().run('automatic')
    const seedPath = join(dir, seed.relativePath!)
    for (const name of names) copyFileSync(seedPath, join(dir, '备份', '自动', name))
    unlinkSync(seedPath)
    legacy(`备份/自动/${names[0]}`, 1)
  }
  return { dir, db, service, meta, records, save, legacy, legacyFiles, setNow: (ms: number) => { now = ms }, close: () => { db.close(); rmSync(dir, { recursive: true, force: true }) } }
}

test('c2a R2-N01 查询按生成序号从新到旧核对：最新有效只读 1 份，改坏回退再读 1 份', async () => {
  const f = fixture()
  const originalOpen = fs.openSync
  try {
    const results = []
    for (let i = 0; i < 14; i++) {
      f.setNow(1_780_000_000_000 + i)
      const result = await f.service().run('automatic')
      assert.equal(result.ok, true, result.error)
      results.push(result)
    }
    const opened: string[] = []
    const counting = <T>(fn: () => T): T => {
      opened.length = 0
      fs.openSync = ((path: fs.PathLike, flags: fs.OpenMode, mode?: fs.Mode | null) => {
        if (/auto-.*\.db$/.test(String(path))) opened.push(String(path))
        return originalOpen(path, flags, mode)
      }) as typeof fs.openSync
      syncBuiltinESMExports()
      try { return fn() } finally { fs.openSync = originalOpen; syncBuiltinESMExports() }
    }
    const newest = results.at(-1)!
    assert.equal(counting(() => f.service().latestCheckedBackup()?.relativePath), newest.relativePath)
    assert.deepEqual(opened, [join(f.dir, newest.relativePath!)], '最新一份相符时必须早退，不得先核对全部候选')
    // 最新一份被改坏：核对它失败后回退到下一份，总共只读两份。
    const newestPath = join(f.dir, newest.relativePath!)
    writeFileSync(newestPath, 'corrupted bytes')
    assert.equal(counting(() => f.service().latestCheckedBackup()?.relativePath), results.at(-2)!.relativePath)
    assert.deepEqual(opened, [newestPath, join(f.dir, results.at(-2)!.relativePath!)])
  } finally { fs.openSync = originalOpen; syncBuiltinESMExports(); f.close() }
})

test('c2a 1.4.2 形态旧记录重建后恢复可信，查到最近好备份', async () => {
  const f = fixture()
  try {
    await f.service().run('automatic')
    f.setNow(1_780_000_000_001)
    const second = await f.service().run('automatic')
    f.legacy(second.relativePath!, 1_780_000_000_001)
    assert.equal(f.service().latestCheckedBackup(), null, '旧记录不得被追认')
    assert.equal(f.service().status().checksTrusted, false, '旧记录不可信须走稳定字段，不再靠 lastError 文案')
    assert.match(f.service().status().rotationPausedReason ?? '', /不可信|轮换/)
    const result = await f.service().recheckBackups()
    assert.equal(result.ok, true, result.error)
    assert.equal(result.total, 2)
    assert.equal(result.passed, 2)
    assert.deepEqual(result.failed, [])
    assert.equal(result.rotationRestored, true)
    assert.equal(f.service().latestCheckedBackup()?.relativePath, second.relativePath)
    assert.equal(f.service().status().lastError, null, '恢复可信后历史警告必须清除')
    assert.equal(f.service().status().rotationPaused, false, '恢复可信后轮换暂停须解除')
    const stored = f.records()
    assert.equal(stored.checksTrusted, true)
    assert.equal(stored.automaticChecks.length, 2)
    for (const record of stored.automaticChecks) {
      assert.equal(typeof record.recheckedAtMs, 'number', '每条记录必须标明重新核实时间，不得冒充原检查')
      assert.equal(record.sha256, sha(join(f.dir, record.relativePath)), '记录摘要对应实际文件')
    }
    assert.ok(stored.automaticChecks.every((r: { generationSequence: number }) => Number.isSafeInteger(r.generationSequence)))
    assert.equal(f.service().latestCheckedBackup()?.recheckedAtMs, stored.automaticChecks[1].recheckedAtMs, '核实标记要穿过持久化读回')
  } finally { f.close() }
})

test('c2a 重建时坏备份保留并列入失败清单，好备份被认', async () => {
  const f = fixture()
  try {
    const first = await f.service().run('automatic')
    f.setNow(1_780_000_000_001)
    const second = await f.service().run('automatic')
    const badPath = join(f.dir, second.relativePath!)
    writeFileSync(badPath, 'not a database')
    f.legacy(second.relativePath!, 1_780_000_000_001)
    const result = await f.service().recheckBackups()
    assert.equal(result.ok, true, result.error)
    assert.equal(result.total, 2)
    assert.equal(result.passed, 1)
    assert.equal(result.rotationRestored, true)
    assert.equal(result.failed.length, 1)
    assert.equal(result.failed[0]!.fileName, basename(badPath))
    assert.equal(result.failed[0]!.relativePath, second.relativePath)
    assert.ok(existsSync(badPath), '坏文件继续保留在磁盘')
    assert.equal(f.service().latestCheckedBackup()?.relativePath, first.relativePath, '最新是坏的就回退到更早好备份')
    const bad = f.records().automaticChecks.find((r: { relativePath: string }) => r.relativePath === second.relativePath)
    assert.equal(bad.check.ok, false, '坏备份如实记录失败结果，不冒充通过')
    f.setNow(1_780_000_000_002)
    const next = await f.service().run('automatic')
    assert.equal(next.ok, true, next.error)
    assert.ok(!next.warnings?.length, '恢复可信后新备份不再带历史警告')
  } finally { f.close() }
})

test('c2a 重建写入中途失败原记录字节不变', async () => {
  const f = fixture()
  try {
    const first = await f.service().run('automatic')
    f.setNow(1_780_000_000_001)
    await f.service().run('automatic')
    f.legacy(first.relativePath!, 1_780_000_000_000)
    const before = f.meta()
    /* 阶段一：唯一一次原子提交失败。逐份直写的变异要么多次写、要么吞掉错误报成功。 */
    let writes = 0
    const alwaysFail = Object.create(f.db)
    alwaysFail.run = () => { writes++; throw new Error('注入写失败') }
    const r1 = await new BackupService({ db: alwaysFail, userDataDir: f.dir, nowMs: () => 1_780_000_100_000, today: () => '2026-10-08' }).recheckBackups()
    assert.equal(r1.ok, false)
    assert.match(r1.error ?? '', /失败/)
    assert.equal(f.meta(), before, '提交失败不得留下任何改动')
    assert.equal(writes, 1, '核实结果只允许一次落库提交')
    /* 阶段二：第二次写才失败。逐份直写会让第一次写先落库，留下不完整的记录；
     * 原子实现只有最后一次写，第一次成功即整体提交。 */
    let calls = 0
    const failOnSecond = Object.create(f.db)
    failOnSecond.run = (sql: string, ...params: (string | number | null)[]) => {
      if (++calls >= 2) throw new Error('注入中途失败')
      return f.db.run(sql, ...params)
    }
    const r2 = await new BackupService({ db: failOnSecond, userDataDir: f.dir, nowMs: () => 1_780_000_200_000, today: () => '2026-10-08' }).recheckBackups()
    const after = f.meta()
    assert.ok(after === before || r2.ok, '中途失败不得在原记录里留下部分写入')
    if (after !== before) assert.equal(JSON.parse(after).automaticChecks.length, 2, '落库只能是完整的重建结果')
    /* 目录枚举阶段就失败同样不得改动原记录。 */
    const originalReaddir = fs.readdirSync
    fs.readdirSync = ((path: fs.PathLike, options?: unknown) => {
      if (String(path).includes('自动')) throw new Error('注入目录枚举失败')
      return (originalReaddir as (...args: unknown[]) => unknown)(path, options)
    }) as typeof fs.readdirSync
    syncBuiltinESMExports()
    try {
      const beforeR3 = f.meta()
      const r3 = await f.service().recheckBackups()
      assert.equal(r3.ok, false)
      assert.equal(f.meta(), beforeR3)
    } finally { fs.readdirSync = originalReaddir; syncBuiltinESMExports() }
  } finally { f.close() }
})

test('c2a-r1 I01 回拨重建保持实际生成顺序，连续坏备份轮换不删较新好备份', async () => {
  const f = fixture()
  try {
    const old = await f.service().run('automatic')
    assert.equal(old.ok, true, old.error)
    f.db.run("UPDATE items SET note='包含新增工作的较新内容'")
    f.setNow(1_770_000_000_000) // 时钟回拨：B 的文件名时间比 A 还旧
    const latest = await f.service().run('automatic')
    assert.equal(latest.ok, true, latest.error)
    assert.equal(f.service().latestCheckedBackup()?.relativePath, latest.relativePath, '回拨后按生成序号仍认实际较新的 B')
    const recheck = await f.service().recheckBackups()
    assert.equal(recheck.ok, true, recheck.error)
    assert.deepEqual([recheck.total, recheck.passed], [2, 2])
    assert.equal(f.service().latestCheckedBackup()?.relativePath, latest.relativePath, '重建不得用文件名墙钟时间重写已知顺序')
    const seq = (relativePath: string) => f.records().automaticChecks.find((r: { relativePath: string }) => r.relativePath === relativePath).generationSequence
    assert.ok(seq(old.relativePath!) < seq(latest.relativePath!), 'A 的序号必须先于实际较新的 B')
    // 两份好备份的 mtime 固定到最旧，成为轮换首选删除对象
    utimesSync(join(f.dir, old.relativePath!), new Date(1), new Date(1))
    utimesSync(join(f.dir, latest.relativePath!), new Date(2), new Date(2))
    f.db.run("UPDATE items SET business_date='2026-02-31'") // 之后生成的快照业务检查全失败
    for (let i = 0; i < 15; i++) {
      f.setNow(1_790_000_000_000 + i)
      const r = await f.service().run('automatic')
      assert.equal(r.ok, true, r.error)
      assert.equal(r.check?.ok, false)
    }
    assert.ok(existsSync(join(f.dir, latest.relativePath!)), '实际较新的好备份不得被轮换删除')
    assert.equal(f.service().latestCheckedBackup()?.relativePath, latest.relativePath)
  } finally { f.close() }
})

test('c2a-r1 I01 无序号旧文件一律排在有序号文件之前，有序号文件保留原相对先后', async () => {
  const f = fixture()
  try {
    // H：升级前的旧版备份，只在旧式 automatic 指针里有记录（无序号/摘要），本版第一次备份时登记
    const h = 'auto-2026-10-08-1779999999999.db'
    await f.legacyFiles([h])
    f.setNow(1_780_000_000_000)
    const a = await f.service().run('automatic')
    f.setNow(1_780_000_000_010)
    const b = await f.service().run('automatic')
    f.setNow(1_780_000_000_020)
    const c = await f.service().run('automatic')
    const autoDir = join(f.dir, '备份', '自动')
    assert.deepEqual(f.records().legacyFiles, [h], '本版第一次备份把当时已有的旧版文件登记下来，新快照不在其中')
    // G：完全无记录、不在登记清单里（例如记录写失败留下的文件）
    const g = 'auto-2026-10-08-1780000000030.db'
    copyFileSync(join(f.dir, b.relativePath!), join(autoDir, g))
    const stored = f.records()
    f.save({ ...stored, automatic: { businessDate: '2026-10-08', lastSuccessAtMs: 1_779_999_999_999, relativePath: `备份/自动/${h}` } })
    // G 没有可靠序号、也不在旧版登记清单里，无法确定先后——只报告，原记录不动
    const blockedBefore = f.meta()
    const blocked = await f.service().recheckBackups()
    assert.equal(blocked.ok, true, blocked.error)
    assert.deepEqual([blocked.total, blocked.passed, blocked.recordsWritten, blocked.rotationRestored], [5, 5, false, false])
    assert.ok(blocked.orderUncertainReasons.some(reason => reason.includes(g)), '原因要点名晚于有序号文件的无序号文件')
    assert.equal(f.meta(), blockedBefore, '顺序不确定时原记录一个字节都不改')
    // 去掉 G 后：H 有升级登记，确定最旧
    unlinkSync(join(autoDir, g))
    const recheck = await f.service().recheckBackups()
    assert.equal(recheck.ok, true, recheck.error)
    assert.deepEqual([recheck.total, recheck.passed, recheck.recordsWritten, recheck.rotationRestored], [4, 4, true, true])
    const checks = f.records().automaticChecks as { relativePath: string; generationSequence: number }[]
    assert.deepEqual(checks.map(r => basename(r.relativePath)),
      [h, basename(a.relativePath!), basename(b.relativePath!), basename(c.relativePath!)],
      '确定更早的无序号文件排最前，有序号文件保留原相对先后')
    assert.deepEqual(checks.map(r => r.generationSequence), [4, 5, 6, 7], '序号在 lastGenerationSequence=3 之上按全序续排')
    assert.equal(f.records().lastGenerationSequence, 7)
    assert.equal(f.service().latestCheckedBackup()?.relativePath, c.relativePath)
    assert.equal(f.records().automatic.check.ok, true, '旧式指针指向已核实文件时同步本次检查结果')
    // C 的记录还在、序号也在，但字节被改写——摘要失配：只报告
    writeFileSync(join(f.dir, c.relativePath!), 'not a database')
    const mismatchBefore = f.meta()
    const mismatch = await f.service().recheckBackups()
    assert.deepEqual([mismatch.orderUncertain, mismatch.recordsWritten], [true, false])
    assert.equal(f.meta(), mismatchBefore)
  } finally { f.close() }
})

test('c2a-r1 I02 带未合并 WAL 的备份判无法核实，核实前后文件清单与各文件摘要不变', async () => {
  const f = fixture()
  try {
    const backup = await f.service().run('automatic')
    const file = join(f.dir, backup.relativePath!)
    const autoDir = join(f.dir, '备份', '自动')
    // 先把坏日期写进主库（独立主库快照就是坏库）
    const edit = openDb(file)
    edit.run("UPDATE items SET business_date='2026-02-31'")
    edit.close()
    assert.equal(checkDataFile(file, { immutable: true }).ok, false, '主库独立快照应为坏库')
    // 子进程把修正写进 WAL 后直接退出：WAL 里是好内容，主库仍是坏的
    const childCode = `import {openDb} from ${JSON.stringify(new URL('../src/db.ts', import.meta.url).href)};const db=openDb(process.argv[1]);db.run("UPDATE items SET business_date='2026-10-08'");process.exit(78)`
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', childCode, file], { windowsHide: true, encoding: 'utf8', timeout: 10_000 })
    assert.equal(child.status, 78, child.stderr)
    assert.ok(existsSync(`${file}-wal`))
    assert.equal(checkDataFile(file).ok, true, '合并 WAL 视图是好的——这正是不能混口径的原因')
    if (existsSync(`${file}-shm`)) unlinkSync(`${file}-shm`) // 本测试自建的索引文件，模拟崩溃遗留 WAL
    const inventory = () => Object.fromEntries(readdirSync(autoDir).toSorted().map(n => [n, sha(join(autoDir, n))]))
    const before = inventory()
    const metaBefore = f.meta()
    const result = await f.service().recheckBackups()
    assert.deepEqual(inventory(), before, '核实不得改动目录文件清单或任何文件字节，也不得新建 -wal/-shm')
    assert.equal(result.recordsWritten, false)
    assert.equal(f.meta(), metaBefore, '有无法核实的文件时只报告，原记录不动')
    assert.equal(result.ok, true, result.error)
    assert.equal(result.total, 1)
    assert.equal(result.passed, 0)
    assert.equal(result.failed.length, 1)
    assert.equal(result.failed[0]!.fileName, basename(file))
    assert.match(result.failed[0]!.reason, /无法核实.*(wal|shm)/i, '原因须写明有未合并的旁文件')
    assert.equal(result.rotationRestored, false, '唯一备份无法核实时保持暂停')
    assert.equal(f.service().latestCheckedBackup(), null, '带未合并 WAL 的文件不得被认作好备份')
    unlinkSync(`${file}-wal`); if (existsSync(`${file}-shm`)) unlinkSync(`${file}-shm`) // 本测试自建的旁文件
    assert.equal(f.service().latestCheckedBackup(), null, '去掉旁文件后也不得凭主库摘要追认通过')
  } finally { f.close() }
})

test('c2a-r1 N01 失败返回的 total 是实际枚举数，passed 是本次已通过数', async () => {
  const f = fixture()
  try {
    await f.service().run('automatic')
    f.setNow(1_780_000_000_001)
    const second = await f.service().run('automatic')
    writeFileSync(join(f.dir, second.relativePath!), 'not a database') // 一好一坏共两份
    f.legacy(second.relativePath!, 1_780_000_000_001) // 旧式记录：顺序确定，才会走到写入
    const alwaysFail = Object.create(f.db)
    alwaysFail.run = () => { throw new Error('注入写失败') }
    const r = await new BackupService({ db: alwaysFail, userDataDir: f.dir, nowMs: () => 1_780_000_100_000, today: () => '2026-10-08' }).recheckBackups()
    assert.equal(r.ok, false)
    assert.equal(r.total, 2, 'total 是实际枚举到的文件数，不得把 failed 再重复计入')
    assert.equal(r.passed, 1, '失败返回同样给出本次检查通过数')
    assert.equal(r.failed.length, 1)
    // 目录枚举阶段就失败：一个文件都没枚举到
    const originalReaddir = fs.readdirSync
    fs.readdirSync = ((path: fs.PathLike, options?: unknown) => {
      if (String(path).includes('自动')) throw new Error('注入目录枚举失败')
      return (originalReaddir as (...args: unknown[]) => unknown)(path, options)
    }) as typeof fs.readdirSync
    syncBuiltinESMExports()
    try {
      const r2 = await f.service().recheckBackups()
      assert.equal(r2.ok, false)
      assert.equal(r2.total, 0, '枚举失败时实际枚举数为 0')
      assert.equal(r2.passed, 0)
    } finally { fs.readdirSync = originalReaddir; syncBuiltinESMExports() }
  } finally { f.close() }
})

test('c2a-r1 N02 空目录例外恢复可信；有文件但全部未通过或只有非备份文件时按规则区分', async () => {
  const empty = fixture()
  try {
    const r = await empty.service().recheckBackups()
    assert.equal(r.ok, true, r.error)
    assert.equal(r.total, 0)
    assert.equal(r.rotationRestored, true, '目录里没有任何自动备份文件视为无可保护对象，恢复可信（设计方定的例外）')
    assert.equal(empty.records().checksTrusted, true)
  } finally { empty.close() }
  // 只有不符合自动备份命名规则的文件同样算「没有自动备份文件」，且轮换本来也不会动它
  const stray = fixture()
  try {
    const autoDir = join(stray.dir, '备份', '自动')
    fs.mkdirSync(autoDir, { recursive: true })
    writeFileSync(join(autoDir, '说明.txt'), 'not a backup')
    const r = await stray.service().recheckBackups()
    assert.equal(r.total, 0)
    assert.equal(r.rotationRestored, true)
  } finally { stray.close() }
  // 目录里有自动备份文件、只是全部未通过：必须保持暂停
  const f = fixture()
  try {
    const bad = await f.service().run('automatic')
    writeFileSync(join(f.dir, bad.relativePath!), 'not a database')
    f.legacy(bad.relativePath!, 1_780_000_000_000)
    const before = f.meta()
    const r = await f.service().recheckBackups()
    assert.equal(r.ok, true, r.error)
    assert.equal(r.total, 1)
    assert.equal(r.passed, 0)
    assert.equal(r.recordsWritten, false, '一份都没通过时只报告')
    assert.equal(r.rotationRestored, false, '有自动备份文件但全部未通过时保持暂停')
    assert.equal(f.meta(), before)
    assert.equal(f.records().checksTrusted, undefined, '旧式记录原样保留')
    assert.equal(f.service().status().checksTrusted, false, '全部未通过时历史不可信走稳定字段')
    assert.match(f.service().status().rotationPausedReason ?? '', /不可信|轮换/)
  } finally { f.close() }
})

test('c2a-r1 接口清单写明核实口径、失败统计、空目录例外与并发边界', () => {
  const text = readFileSync(new URL('../../docs/history/p4/1.4.3/1.4.3-C-数据完整性-说明.md', import.meta.url), 'utf8')
  const section = text.split('## 第二段-a')[1] ?? ''
  assert.match(section, /独立单文件快照|immutable/, '现存备份按独立单文件快照核实')
  assert.match(section, /wal|shm/i, '无法核实的旁文件规则要写清')
  assert.match(section, /设计方/, '空目录例外要注明来自设计方决定')
  assert.match(section, /本次.*(检查|核实)通过|本次检查通过/, 'passed 口径要写明是本次检查通过数')
  assert.match(section, /实际枚举/, 'total 口径要写明是实际枚举到的文件数')
  assert.match(section, /同实例.*互斥|互斥.*同实例/, '互斥边界')
  assert.match(section, /跨实例.*不互斥|不互斥/, '跨实例不互斥边界')
  assert.match(section, /directory=true[^|\n]*目录|核实目录/, 'realPhotoPathInside 目录返回说明')
  assert.match(section, /running[^|\n]*不|不覆盖/, 'status().running 不覆盖 recheck')
})

for (const mode of ['duplicate-sha', 'duplicate-sequence', 'duplicate-file-sequence', 'missing-original-sequence', 'missing-original-sequence-no-tie', 'identical-record', 'identity-mismatch'] as const) {
  test(`c2a-r2 ${mode} 写入新记录但暂停轮换，15 份坏备份后实际最近好备份仍在`, async () => {
    const f = fixture()
    try {
      const a = await f.service().run('automatic')
      f.db.run("UPDATE items SET note='实际最近的好内容 B'")
      f.setNow(1_770_000_000_000)
      const b = await f.service().run('automatic')
      const stored = f.records(), [ra, rb] = stored.automaticChecks
      if (mode === 'duplicate-sha') {
        stored.automaticChecks.push({ ...rb, sha256: '0'.repeat(64), generationSequence: 200 })
        stored.lastGenerationSequence = 200
      } else if (mode === 'duplicate-sequence') {
        stored.automaticChecks.push({ ...rb, generationSequence: 0 })
      } else if (mode === 'duplicate-file-sequence') {
        ra.generationSequence = rb.generationSequence = 1
        stored.automaticChecks = [rb, ra]
      } else if (mode === 'missing-original-sequence' || mode === 'missing-original-sequence-no-tie') {
        delete ra.generationSequence
        stored.automaticChecks = mode === 'missing-original-sequence' ? [rb, ra] : [ra, rb]
      } else if (mode === 'identical-record') {
        stored.automaticChecks.push({ ...rb })
      } else {
        ra.sha256 = '0'.repeat(64)
      }
      f.save(stored)
      const before = f.meta()
      const recheck = await f.service().recheckBackups()
      assert.equal(recheck.ok, true, recheck.error)
      assert.deepEqual([recheck.total, recheck.passed], [2, 2])
      assert.equal(recheck.orderUncertain, true)
      assert.ok(recheck.orderUncertainReasons.length > 0, '返回可供界面展示的冲突原因')
      if (mode.startsWith('missing-original-sequence')) assert.ok(recheck.orderUncertainReasons.some(reason => /缺少原始.*generationSequence/.test(reason)))
      assert.deepEqual([recheck.recordsWritten, recheck.rotationRestored], [false, false], 'r3：顺序不确定时只报告')
      assert.equal(f.meta(), before, '原记录一个字节都不改：冲突证据留给下次核实')
      const again = await f.service().recheckBackups()
      assert.deepEqual([again.orderUncertain, again.recordsWritten], [true, false], '再次核实看到的仍是同一份冲突证据')
      assert.equal(f.meta(), before)
      // 原记录不动，保护对象就和不调用核实时完全一样：实际最近的好备份 B
      assert.equal(f.service().latestCheckedBackup()?.relativePath, b.relativePath)
      utimesSync(join(f.dir, a.relativePath!), new Date(1), new Date(1))
      utimesSync(join(f.dir, b.relativePath!), new Date(2), new Date(2))
      f.db.run("UPDATE items SET business_date='2026-02-31'")
      for (let i = 0; i < 15; i++) {
        f.setNow(1_790_000_000_000 + i)
        const r = await f.service().run('automatic')
        assert.equal(r.ok, true, r.error)
        assert.equal(r.check?.ok, false)
      }
      assert.ok(existsSync(join(f.dir, b.relativePath!)), '实际最近的好备份 B 必须保留')
      assert.equal(f.service().latestCheckedBackup()?.relativePath, b.relativePath)
      // 轮换跑过之后再核实：不管此时判为确定还是不确定，都不得改保护对象
      await f.service().recheckBackups()
      assert.equal(f.service().latestCheckedBackup()?.relativePath, b.relativePath)
    } finally { f.close() }
  })
}

test('c2a-r3 旁文件挡住核实时只报告，旁文件消失后再核实保持原生成顺序', async () => {
  const f = fixture()
  try {
    const a = await f.service().run('automatic')
    f.db.run("UPDATE items SET note='实际最近的好内容 B'")
    f.setNow(1_770_000_000_000) // 回拨：B 的文件名时间早于 A
    const b = await f.service().run('automatic')
    const files = [a, b].map(r => join(f.dir, r.relativePath!))
    for (const file of files) writeFileSync(`${file}-wal`, '本测试合成的旁文件') // 只做存在性判定，不会被打开
    const before = f.meta()
    const first = await f.service().recheckBackups()
    assert.deepEqual([first.ok, first.total, first.passed, first.failed.length, first.recordsWritten, first.rotationRestored], [true, 2, 0, 2, false, false])
    assert.equal(f.meta(), before, '无法核实时原序号原样保留')
    for (const file of files) unlinkSync(`${file}-wal`)
    const second = await new BackupService({ db: f.db, userDataDir: f.dir, nowMs: () => 1_780_000_100_000, today: () => '2026-10-08' }).recheckBackups()
    assert.deepEqual([second.ok, second.passed, second.orderUncertain, second.recordsWritten], [true, 2, false, true])
    assert.equal(f.service().latestCheckedBackup()?.relativePath, b.relativePath, '不得按文件名墙钟重排')
    utimesSync(files[0]!, new Date(1), new Date(1))
    utimesSync(files[1]!, new Date(2), new Date(2))
    f.db.run("UPDATE items SET business_date='2026-02-31'")
    for (let i = 0; i < 15; i++) {
      f.setNow(1_790_000_000_000 + i)
      assert.equal((await f.service().run('automatic')).check?.ok, false)
    }
    assert.ok(existsSync(files[1]!), '实际最近的好备份 B 必须保留')
  } finally { f.close() }
})

test('c2a-r2 counter 上界整体失败且原记录字节不变；恰好有空间时正常续排', async () => {
  const f = fixture()
  try {
    await f.service().run('automatic')
    f.setNow(1_780_000_000_001)
    await f.service().run('automatic')
    for (const counter of [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER - 1]) {
      f.save({ ...f.records(), lastGenerationSequence: counter })
      const before = f.meta()
      const result = await f.service().recheckBackups()
      assert.equal(result.ok, false, '不能写出非安全整数序号')
      assert.equal(result.rotationRestored, false)
      assert.deepEqual([result.total, result.passed], [2, 2])
      assert.match(result.error ?? '', /序号.*(空间|上界)/)
      assert.equal(f.meta(), before, '上界失败时原记录字节不变')
    }
    f.save({ ...f.records(), lastGenerationSequence: Number.MAX_SAFE_INTEGER - 2 })
    const result = await f.service().recheckBackups()
    assert.equal(result.ok, true, result.error)
    assert.equal(result.rotationRestored, true)
    assert.equal(f.records().lastGenerationSequence, Number.MAX_SAFE_INTEGER)
    // 原检查字段损坏会被兼容读取忽略，但原序号与文件身份仍符合本单可靠证据定义。
    const raw = f.records()
    raw.lastGenerationSequence = 0
    raw.automaticChecks[0].check = null
    raw.automaticChecks[0].generationSequence = Number.MAX_SAFE_INTEGER
    raw.automaticChecks[1].generationSequence = 2
    f.save(raw)
    const before = f.meta()
    const fromRaw = await f.service().recheckBackups()
    assert.equal(fromRaw.ok, false, '原始可靠序号也必须参与上界检查，不能只用读取层保留下来的 counter')
    assert.equal(f.meta(), before)
  } finally { f.close() }
})

test('c2a-r2 R1-N01 核实调用合同逐份显式传 immutable:true（单参数变异必须失败）', () => {
  // 模块 mock 在独立子进程中启用，不改变全量测试入口，也不影响真实 WAL/只读回归。
  const dir = mkdtempSync(join(tmpdir(), 'p143c-immutable-contract-'))
  const code = `
    import { mock } from 'node:test';
    import assert from 'node:assert/strict';
    import { mkdirSync, writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    const calls = [];
    mock.module(${JSON.stringify(new URL('../src/service/check-data.ts', import.meta.url).href)}, {
      namedExports: { checkDataFile: (path, options) => { calls.push({ path, options }); return { ok: true, totalIssues: 0, issues: [] }; } }
    });
    const { BackupService } = await import(${JSON.stringify(new URL('../src/backup.ts', import.meta.url).href)});
    const dir = process.argv[1], autoDir = join(dir, '备份', '自动');
    mkdirSync(autoDir, { recursive: true });
    for (let i = 1; i <= 2; i++) writeFileSync(join(autoDir, 'auto-2026-10-08-' + i + '.db'), '独立合同合成字节');
    const db = { get: () => undefined, run: () => {} };
    const service = new BackupService({ db, userDataDir: dir, nowMs: () => 100, today: () => '2026-10-08' });
    const result = await service.recheckBackups();
    assert.equal(result.ok, true, result.error);
    assert.equal(calls.length, 2);
    for (const call of calls) assert.deepEqual(call.options, { immutable: true, templateRoot: join(dir, '模板') }, '核实必须显式传 immutable:true 和 userData 模板路径');
  `
  try {
    const child = spawnSync(process.execPath, ['--experimental-test-module-mocks', '--input-type=module', '-e', code, dir],
      { windowsHide: true, encoding: 'utf8', timeout: 15_000 })
    assert.equal(child.status, 0, `${child.stdout}\n${child.stderr}\n${child.error?.message ?? ''}`)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('c2a-r3 接口清单写明只报告规则与 recordsWritten', () => {
  const text = readFileSync(new URL('../../docs/history/p4/1.4.3/1.4.3-C-数据完整性-说明.md', import.meta.url), 'utf8')
  const section = text.split('## 第二段-a r3')[1] ?? ''
  assert.ok(section.length > 0, '交付说明缺少第二段-a r3 一节')
  assert.match(section, /recordsWritten/)
  assert.match(section, /orderUncertainReasons/)
  assert.match(section, /只报告/)
  assert.match(section, /原始.*generationSequence/)
})

test('c2a-r2 可靠序号加无摘要旧记录及无记录文件可恢复，确定更早的旧文件排最旧', async () => {
  const f = fixture()
  try {
    // r4：无序号文件靠升级登记确定更旧；文件名时间故意比 A、B 都晚，证明不看墙钟
    const legacy = '备份/自动/auto-2026-10-08-1790000000000.db'
    const unrecorded = '备份/自动/auto-2026-10-08-1790000000001.db'
    await f.legacyFiles([basename(legacy), basename(unrecorded)])
    const a = await f.service().run('automatic')
    f.setNow(1_770_000_000_000)
    const b = await f.service().run('automatic')
    const stored = f.records()
    stored.automaticChecks.push({ lastSuccessAtMs: 1_790_000_000_000, relativePath: legacy, check: stored.automaticChecks[0].check })
    f.save(stored)
    const result = await f.service().recheckBackups()
    assert.equal(result.ok, true, result.error)
    assert.equal(result.orderUncertain, false)
    assert.deepEqual(result.orderUncertainReasons, [])
    assert.equal(result.rotationRestored, true)
    assert.deepEqual(f.records().automaticChecks.map((r: { relativePath: string }) => r.relativePath), [legacy, unrecorded, a.relativePath, b.relativePath])
    assert.equal(f.service().latestCheckedBackup()?.relativePath, b.relativePath)
  } finally { f.close() }
})

test('c2a-r4 升级＋回拨＋记录写失败：未登记的无记录文件只报告，不恢复轮换，B 保留', async () => {
  const f = fixture()
  try {
    const c = 'auto-2026-10-08-1760000000000.db'
    await f.legacyFiles([c])
    f.setNow(1_780_000_000_000)
    const a = await f.service().run('automatic')
    assert.equal(f.records().checksTrusted, false, '旧版历史未核实，轮换暂停')
    f.db.run("UPDATE items SET note='实际最近的好内容 B'")
    f.setNow(1_770_000_000_000) // 回拨：B 的文件名时间早于 A、晚于 C
    const b = await f.service().run('automatic')
    // 等价于 B 的记录写失败：文件已发布，记录里没有它
    const stored = f.records()
    stored.automaticChecks = stored.automaticChecks.filter((r: { relativePath: string }) => r.relativePath !== b.relativePath)
    f.save(stored)
    const before = f.meta()
    const r = await f.service().recheckBackups()
    assert.deepEqual([r.ok, r.total, r.passed, r.orderUncertain, r.recordsWritten, r.rotationRestored], [true, 3, 3, true, false, false])
    assert.ok(r.orderUncertainReasons.some(reason => reason.includes(basename(b.relativePath!))))
    assert.equal(f.meta(), before)
    f.db.run("UPDATE items SET business_date='2026-02-31'")
    for (let i = 0; i < 15; i++) {
      f.setNow(1_790_000_000_000 + i)
      assert.equal((await f.service().run('automatic')).check?.ok, false)
    }
    assert.ok(existsSync(join(f.dir, b.relativePath!)), '实际最近的好备份 B 必须保留')
    assert.ok(existsSync(join(f.dir, a.relativePath!)))
  } finally { f.close() }
})

test('c2a-r5 只有旧版文件时恢复轮换，旧版文件从不自动删除也不占保留份数', async () => {
  const f = fixture()
  try {
    const names = ['auto-2026-10-08-1760000000000.db', 'auto-2026-10-08-1760000000001.db', 'auto-2026-10-08-1760000000002.db']
    await f.legacyFiles(names)
    const r = await f.service().recheckBackups()
    assert.deepEqual([r.ok, r.total, r.passed, r.recordsWritten, r.rotationRestored], [true, 3, 3, true, true])
    assert.deepEqual(f.records().legacyFiles, names)
    const autoDir = join(f.dir, '备份', '自动')
    names.forEach((name, i) => utimesSync(join(autoDir, name), new Date(i + 1), new Date(i + 1)))
    f.db.run("UPDATE items SET business_date='2026-02-31'")
    for (let i = 0; i < 15; i++) {
      f.setNow(1_790_000_000_000 + i)
      assert.equal((await f.service().run('automatic')).check?.ok, false)
    }
    for (const name of names) assert.ok(existsSync(join(autoDir, name)), `旧版之间先后不可靠，${name} 不得被删`)
    // 有了本版更新的好备份后，旧版仍不删；本版文件照常按保留份数轮换
    f.db.run("UPDATE items SET business_date='2026-10-08'")
    f.setNow(1_790_000_001_000)
    const good = await f.service().run('automatic')
    assert.equal(good.check?.ok, true)
    assert.equal(f.service().latestCheckedBackup()?.relativePath, good.relativePath)
    assert.ok(names.every(name => existsSync(join(autoDir, name))), '登记的旧版文件从不自动删除')
    const current = readdirSync(autoDir).filter(n => n.endsWith('.db') && !names.includes(n))
    assert.equal(current.length, 14, '本版文件保留 14 份，旧版不占份数')
    assert.ok(existsSync(join(f.dir, good.relativePath!)))
  } finally { f.close() }
})

test('c2a-r5 登记的旧版文件在核实前被换成较新内容：核实后 15 份坏备份轮换不删它', async () => {
  const f = fixture()
  try {
    const c = 'auto-2026-10-08-1799999999999.db'
    await f.legacyFiles([c])
    f.db.run("UPDATE items SET note='A 内容'")
    f.setNow(1_780_000_000_000)
    const a = await f.service().run('automatic')
    assert.deepEqual(f.records().legacyFiles, [c])
    // 再出一份带较新内容 B 的独立快照，原样覆盖到 C 的名字上（A 里没有 B）
    f.db.run("UPDATE items SET note='最新内容 B'")
    f.setNow(1_780_000_000_500)
    const tmp = await f.service().run('manual')
    const autoDir = join(f.dir, '备份', '自动')
    copyFileSync(join(f.dir, tmp.relativePath!), join(autoDir, c))
    const r = await f.service().recheckBackups()
    assert.deepEqual([r.ok, r.total, r.passed, r.recordsWritten, r.rotationRestored], [true, 2, 2, true, true])
    f.db.run("UPDATE items SET business_date='2026-02-31'")
    for (let i = 0; i < 15; i++) {
      f.setNow(1_790_000_000_000 + i)
      assert.equal((await f.service().run('automatic')).check?.ok, false)
    }
    assert.ok(existsSync(join(autoDir, c)), '装着较新内容 B 的旧版名文件不得被轮换删除')
    assert.ok(existsSync(join(f.dir, a.relativePath!)), '最近好备份 A 受保护')
  } finally { f.close() }
})

for (const mode of ['mixed', 'object', 'handoff'] as const) {
  test(`c2a-r6 ${mode} 旧版登记损坏或缺失时核实只报告，不洗掉旧版保护，较新内容所在旧版文件保留`, async () => {
    const f = fixture()
    try {
      const c = 'auto-2026-10-08-1799999999999.db'
      await f.legacyFiles([c])
      f.db.run("UPDATE items SET note='A 内容'")
      f.setNow(1_780_000_000_000)
      const a = await f.service().run('automatic')
      f.db.run("UPDATE items SET note='最新内容 B'")
      f.setNow(1_780_000_000_500)
      const tmp = await f.service().run('manual')
      const autoDir = join(f.dir, '备份', '自动')
      copyFileSync(join(f.dir, tmp.relativePath!), join(autoDir, c))
      const first = await f.service().recheckBackups()
      assert.deepEqual([first.recordsWritten, f.records().legacyFiles], [true, [c]], '有效登记下首次核实照常重建，C 仍在登记里')
      const stored = f.records()
      stored.legacyFiles = mode === 'mixed' ? [c, 42] : mode === 'object' ? { c } : [c, 42]
      f.save(stored)
      if (mode === 'handoff') {
        // 正常手动备份经读取归一化把损坏登记落盘成 null，C/A 的相符摘要与序号仍在
        f.setNow(1_780_000_000_800)
        assert.equal((await f.service().run('manual')).ok, true)
        assert.equal(f.records().legacyFiles, null)
      }
      assert.equal(f.service().status().checksTrusted, false, '登记损坏：检查记录不可信')
      assert.equal(f.service().status().rotationPaused, true, '登记损坏：轮换暂停')
      const before = f.meta()
      const r = await f.service().recheckBackups()
      assert.deepEqual([r.ok, r.total, r.passed, r.orderUncertain, r.recordsWritten, r.rotationRestored], [true, 2, 2, true, false, false])
      assert.ok(r.orderUncertainReasons.some(reason => reason.includes('旧版备份清单缺失或损坏')))
      assert.equal(f.meta(), before, '只报告：原记录（含损坏的登记）字节不变')
      f.db.run("UPDATE items SET business_date='2026-02-31'")
      for (let i = 0; i < 15; i++) {
        f.setNow(1_790_000_000_000 + i)
        assert.equal((await f.service().run('automatic')).check?.ok, false)
      }
      assert.ok(existsSync(join(autoDir, c)), '装着较新内容 B 的旧版名文件不得被删')
      assert.ok(existsSync(join(f.dir, a.relativePath!)))
    } finally { f.close() }
  })
}

test('c2a-r4 升级后先做手动备份或记过错误，第一次自动备份仍登记旧版文件', async () => {
  const f = fixture()
  try {
    const old = 'auto-2026-10-08-1760000000000.db'
    await f.legacyFiles([old])
    f.setNow(1_780_000_000_000)
    const manual = await f.service().run('manual')
    assert.equal(manual.ok, true, manual.error)
    assert.deepEqual(f.records().automaticChecks, [], '手动备份写出了空的 automaticChecks')
    assert.equal(f.records().legacyFiles, null, '手动备份不登记')
    f.setNow(1_780_000_000_001)
    const auto = await f.service().run('automatic')
    assert.equal(auto.ok, true, auto.error)
    assert.deepEqual(f.records().legacyFiles, [old], '空历史仍按没有本版历史处理，旧版文件登记在册、新快照不在其中')
    assert.equal(f.service().status().checksTrusted, false, '旧版未核实，历史警告仍在')
    assert.equal(f.service().status().rotationPaused, true, '旧版未核实，轮换仍暂停')
    const r = await f.service().recheckBackups()
    assert.deepEqual([r.ok, r.total, r.passed, r.orderUncertain, r.recordsWritten, r.rotationRestored], [true, 2, 2, false, true, true])
    assert.equal(f.service().latestCheckedBackup()?.relativePath, auto.relativePath)
  } finally { f.close() }
})
