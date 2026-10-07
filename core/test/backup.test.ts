import { testTempDir as mkdtempSync } from './temp-dir-node.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openDb } from '../src/db.ts'
import { BackupService } from '../src/backup.ts'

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
    assert.equal(check.get<{ v: string }>("SELECT v FROM meta WHERE k='schema_version'")?.v, '3')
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
