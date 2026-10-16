import { testTempDir as mkdtempSync } from './temp-dir-node.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openDb } from '../src/db.ts'
import { BackupService } from '../src/backup.ts'
import { EXPECTED_SCHEMA_VERSION } from '../src/open-app-db.ts'

const SCHEMA = readFileSync(new URL('../schema/001-init.sql', import.meta.url), 'utf8')

test('backup uses SQLite backup, verifies the result, separates manual and automatic files', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'site-windows-backup-'))
  const db = openDb(join(dir, 'data.db'))
  db.exec(SCHEMA)
  db.run(
    `INSERT INTO items (id, canonical_type, canonical_status, text, business_date,
       created_at_ms, updated_at_ms, status_updated_at_ms)
     VALUES ('it-backup', 'WORK_TASK', 'OPEN', 'backup', '2026-08-25', 1, 1, 1)`,
  )
  const service = new BackupService({
    db,
    userDataDir: dir,
    nowMs: () => 1_780_000_000_000,
    today: () => '2026-08-25',
  })

  try {
    const first = service.run('manual')
    const second = service.run('manual')
    assert.strictEqual(first, second, '并发点击必须复用同一个 Promise')
    const manual = await first
    assert.equal(manual.ok, true)
    assert.equal(manual.relativePath?.startsWith('备份/手动/'), true)
    const manualFile = join(dir, manual.relativePath!.replaceAll('/', '\\'))
    assert.equal(readdirSync(join(dir, '备份', '手动')).length, 1)
    const check = openDb(manualFile, { readonly: true })
    assert.equal(check.get<{ integrity_check: string }>('PRAGMA integrity_check')?.integrity_check, 'ok')
    assert.equal(check.get<{ v: string }>("SELECT v FROM meta WHERE k='schema_version'")?.v, String(EXPECTED_SCHEMA_VERSION))
    check.close()

    const automatic = await service.runAutomatic()
    assert.equal(automatic.ok, true)
    assert.equal(automatic.relativePath?.startsWith('备份/自动/'), true)
    const skipped = await service.runAutomatic()
    assert.equal(skipped.skipped, true, '同一业务日成功后不重复自动备份')
    assert.equal(service.status().automatic.exists, true)
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('当天自动备份的文件丢了或空了：不跳过，重新备份（I09）', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'site-windows-backup-regen-'))
  const db = openDb(join(dir, 'data.db'))
  db.exec(SCHEMA)
  let now = 1_780_000_000_000
  const service = new BackupService({
    db, userDataDir: dir, nowMs: () => now, today: () => '2026-08-25',
  })
  const autoDir = join(dir, '备份', '自动')
  const autoFiles = (): string[] =>
    existsSync(autoDir) ? readdirSync(autoDir).filter(x => x.endsWith('.db')) : []
  try {
    /* 1. 当天第一份自动备份 */
    const first = await service.runAutomatic()
    assert.equal(first.ok, true)
    const firstFile = join(dir, first.relativePath!.replaceAll('/', '\\'))
    assert.equal(existsSync(firstFile), true)

    /* 2. 文件被删 → 记录还在说今天备过，但文件没了必须重备 */
    now += 1000
    rmSync(firstFile)
    const regen = await service.runAutomatic()
    assert.equal(regen.ok, true)
    assert.equal(regen.skipped, undefined, '文件丢了不许跳过')
    const regenFile = join(dir, regen.relativePath!.replaceAll('/', '\\'))
    assert.equal(existsSync(regenFile), true, '必须真的落一份新文件')
    assert.notEqual(regen.relativePath, first.relativePath)

    /* 3. 文件被掏空（0 字节）同样不许算数 */
    now += 1000
    writeFileSync(regenFile, '')
    const regen2 = await service.runAutomatic()
    assert.equal(regen2.ok, true)
    assert.equal(regen2.skipped, undefined, '0 字节文件不许跳过')
    assert.equal(existsSync(join(dir, regen2.relativePath!.replaceAll('/', '\\'))), true)

    /* 文件好好在的时候还是跳过——别矫枉过正成天备份 */
    const still = await service.runAutomatic()
    assert.equal(still.skipped, true)
    assert.equal(autoFiles().length, 2, '删掉那份被清走，剩掏空那份和最新那份')
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

/* R3：存在且非空只是廉价预检。复用当天自动备份记录之前必须先轻量校验——
 * 只读打开、schema_version 正确、PRAGMA quick_check 为 ok。
 * 三种坏法（非数据库字节、版本不对、页损坏）都要重建，重建成功后原因进 warnings。
 * 同一份文件（路径+大小+mtime 不变）本进程只校验一次。 */
test('当天自动备份被换成坏文件：不跳过、重建、warnings 留原因（R3）', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'site-windows-backup-bad-'))
  const db = openDb(join(dir, 'data.db'))
  db.exec(SCHEMA)
  let now = 1_780_000_000_000
  const service = new BackupService({
    db, userDataDir: dir, nowMs: () => now, today: () => '2026-08-25',
  })
  const abs = (rel: string) => join(dir, rel.replaceAll('/', '\\'))
  const expectRebuild = async (why: string) => {
    now += 1000
    const r = await service.runAutomatic()
    assert.equal(r.ok, true, why)
    assert.equal(r.skipped, undefined, `${why}：坏文件不许跳过`)
    const st = service.status()
    /* S4：重备成功属「已生成但有警告」——原因进 warnings，不占用 lastError */
    assert.equal(st.lastError, null, `${why}：重备成功不算失败`)
    assert.ok(st.warnings.some(w => w.kind === 'rebacked'), `${why}：warnings 必须留原因给设置页`)
    return abs(r.relativePath!)
  }
  try {
    /* 先产一份真备份 */
    const first = await service.runAutomatic()
    assert.equal(first.ok, true)
    let current = abs(first.relativePath!)

    /* 1) 被换成非数据库内容（终验 R3 的实际场景：14 字节「not a database」） */
    writeFileSync(current, 'not a database')
    current = await expectRebuild('非数据库内容')

    /* 2) 仍是 SQLite 但 schema_version 不对 */
    const wrong = openDb(current)
    try { wrong.exec("UPDATE meta SET v='0' WHERE k='schema_version'") } finally { wrong.close() }
    current = await expectRebuild('schema 版本不对')

    /* 3) 版本对但页损坏——把 items 根页的细胞数改成 0xffff，quick_check 必不过 */
    const peek = openDb(current, { readonly: true })
    const rootpage = peek.get<{ r: number }>("SELECT rootpage AS r FROM sqlite_master WHERE name='items'")!.r
    const pageSize = peek.get<{ page_size: number }>('PRAGMA page_size')!.page_size
    peek.close()
    const bytes = readFileSync(current)
    bytes.writeUInt16BE(0xffff, (rootpage - 1) * pageSize + 3)
    writeFileSync(current, bytes)
    current = await expectRebuild('完整性不过')

    /* 4) 正常文件照旧跳过（这次校验过一遍、缓存 ok） */
    const ok1 = await service.runAutomatic()
    assert.equal(ok1.skipped, true, '正常备份仍跳过')

    /* 5) 同指纹（路径+大小+mtime 全同）不重复校验。直接的观察点：只要再开库
     * 做 probe，#removeSidecars 就会清掉旁边的 -wal 标记；标记还在 = 没再校验。 */
    writeFileSync(`${current}-wal`, 'probe-marker')
    const cached = await service.runAutomatic()
    assert.equal(cached.skipped, true, '同一份文件（指纹不变）进程内只校验一次')
    assert.equal(existsSync(`${current}-wal`), true,
      '指纹命中就不该再开库校验——再校验的话 sidecar 清理会把这个标记删掉')
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('failed backup removes only its partial file and leaves prior files alone', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'site-windows-backup-fail-'))
  const db = openDb(join(dir, 'data.db'))
  db.exec(SCHEMA)
  const service = new BackupService({
    db,
    userDataDir: dir,
    nowMs: () => 1_780_000_000_000,
    today: () => '2026-08-25',
  })
  db.close()
  try {
    const result = await service.run('manual')
    assert.equal(result.ok, false)
    assert.equal(readdirSync(dir).some(name => name.endsWith('.partial')), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('自动备份只保留最近 14 份，手动目录不被自动清理', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'site-windows-backup-retention-'))
  const db = openDb(join(dir, 'data.db'))
  db.exec(SCHEMA)
  let day = 1
  let now = 1_780_000_000_000
  const service = new BackupService({
    db, userDataDir: dir, nowMs: () => now,
    today: () => `2026-08-${String(day).padStart(2, '0')}`,
  })
  try {
    for (let i = 0; i < 15; i++) {
      const result = await service.run('automatic')
      assert.equal(result.ok, true)
      day++
      now += 86_400_000
    }
    const manual = await service.run('manual')
    assert.equal(manual.ok, true)
    assert.equal(readdirSync(join(dir, '备份', '自动')).filter(x => x.endsWith('.db')).length, 14)
    assert.equal(readdirSync(join(dir, '备份', '手动')).filter(x => x.endsWith('.db')).length, 1)
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

/* 以下三条补的是验收矩阵里点名缺的「备份校验及重命名失败」。
 *
 * 共同的判据只有一条：**失败必须能被上层看出来**。
 * `run()` 失败时是正常 resolve 出 `{ ok:false }`，不抛——
 * 所以「只 await 不看 ok」的调用方会把失败读成成功，那正是设置页原先的毛病。 */

test('备份失败时 ok 为 false 且带上原因，lastError 落库可被设置页读到', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'site-windows-backup-err-'))
  const db = openDb(join(dir, 'data.db'))
  db.exec(SCHEMA)
  const service = new BackupService({
    db, userDataDir: dir,
    nowMs: () => 1_780_000_000_000,
    today: () => '2026-08-25',
  })
  db.close()      // 句柄关掉 → backupTo 必失败
  try {
    const result = await service.run('manual')

    assert.equal(result.ok, false, '失败必须是 ok:false，不是抛异常')
    assert.equal(typeof result.error, 'string')
    assert.ok((result.error ?? '').length > 0, '必须带得出原因，否则界面只能说「失败了」')

    /* 这里不查 `status()`：库句柄已经关掉，读 meta 会抛。
     * `lastError` 落库那条由下面的重命名失败用例验——那个用例的库是开着的。 */
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('目标文件名被目录占住时重命名失败，不留 partial，也不产出半成品 .db', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'site-windows-backup-rename-'))
  const db = openDb(join(dir, 'data.db'))
  db.exec(SCHEMA)
  const now = 1_780_000_000_000
  const service = new BackupService({
    db, userDataDir: dir, nowMs: () => now, today: () => '2026-08-25',
  })
  try {
    /* 文件名是 `manual-<业务日>-<now>.db`，时钟是注入的，所以能精确算出来
     * 并提前用一个**目录**把它占掉——rename 到已存在的目录必然失败。 */
    const manualDir = join(dir, '备份', '手动')
    mkdirSync(manualDir, { recursive: true })
    mkdirSync(join(manualDir, `manual-2026-08-25-${now}.db`))

    const result = await service.run('manual')

    assert.equal(result.ok, false, '重命名失败必须报失败')
    assert.equal(
      readdirSync(manualDir).some(name => name.endsWith('.partial')), false,
      'partial 必须被清掉，否则下次跑会撞上它',
    )
    const status = service.status()
    assert.equal(status.manual.exists, false, '失败不许把「上次备份」标成有')
    assert.ok(status.lastError, 'lastError 必须落库，设置页要显示它')
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('校验不过的备份不许改名成正式文件', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'site-windows-backup-verify-'))
  const db = openDb(join(dir, 'data.db'))
  db.exec(SCHEMA)
  /* 换掉 db 的 `backupTo`，让它写出一个能建成但**校验过不去**的文件。
   * 其余方法照常走真库（meta 读写还要用），所以是覆盖一个方法，不是整个替身。
   * 这一步测的是顺序：**verify 必须在 rename 之前**。 */
  const service = new BackupService({
    db: { ...db, backupTo: async (path: string) => { writeFileSync(path, 'not a sqlite file') } },
    userDataDir: dir,
    nowMs: () => 1_780_000_000_000,
    today: () => '2026-08-25',
  })
  try {
    const result = await service.run('manual')

    assert.equal(result.ok, false, '校验不过就必须失败')
    const manualDir = join(dir, '备份', '手动')
    const files = existsSync(manualDir) ? readdirSync(manualDir) : []
    assert.equal(files.filter(x => x.endsWith('.db')).length, 0,
      '校验不过的文件绝不许出现在正式名字下 —— 那会被当成一份可用备份')
    assert.equal(files.some(x => x.endsWith('.partial')), false)
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
