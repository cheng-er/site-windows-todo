/* 数据库迁移：schema v1 → v2
 *
 *   npm run db:migrate -- <数据库文件路径> [--dry-run]
 *   （即 node --experimental-strip-types core/migrate/v1-to-v2.ts <路径> [--dry-run]）
 *
 * v2 只加一列：`items.domain`（归属，'work' 工程 / 'daily' 日常，本地字段，不同步）。
 * 程序打开库时版本不对就拒开、**不自动迁移**（`core/src/open-app-db.ts`）——
 * 迁移要有自己的一步、自己的备份、自己的对拍，就是这个文件。
 *
 * ## 流程
 *
 * 1. **路径必须显式给出**，没有默认值：防止误迁正式库。
 * 2. **确认没被占用**，分两层：
 *    a. **先只看文件系统**（返工 r1 / 终验 D1）：库旁边有 `-wal` / `-shm` / `-journal` 任何一个，
 *       就在用 SQLite 打开之前拒绝，所有模式都一样。工程记录开着时 `-wal` 一定在；
 *       软件异常退出后也会留下已提交、还没并回主文件的 `-wal`——这时哪怕只是打开再关闭，
 *       SQLite 也会把它并回主文件，等于改了原库。所以这种状态一律不打开，请用户让工程记录自己收拾好。
 *    b. 再用独占锁打开（`main.locking_mode = EXCLUSIVE` ＋ `BEGIN IMMEDIATE`，不等待）：
 *       挡住「a 查完之后、打开之前」恰好有人打开的情况。拿到之后**一直持有到结束**：
 *       迁移过程中工程记录也打不开这个库。
 * 3. **认库**：只接受 v1。已经是 v2 → 说明一句、退出码 0、不做任何改动；
 *    其他版本、不是本软件的库、版本号写着 1 但 items 表结构不是 v1 的 → 拒绝。
 *    原库自己就过不了 integrity_check / foreign_key_check 的也拒绝：那样的库迁完对拍必然不过，
 *    不如在动它之前就停。
 * 4. **备份**：SQLite 在线备份 API，写到库所在目录的 `备份\迁移前\<库名>-v1-<时间>.db`；
 *    先写 `.partial`，校验（能打开、integrity_check、items 行数、版本 1）通过才改成正式名。
 * 5. **迁移**：一个事务里加列 ＋ 改 schema_version，任何一步失败整体回滚。
 * 6. **对拍**（迁移后的库 vs 备份，备份以只读方式 ATTACH 进来）：
 *    items 原有列逐条逐值，**无损**比较：`typeof` 相同且 `a.x IS b.x COLLATE BINARY`
 *    （TEXT / BLOB 按完整字节比，REAL 按双精度原值比，不经过任何文本转换）。
 *    以前用 `quote()` 转成文本再比，遇到文本里的 U+0000 会截断（终验 D2），已弃用。
 *    另有：新列全是 'work'、其他表行数、meta 除版本号外不变（同样无损）、integrity_check、
 *    foreign_key_check、items 的 table_info 与用 `002-frozen-v2.sql` 新建的 v2 库一致
 *    （**不比 sqlite_master 原文**，加列后原文本来就不同）、备份文件在对拍前后字节不变。
 *    对拍不通过：**不自动覆盖任何文件**，报错并写清怎么从备份恢复。
 *
 * `--dry-run`：拿到锁、认完库之后，用在线备份 API 把原库复制到临时目录，随即放开原库；
 * 在副本上把上面 2–6 完整跑一遍，结束后删掉临时目录，只留屏幕上的报告。
 *
 * **「没有改动」是核对出来的，不是写死的**：试运行、已是 v2、各种拒绝，这些本不该碰原库的路径，
 * 开始前先只用文件系统记下原库和三个伴随文件的状态（在不在、大小、SHA-256），结束时再核对一次。
 * 一致才说「已核对：原库文件没有改动」；不一致就逐项报告，退出码 5。
 *
 * ## 为什么放这里、为什么是 .ts
 *
 * `db:import` / `db:verify` 都在 `core/import/`，数据库工具归 core；迁移单独一个目录，
 * 以后 v2 → v3 也放这里。用 `.ts` ＋ `--experimental-strip-types`（同 `soak:check` /
 * `cutover:check`），是为了直接引用 `core/src` 的 `EXPECTED_SCHEMA_VERSION`，
 * 并让 `node --test` 能 import 进来测。
 *
 * 这里直接用 `node:sqlite`，不走 `core/src/db.ts` 的 `openDb`：`openDb` 一打开就设
 * `journal_mode = WAL`——对一个还没认出来的文件，那一句就是写（非 WAL 的外来库会被改成 WAL）。
 * 占用检查和认库必须在任何写之前，所以要自己控制 PRAGMA 的顺序。
 * 「只准 db.ts 用 node:sqlite」那条边界管的是 `core/src` 和 `main/src`（进包的代码），
 * 与 `core/import/*.mjs` 这类开发期工具的做法一致。
 *
 * ## 退出码
 *
 *   0 迁移完成 / 试运行通过 / 已经是 v2（后两者已核对原库没变）
 *   1 拒绝或中止，已核对原库没变（有伴随文件、被占用、不是 v1、备份失败……）
 *   2 用法不对
 *   3 迁移失败，已整体回滚，数据库仍是 v1
 *   4 迁移已提交但对拍不通过：没有自动恢复，按提示从备份恢复
 *   5 本不该改动原库的路径上，核对发现原库文件或伴随文件有变化（逐项列在输出里）
 */

import { DatabaseSync, backup } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
// 迁移永久冻结在本地 schema 2，不能随应用版本前进。
const EXPECTED_SCHEMA_VERSION = 2

export const FROM_VERSION = '1'
export const TO_VERSION = '2'

/** 加列语句。列定义必须与 `core/schema/002-frozen-v2.sql` 里 items.domain 那一行逐字一致
 *  （`core/test/migrate-v1-to-v2.test.ts` 守着）。
 *  **迁移冻结在 v2**：以后 001-init.sql 再升版本，这句也不跟着改。 */
export const ADD_DOMAIN_COLUMN_SQL =
  "ALTER TABLE items ADD COLUMN domain TEXT NOT NULL DEFAULT 'work' " +
  "CHECK (domain IN ('work','daily') AND (canonical_type <> 'SITE_ISSUE' OR domain = 'work'))"

/** v1 的 items 列，按建表顺序。版本号写着 1、结构却不是这样的库，一律不认。 */
export const V1_ITEM_COLUMNS: readonly string[] = [
  'id', 'canonical_type', 'canonical_status', 'text', 'business_date', 'created_by',
  'created_at_ms', 'updated_at_ms', 'status_updated_at_ms',
  'due_at', 'due_updated_at_ms', 'remind_at', 'remind_updated_at_ms',
  'photos', 'category', 'result', 'closed_at_ms', 'closed_by',
  'promoted_to', 'promoted_from', 'origin_ref', 'archived',
  'sync_rev', 'sj_last_status',
  'severity', 'priority', 'tags', 'next_steps', 'note', 'my_day_date', 'repeat_rule',
]

export const EXIT = { OK: 0, REFUSED: 1, USAGE: 2, ROLLED_BACK: 3, VERIFY_FAILED: 4, SOURCE_CHANGED: 5 } as const

/** SQLite 放在库旁边的三个伴随文件。存在任何一个，就不用 SQLite 打开原库。 */
export const SIDECAR_SUFFIXES = ['-wal', '-shm', '-journal'] as const

// CLI / node --test 惰性读取相邻 SQL；打包调用方注入内联文本。
const defaultInitSql = (): string => readFileSync(new URL('../schema/002-frozen-v2.sql', import.meta.url), 'utf8')

export type Outcome = 'migrated' | 'dry-run-ok' | 'already-v2' | 'refused' | 'rolled-back' | 'verify-failed'

export interface Check {
  name: string
  ok: boolean
  detail: string
}

export interface TableCount {
  table: string
  before: number
  after: number | null
}

export interface MigrateReport {
  outcome: Outcome
  exitCode: number
  /** 原库的绝对路径（试运行时也是原库，不是临时副本） */
  dbPath: string
  dryRun: boolean
  fromVersion: string | null
  /** 正式迁移时的备份文件。试运行的备份在临时目录里，结束就删了，这里为 null。 */
  backupPath: string | null
  /** 试运行用的临时目录（结束时已删） */
  tempDir: string | null
  counts: TableCount[]
  checks: Check[]
  /** 本不该改动原库的路径上，结束时核对的结果；正式迁移（会改原库）为 null。 */
  sourceUnchanged: boolean | null
}

export interface MigrateHooks {
  /** 伴随文件检查之后、用 SQLite 打开原库之前调用。用来模拟「刚好这时有人打开了库」，验证加锁那一层。 */
  beforeOpen?: () => void
  /** 迁移事务里、提交之前调用。抛异常用来验证整体回滚。 */
  inTransaction?: (db: DatabaseSync) => void
  /** 提交之后、对拍之前调用。用来人为制造不一致，验证对拍能拦住。 */
  afterCommit?: (db: DatabaseSync) => void
}

export interface MigrateOptions {
  /** 冻结 v2 SQL；不传时保留 CLI 的文件读取行为。 */
  initSql?: string
  dryRun?: boolean
  /** 输出一行。默认 console.log。 */
  log?: (line: string) => void
  now?: () => Date
  /** **只给测试用**。命令行入口不会传。 */
  hooks?: MigrateHooks
}

interface Ctx {
  initSql?: string
  log: (line: string) => void
  now: () => Date
  hooks: MigrateHooks
}

interface TableInfoRow {
  cid: number
  name: string
  type: string
  notnull: number
  dflt_value: string | null
  pk: number
}

/* ── 小工具 ─────────────────────────────────────────────────── */

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e))

const ident = (name: string): string => `"${name.replaceAll('"', '""')}"`

/** SQLITE_BUSY(5) / SQLITE_LOCKED(6)，含扩展码。 */
function isBusy(e: unknown): boolean {
  const code = (e as { errcode?: unknown } | null)?.errcode
  if (typeof code === 'number' && ((code & 0xff) === 5 || (code & 0xff) === 6)) return true
  return /database is locked|database table is locked/i.test(errText(e))
}

function closeQuietly(db: DatabaseSync | null | undefined): void {
  try { db?.close() } catch { /* 已经关了或者打开就失败了 */ }
}

function unlinkQuietly(path: string): void {
  try { unlinkSync(path) } catch { /* 不存在就是想要的状态 */ }
}

/** 只读打开一个 WAL 库会在旁边留下 -wal / -shm，用完清掉（与 backup.ts 的做法一致）。 */
function removeSidecars(path: string): void {
  unlinkQuietly(`${path}-wal`)
  unlinkQuietly(`${path}-shm`)
}

/* 下面几个都带 schema 参数：对拍时备份以 `bak` 的名字 ATTACH 在同一个连接上，
 * 不写 schema 的 PRAGMA（如 integrity_check）会把附加库一起查，所以一律写明。 */

function count(db: DatabaseSync, table: string, schema = 'main'): number {
  const row = db.prepare(`SELECT COUNT(*) AS n FROM ${schema}.${ident(table)}`).get() as { n: number } | undefined
  return Number(row?.n ?? 0)
}

function tableNames(db: DatabaseSync, schema = 'main'): string[] {
  return (db.prepare(`SELECT name FROM ${schema}.sqlite_master WHERE type = 'table' ORDER BY name`).all() as { name: string }[])
    .map(r => r.name)
}

function tableInfo(db: DatabaseSync, table: string, schema = 'main'): TableInfoRow[] {
  return db.prepare(`PRAGMA ${schema}.table_info(${ident(table)})`).all() as unknown as TableInfoRow[]
}

/** table_info 里要比的几项：列序、列名、类型、非空、默认值、主键。 */
const infoKey = (rows: TableInfoRow[]): string =>
  JSON.stringify(rows.map(r => [r.cid, r.name, r.type, r.notnull, r.dflt_value, r.pk]))

/** 只用于读版本号这类短 ASCII 值。**不要拿它比内容**：node:sqlite 把 TEXT 转成 JS 字符串时，
 *  遇到 U+0000 会截断。 */
function metaValue(db: DatabaseSync, k: string, schema = 'main'): string | undefined {
  const row = db.prepare(`SELECT v FROM ${schema}.meta WHERE k = ?`).get(k) as { v: string } | undefined
  return row?.v
}

function integrity(db: DatabaseSync, schema = 'main'): string {
  const rows = db.prepare(`PRAGMA ${schema}.integrity_check`).all() as { integrity_check: string }[]
  return rows.map(r => r.integrity_check).join('；') || 'unknown'
}

function foreignKeyViolations(db: DatabaseSync, schema = 'main'): number {
  return db.prepare(`PRAGMA ${schema}.foreign_key_check`).all().length
}

/** 两个值无损相等：存储类型相同，且按 BINARY 比较相等。
 *  TEXT / BLOB 按完整字节比（含 U+0000 之后的部分），REAL 按双精度原值比，
 *  INTEGER 按 64 位整数比，NULL 与 NULL 相等。**不经过 quote()、CAST 或 hex()**。 */
const sameValue = (a: string, b: string): string =>
  `(typeof(${a}) = typeof(${b}) AND ${a} IS ${b} COLLATE BINARY)`

/**
 * 两张结构相同的表逐行逐列无损比较，返回差异说明（空数组 = 完全一致）。
 * `left` / `right` 是 schema 名（如 'main' 与 ATTACH 进来的 'bak'），按 `key` 列配对。
 *
 * 配对用 `b.key = a.key`（走主键索引；TEXT 按完整字节比）；key 列本身也在 `cols` 里再无损比一遍。
 * key 为 NULL 的行配不上对，会同时报「多出」「缺少」——宁可误报，不漏报。
 * 说明文字里的 id 只是给人看的（JS 字符串会在 U+0000 处截断），判断本身全在 SQL 里做。
 */
export function diffRowsLossless(
  db: DatabaseSync, left: string, right: string, table: string, key: string, cols: readonly string[],
): string[] {
  const L = `${left}.${ident(table)}`
  const R = `${right}.${ident(table)}`
  const k = ident(key)
  const out: string[] = []
  for (const r of db.prepare(`SELECT a.${k} AS id FROM ${L} AS a WHERE NOT EXISTS (SELECT 1 FROM ${R} AS b WHERE b.${k} = a.${k})`).all() as { id: unknown }[]) {
    out.push(`多出 ${String(r.id)}`)
  }
  for (const r of db.prepare(`SELECT b.${k} AS id FROM ${R} AS b WHERE NOT EXISTS (SELECT 1 FROM ${L} AS a WHERE a.${k} = b.${k})`).all() as { id: unknown }[]) {
    out.push(`缺少 ${String(r.id)}`)
  }
  for (const c of cols) {
    const col = ident(c)
    const rows = db.prepare(
      `SELECT a.${k} AS id, typeof(b.${col}) AS tb, typeof(a.${col}) AS ta
       FROM ${L} AS a JOIN ${R} AS b ON b.${k} = a.${k}
       WHERE NOT ${sameValue(`a.${col}`, `b.${col}`)}`,
    ).all() as { id: unknown; tb: string; ta: string }[]
    for (const r of rows) {
      out.push(`${String(r.id)}.${c}（${r.tb === r.ta ? `${r.ta}，值不同` : `类型 ${r.tb} → ${r.ta}`}）`)
    }
  }
  return out
}

/* ── 原库文件状态：只用文件系统，不经过 SQLite ──────────────── */

interface FileState {
  exists: boolean
  size: number | null
  sha256: string | null
}

type SourceSnapshot = Record<string, FileState>   // 键：'' 表示库文件本身，其余为伴随文件后缀

function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function fileState(path: string): FileState {
  let size: number
  try {
    const st = statSync(path)
    if (!st.isFile()) return { exists: true, size: null, sha256: null }
    size = st.size
  } catch {
    return { exists: false, size: null, sha256: null }
  }
  return { exists: true, size, sha256: sha256File(path) }
}

function snapshotSource(dbPath: string): SourceSnapshot {
  const snap: SourceSnapshot = { '': fileState(dbPath) }
  for (const s of SIDECAR_SUFFIXES) snap[s] = fileState(dbPath + s)
  return snap
}

const sizeText = (f: FileState): string => (f.size === null ? '' : `${f.size} 字节`)

/** 前后两次快照的差异，逐项写成人话。空数组 = 一致。 */
function snapshotDiff(dbPath: string, before: SourceSnapshot, after: SourceSnapshot): string[] {
  const out: string[] = []
  for (const key of Object.keys(before)) {
    const name = basename(dbPath) + key
    const b = before[key]!
    const a = after[key]!
    if (b.exists && !a.exists) out.push(`${name}：原来存在（${sizeText(b)}），现在不见了`)
    else if (!b.exists && a.exists) out.push(`${name}：原来不存在，现在出现了（${sizeText(a)}）`)
    else if (b.exists && (b.sha256 !== a.sha256 || b.size !== a.size)) {
      out.push(`${name}：内容变了（${sizeText(b)} → ${sizeText(a)}；SHA-256 ${b.sha256?.slice(0, 12)}… → ${a.sha256?.slice(0, 12)}…）`)
    }
  }
  return out
}

const pad2 = (n: number): string => String(n).padStart(2, '0')

/** 本地时间 `YYYYMMDD-HHmmss`，放进备份文件名。 */
function stampOf(d: Date): string {
  return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-` +
    `${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`
}

/* ── 参照：用当前 001-init.sql 新建一个内存里的 v2 库 ─────────── */

interface Reference {
  version: string | undefined
  itemsInfo: TableInfoRow[]
}

function referenceV2(initSql?: string): Reference {
  const mem = new DatabaseSync(':memory:')
  try {
    mem.exec(initSql ?? defaultInitSql())
    return { version: metaValue(mem, 'schema_version'), itemsInfo: tableInfo(mem, 'items') }
  } finally {
    mem.close()
  }
}

/* ── 占用检查 ＋ 认库 ───────────────────────────────────────── */

type Identify =
  | { kind: 'busy' }
  | { kind: 'unreadable'; reason: string }
  | { kind: 'not-ours'; reason: string }
  | { kind: 'other-version'; version: string }
  | { kind: 'unhealthy'; reason: string }
  | { kind: 'v2' }
  | { kind: 'v1'; conn: DatabaseSync; counts: Map<string, number> }

type Verdict = Exclude<Identify, { kind: 'v1' | 'busy' | 'unreadable' }> | { kind: 'v1'; counts: Map<string, number> }

/**
 * 拿独占锁并认库。**这一步不写任何东西**：只有 BEGIN / 读 / ROLLBACK。
 *
 * 认出是 v1 时连接不关、锁一直留着，交给后面的备份和迁移用；其余情况关掉再返回。
 *
 * 为什么这样能查出「工程记录开着」：WAL 模式下，打开着的连接对库文件一直持有共享锁
 * （读完也不放）。独占模式下开写事务要先拿到库文件的排他锁，有别人持有共享锁就立刻
 * 失败（busy_timeout = 0，不等）。实测：另一个进程用 openDb 打开并读过一次 → 这里报
 * `database is locked`；那个进程退出后 → 能拿到，且文件字节不变、不留 -wal / -shm。
 */
function lockAndIdentify(path: string): Identify {
  let conn: DatabaseSync | null = null
  try {
    conn = new DatabaseSync(path)                 // 打开是惰性的，这一步不读也不写
    conn.exec('PRAGMA busy_timeout = 0')
    /* 锁拿到后一直持有，直到 close。**只对 main 设**：不带 schema 的写法会连以后 ATTACH 的库
     * 一起设成独占，而对拍时要以只读方式 ATTACH 备份，只读 ＋ 独占在 WAL 库上打不开（disk I/O error）。 */
    conn.exec('PRAGMA main.locking_mode = EXCLUSIVE')
    conn.exec('BEGIN IMMEDIATE')
  } catch (e) {
    closeQuietly(conn)
    return isBusy(e) ? { kind: 'busy' } : { kind: 'unreadable', reason: errText(e) }
  }

  let verdict: Verdict
  try {
    verdict = identify(conn)
    conn.exec('ROLLBACK')                         // 只结束读事务；独占模式下文件锁仍在
  } catch (e) {
    try { conn.exec('ROLLBACK') } catch { /* 事务可能已经没了 */ }
    closeQuietly(conn)
    return isBusy(e) ? { kind: 'busy' } : { kind: 'unreadable', reason: errText(e) }
  }

  if (verdict.kind === 'v1') return { kind: 'v1', conn, counts: verdict.counts }
  closeQuietly(conn)
  return verdict
}

function identify(conn: DatabaseSync): Verdict {
  const names = tableNames(conn)
  if (!names.includes('items') || !names.includes('meta')) {
    return { kind: 'not-ours', reason: names.length === 0 ? '库里一张表都没有' : '没有 items / meta 表' }
  }
  const v = metaValue(conn, 'schema_version')
  if (v === undefined) return { kind: 'not-ours', reason: 'meta 表里没有 schema_version' }

  const cols = tableInfo(conn, 'items').map(c => c.name)
  if (v === TO_VERSION) {
    if (!cols.includes('domain')) {
      return { kind: 'not-ours', reason: 'schema_version 写着 2，但 items 表没有 domain 列' }
    }
    return { kind: 'v2' }
  }
  if (v !== FROM_VERSION) return { kind: 'other-version', version: v }

  if (cols.join(',') !== V1_ITEM_COLUMNS.join(',')) {
    return {
      kind: 'not-ours',
      reason: `schema_version 写着 1，但 items 表结构与 v1 不符（${cols.length} 列，v1 应为 ${V1_ITEM_COLUMNS.length} 列）`,
    }
  }

  /* 迁移前体检。原库自己就过不了的，迁移后的对拍也一定过不了——
   * 到那时库已经改了，不如现在就停。 */
  const integ = integrity(conn)
  if (integ !== 'ok') return { kind: 'unhealthy', reason: `integrity_check = ${integ}` }
  const fk = foreignKeyViolations(conn)
  if (fk > 0) return { kind: 'unhealthy', reason: `foreign_key_check 有 ${fk} 条违例` }

  const counts = new Map<string, number>()
  for (const t of names) counts.set(t, count(conn, t))
  return { kind: 'v1', counts }
}

/* ── 备份 ───────────────────────────────────────────────────── */

async function makeBackup(conn: DatabaseSync, dbPath: string, itemCount: number, now: Date): Promise<string> {
  const dir = join(dirname(dbPath), '备份', '迁移前')
  mkdirSync(dir, { recursive: true })
  const stem = basename(dbPath, extname(dbPath)) || basename(dbPath)
  const stamp = stampOf(now)
  let finalPath = join(dir, `${stem}-v1-${stamp}.db`)
  for (let i = 2; existsSync(finalPath) || existsSync(`${finalPath}.partial`); i++) {
    finalPath = join(dir, `${stem}-v1-${stamp}-${i}.db`)
  }
  const partial = `${finalPath}.partial`
  try {
    await backup(conn, partial)
    verifyBackupFile(partial, itemCount)
    renameSync(partial, finalPath)
  } catch (e) {
    unlinkQuietly(partial)
    removeSidecars(partial)
    throw e
  }
  return finalPath
}

function verifyBackupFile(path: string, itemCount: number): void {
  const b = new DatabaseSync(path, { readOnly: true })
  try {
    const integ = integrity(b)
    if (integ !== 'ok') throw new Error(`备份 integrity_check = ${integ}`)
    const n = count(b, 'items')
    if (n !== itemCount) throw new Error(`备份 items 行数 ${n}，原库 ${itemCount}`)
    const v = metaValue(b, 'schema_version')
    if (v !== FROM_VERSION) throw new Error(`备份 schema_version = ${v ?? '缺失'}`)
  } finally {
    b.close()
    removeSidecars(path)
  }
}

/* ── 对拍 ───────────────────────────────────────────────────── */

/**
 * 对拍。备份以**只读**方式 ATTACH 成 `bak`（URI `mode=ro`，写不进去），所有比较都在 SQL 里做，
 * 值不经过 JS 字符串，也不经过 quote() / CAST / hex()。
 */
function compareWithBackup(conn: DatabaseSync, backupPath: string, ref: Reference): Check[] {
  const checks: Check[] = []
  const add = (name: string, ok: boolean, detail: string): void => { checks.push({ name, ok, detail }) }
  const bakBefore = fileState(backupPath)

  conn.prepare('ATTACH DATABASE ? AS bak').run(`${pathToFileURL(backupPath).href}?mode=ro`)
  try {
    // 1 · items 行数
    const nBefore = count(conn, 'items', 'bak')
    const nAfter = count(conn, 'items')
    add('items 行数一致', nBefore === nAfter, `${nBefore} → ${nAfter}`)

    // 2 · items 原有列逐条逐值，无损（完整字节 ＋ 存储类型）
    const cols = tableInfo(conn, 'items', 'bak').map(c => c.name)
    const diffs = diffRowsLossless(conn, 'main', 'bak', 'items', 'id', cols)
    add(`items 原有 ${cols.length} 列逐条一致`, diffs.length === 0,
      diffs.length === 0
        ? `${nAfter} 条 × ${cols.length} 列，按存储类型 ＋ 完整字节比较`
        : `${diffs.length} 处不一致，例如：${diffs.slice(0, 5).join('；')}`)

    // 3 · 新列全是 'work'
    const notWork = Number((conn.prepare("SELECT COUNT(*) AS n FROM main.items WHERE domain IS NOT 'work'").get() as { n: number }).n)
    add("新列 domain 全部为 'work'", notWork === 0, notWork === 0 ? `${nAfter} 条` : `${notWork} 条不是 'work'`)

    // 4 · 其他表行数
    const tb = tableNames(conn, 'bak')
    const ta = tableNames(conn)
    const others = [...new Set([...tb, ...ta])].filter(t => t !== 'items').toSorted()
    const tableDiffs: string[] = []
    for (const t of others) {
      const b = tb.includes(t) ? count(conn, t, 'bak') : null
      const a = ta.includes(t) ? count(conn, t) : null
      if (b !== a) tableDiffs.push(`${t}：${b ?? '无此表'} → ${a ?? '无此表'}`)
    }
    add('其他表行数一致', tableDiffs.length === 0,
      tableDiffs.length === 0 ? `${others.length} 张表` : tableDiffs.join('；'))

    // 5 · meta：除 schema_version 外无损不变，schema_version 1 → 2
    const metaDiffs = (conn.prepare(
      `SELECT k FROM bak.meta AS b WHERE k <> 'schema_version' AND NOT EXISTS
         (SELECT 1 FROM main.meta AS a WHERE a.k = b.k AND ${sameValue('a.v', 'b.v')})
       UNION
       SELECT k FROM main.meta AS a WHERE k <> 'schema_version' AND NOT EXISTS
         (SELECT 1 FROM bak.meta AS b WHERE b.k = a.k)`,
    ).all() as { k: string }[]).map(r => r.k)
    const vb = metaValue(conn, 'schema_version', 'bak')
    const va = metaValue(conn, 'schema_version')
    add('meta 除版本号外不变，版本号 1 → 2',
      metaDiffs.length === 0 && vb === FROM_VERSION && va === TO_VERSION,
      `schema_version ${vb ?? '缺失'} → ${va ?? '缺失'}${metaDiffs.length ? `；有变化的键：${metaDiffs.join('、')}` : ''}`)

    // 6 · 7 · 完整性与外键（只查迁移后的库）
    const integ = integrity(conn)
    add('PRAGMA integrity_check', integ === 'ok', integ)
    const fk = foreignKeyViolations(conn)
    add('PRAGMA foreign_key_check', fk === 0, fk === 0 ? '无违例' : `${fk} 条违例`)

    // 8 · items 结构与新建的 v2 库一致
    const infoAfter = tableInfo(conn, 'items')
    const same = infoKey(infoAfter) === infoKey(ref.itemsInfo)
    add('items 表结构与新建 v2 库一致（table_info：列名、类型、非空、默认值）', same,
      same ? `${infoAfter.length} 列` : `迁移后 ${infoAfter.length} 列，新建 v2 ${ref.itemsInfo.length} 列，逐项有差异`)
  } finally {
    try { conn.exec('DETACH DATABASE bak') } catch { /* 没挂上就没什么可卸的 */ }
    removeSidecars(backupPath)
  }

  // 9 · 备份是恢复的依据：对拍前后它的字节不许变
  const bakAfter = fileState(backupPath)
  const bakSame = bakBefore.exists && bakAfter.exists && bakBefore.sha256 === bakAfter.sha256
  add('备份文件在对拍前后字节不变', bakSame,
    bakSame ? `SHA-256 ${bakAfter.sha256!.slice(0, 12)}…` : `SHA-256 ${bakBefore.sha256 ?? '无'} → ${bakAfter.sha256 ?? '无'}`)

  return checks
}

/* ── 输出 ───────────────────────────────────────────────────── */

function restoreHelp(dbPath: string, backupPath: string): string[] {
  const name = basename(dbPath)
  return [
    '怎么从备份恢复（本命令没有、也不会自动覆盖任何文件）：',
    '  1. 确认工程记录已完全退出（包括托盘图标）；',
    `  2. 把现在的库改名留着排查，例如改成「${name}.迁移失败」；同目录下如有「${name}-wal」「${name}-shm」，一并改名或移走；`,
    `  3. 把备份复制回原位置（PowerShell）：Copy-Item -LiteralPath "${backupPath}" -Destination "${dbPath}"`,
    '  4. 恢复出来的是 v1 库，本版程序会拒开：需要用上一版程序打开，或者查清原因后重新迁移。',
    `备份文件：${backupPath}`,
  ]
}

function printCounts(ctx: Ctx, counts: TableCount[]): void {
  ctx.log('各表行数（迁移前 → 迁移后）：')
  const w = Math.max(...counts.map(c => c.table.length))
  for (const c of counts) ctx.log(`  ${c.table.padEnd(w)}  ${c.before} → ${c.after ?? '（读不到）'}`)
}

function printChecks(ctx: Ctx, checks: Check[]): void {
  ctx.log('对拍（迁移后的库 vs 备份）：')
  for (const c of checks) ctx.log(`  ${c.ok ? '✓' : '✗'} ${c.name}（${c.detail}）`)
}

/* ── 主流程 ─────────────────────────────────────────────────── */

/**
 * 在已经拿到独占锁、认出是 v1 的连接上：备份 → 迁移 → 对拍。
 * `dryRunOf` 非空表示这是试运行的临时副本，值是原库路径（只影响提示文字）。
 * 连接由调用方关。
 */
async function migrateLocked(
  dbPath: string, conn: DatabaseSync, before: Map<string, number>,
  ctx: Ctx, ref: Reference, dryRunOf: string | null,
): Promise<Pick<MigrateReport, 'outcome' | 'exitCode' | 'backupPath' | 'counts' | 'checks'>> {
  const itemCount = before.get('items') ?? 0

  // ── 备份 ──
  let backupPath: string
  try {
    backupPath = await makeBackup(conn, dbPath, itemCount, ctx.now())
  } catch (e) {
    ctx.log(`迁移前备份失败：${errText(e)}`)
    ctx.log(dryRunOf ? '试运行中止。' : '没有迁移。')
    return { outcome: 'refused', exitCode: EXIT.REFUSED, backupPath: null, counts: [], checks: [] }
  }
  ctx.log(`备份：${backupPath}`)
  ctx.log(`  已校验：能打开、integrity_check = ok、items ${itemCount} 条与原库一致、版本 v1`)

  // ── 迁移：一个事务 ──
  try {
    conn.exec('BEGIN IMMEDIATE')
    conn.exec(ADD_DOMAIN_COLUMN_SQL)
    const r = conn.prepare("UPDATE meta SET v = ? WHERE k = 'schema_version' AND v = ?").run(TO_VERSION, FROM_VERSION)
    if (Number(r.changes) !== 1) throw new Error(`schema_version 应更新 1 行，实际 ${String(r.changes)} 行`)
    ctx.hooks.inTransaction?.(conn)
    conn.exec('COMMIT')
  } catch (e) {
    try { conn.exec('ROLLBACK') } catch { /* 事务可能已被 SQLite 自己回滚 */ }
    let stillV1 = false
    try {
      stillV1 = metaValue(conn, 'schema_version') === FROM_VERSION &&
        !tableInfo(conn, 'items').some(c => c.name === 'domain')
    } catch { /* 读不出来就当没回滚干净，走下面的恢复提示 */ }
    ctx.log(`迁移失败：${errText(e)}`)
    if (stillV1) {
      ctx.log(dryRunOf
        ? '已整体回滚。这是试运行，迁移只在临时副本上做过。'
        : '已整体回滚：数据库仍是 v1（已复核：版本号是 1，没有 domain 列），不需要恢复。')
      if (!dryRunOf) ctx.log(`迁移前的备份照样留着：${backupPath}`)
      return { outcome: 'rolled-back', exitCode: EXIT.ROLLED_BACK, backupPath, counts: [], checks: [] }
    }
    ctx.log('回滚后复核没通过，数据库状态不确定。')
    if (dryRunOf) ctx.log('这是试运行，迁移只在临时副本上做过。')
    else for (const l of restoreHelp(dbPath, backupPath)) ctx.log(l)
    return { outcome: 'verify-failed', exitCode: EXIT.VERIFY_FAILED, backupPath, counts: [], checks: [] }
  }

  ctx.hooks.afterCommit?.(conn)

  // ── 对拍 ──
  let checks: Check[]
  try {
    checks = compareWithBackup(conn, backupPath, ref)
  } catch (e) {
    checks = [{ name: '对拍本身出错', ok: false, detail: errText(e) }]
  }
  const counts: TableCount[] = [...before.entries()].map(([table, n]) => {
    let after: number | null = null
    try { after = count(conn, table) } catch { /* 表没了：对拍里会报 */ }
    return { table, before: n, after }
  })
  printCounts(ctx, counts)
  printChecks(ctx, checks)

  if (checks.every(c => c.ok)) {
    return { outcome: 'migrated', exitCode: EXIT.OK, backupPath, counts, checks }
  }
  ctx.log('✗ 对拍没通过。')
  if (dryRunOf) {
    ctx.log('这是试运行，迁移只在临时副本上做过。正式迁移会遇到同样的问题，请先别迁，把上面的输出交给维护者。')
  } else {
    ctx.log('数据库已经是迁移后的状态，备份原样保留。')
    for (const l of restoreHelp(dbPath, backupPath)) ctx.log(l)
  }
  return { outcome: 'verify-failed', exitCode: EXIT.VERIFY_FAILED, backupPath, counts, checks }
}

/** 认库结果不是 v1 时的收尾：说明原因，返回报告。 */
function notV1(id: Exclude<Identify, { kind: 'v1' }>, ctx: Ctx, base: MigrateReport): MigrateReport {
  switch (id.kind) {
    case 'v2':
      ctx.log('数据库已经是 v2，不需要迁移。')
      return { ...base, outcome: 'already-v2', exitCode: EXIT.OK, fromVersion: TO_VERSION }
    case 'busy':
      ctx.log('数据库正被占用：工程记录可能还开着。')
      ctx.log('请先完全退出工程记录（包括托盘图标），再重新运行。拒绝迁移。')
      break
    case 'unreadable':
      ctx.log(`打不开这个文件，或者它不是 SQLite 数据库：${id.reason}`)
      ctx.log('拒绝迁移。')
      break
    case 'not-ours':
      ctx.log(`这不是工程记录的 v1 数据库：${id.reason}`)
      ctx.log('拒绝迁移。')
      break
    case 'other-version':
      ctx.log(`数据库版本是 v${id.version}，本命令只迁移 v1 → v2。`)
      ctx.log('拒绝迁移。')
      return { ...base, outcome: 'refused', exitCode: EXIT.REFUSED, fromVersion: id.version }
    case 'unhealthy':
      ctx.log(`原库体检没通过：${id.reason}`)
      ctx.log('这样的库迁完对拍也过不了，所以先不动它。拒绝迁移。')
      return { ...base, outcome: 'refused', exitCode: EXIT.REFUSED, fromVersion: FROM_VERSION }
  }
  return { ...base, outcome: 'refused', exitCode: EXIT.REFUSED }
}

/** 库旁边有伴随文件时的拒绝说明。**这时还没有用 SQLite 打开过原库。** */
function sidecarRefusal(ctx: Ctx, dbPath: string, snap: SourceSnapshot): void {
  const present = SIDECAR_SUFFIXES.filter(s => snap[s]!.exists)
    .map(s => `${basename(dbPath)}${s}（${sizeText(snap[s]!) || '不是普通文件'}）`)
  ctx.log(`数据库旁边有伴随文件：${present.join('、')}。`)
  ctx.log('为了不改动原库，这种状态下不打开它（哪怕只是打开再关闭，SQLite 也可能把这些文件并回原库）。')
  ctx.log('  · 可能是工程记录还开着：请完全退出（包括托盘图标）后再运行本命令。')
  ctx.log('  · 如果确认已经退出、仍然看到这个提示，说明上次没有正常退出：' +
    '请用仍能打开这份旧库的版本启动一次，再从托盘正常退出，让它自己把数据合并好，然后重新运行本命令。' +
    '本版闪记会拒开旧库。迁到 v2 之后继续运行 npm run db:migrate:v3。')
  ctx.log('拒绝迁移。')
}

/**
 * 本不该改动原库的路径（试运行、已是 v2、各种拒绝）结束时的核对。
 * 一致才说「没有改动」；不一致逐项报告，退出码改为 5。
 */
function verifyUntouched(ctx: Ctx, report: MigrateReport, before: SourceSnapshot): MigrateReport {
  const after = snapshotSource(report.dbPath)
  const diffs = snapshotDiff(report.dbPath, before, after)
  const name = basename(report.dbPath)
  if (diffs.length === 0) {
    const main = before['']!
    const sides = SIDECAR_SUFFIXES.filter(s => before[s]!.exists)
    if (!main.exists) {
      ctx.log('已核对：没有创建任何文件（这个路径上仍然没有文件）。')
    } else {
      ctx.log(`已核对：原库文件没有改动（${name} 的 SHA-256 前后一致：${main.sha256?.slice(0, 16)}…；` +
        (sides.length === 0
          ? `${SIDECAR_SUFFIXES.map(s => name + s).join('、')} 前后都不存在）。`
          : `${sides.map(s => name + s).join('、')} 前后字节一致）。`))
    }
    return { ...report, sourceUnchanged: true }
  }
  ctx.log('✗ 核对发现原库文件有变化（本命令在这条路径上本不该改动它）：')
  for (const d of diffs) ctx.log(`  · ${d}`)
  ctx.log('如果此刻工程记录正开着，多出来的 -wal / -shm 是它建的。请保留现场，把这段输出交给维护者。')
  return { ...report, exitCode: EXIT.SOURCE_CHANGED, sourceUnchanged: false }
}

export async function migrateV1ToV2(inputPath: string, opts: MigrateOptions = {}): Promise<MigrateReport> {
  const ctx: Ctx = {
    initSql: opts.initSql,
    log: opts.log ?? ((line: string) => { console.log(line) }),
    now: opts.now ?? (() => new Date()),
    hooks: opts.hooks ?? {},
  }
  const dryRun = opts.dryRun ?? false
  const dbPath = resolve(inputPath)

  ctx.log(`工程记录 · 数据库迁移 v1 → v2${dryRun ? '（试运行：只在临时副本上迁移，结束时核对原库有没有被改动）' : ''}`)
  ctx.log(`库路径：${dbPath}`)

  /* 开始前、用 SQLite 碰原库之前，只用文件系统记下原库和伴随文件的状态。 */
  const before = snapshotSource(dbPath)
  const report = await run(dbPath, dryRun, ctx, before)

  /* 正式迁移、并且走到了提交那一步（迁移完成 / 回滚 / 对拍不通过），原库本来就会被动到；
   * 其余路径都本不该改它，结束时核对。 */
  const touchesSource = !dryRun &&
    (report.outcome === 'migrated' || report.outcome === 'rolled-back' || report.outcome === 'verify-failed')
  if (touchesSource) return report
  const checked = verifyUntouched(ctx, report, before)
  if (checked.sourceUnchanged && checked.outcome === 'dry-run-ok') {
    ctx.log('✓ 试运行通过：在临时副本上迁移和对拍都没问题，原库也核对过没有被改动。')
    ctx.log(`正式迁移：npm run db:migrate -- "${dbPath}"`)
  }
  return checked
}

async function run(dbPath: string, dryRun: boolean, ctx: Ctx, before: SourceSnapshot): Promise<MigrateReport> {
  const base: MigrateReport = {
    outcome: 'refused', exitCode: EXIT.REFUSED, dbPath, dryRun,
    fromVersion: null, backupPath: null, tempDir: null, counts: [], checks: [], sourceUnchanged: null,
  }
  const refuse = (...lines: string[]): MigrateReport => {
    for (const l of lines) ctx.log(l)
    return base
  }

  const main = before['']!
  if (!main.exists) return refuse('找不到这个文件。路径写对了吗？')
  if (main.sha256 === null) return refuse('这个路径不是文件。')

  /* 第一层占用检查：有伴随文件就不打开（终验 D1）。 */
  if (SIDECAR_SUFFIXES.some(s => before[s]!.exists)) {
    sidecarRefusal(ctx, dbPath, before)
    return base
  }

  let ref: Reference
  try {
    ref = referenceV2(ctx.initSql)
  } catch (e) {
    return refuse(`读不了冻结 v2 建表脚本：${errText(e)}`)
  }
  if (ref.version !== TO_VERSION || String(EXPECTED_SCHEMA_VERSION) !== TO_VERSION) {
    return refuse(
      `本命令只做 v1 → v2，但当前代码的建表脚本是 v${ref.version ?? '?'}、程序期望 v${EXPECTED_SCHEMA_VERSION}。`,
      '请用与当前代码配套的迁移命令。',
    )
  }

  ctx.hooks.beforeOpen?.()
  /* 第二层：独占锁。挡住「上面查完之后、这里打开之前」刚好有人打开库的情况。 */
  const id = lockAndIdentify(dbPath)
  if (id.kind !== 'v1') return notV1(id, ctx, base)
  ctx.log('原版本：v1')
  base.fromVersion = FROM_VERSION

  // ── 正式迁移 ──
  if (!dryRun) {
    try {
      const r = await migrateLocked(dbPath, id.conn, id.counts, ctx, ref, null)
      if (r.outcome === 'migrated') {
        ctx.log('✓ 迁移完成。')
        ctx.log('下一步：继续运行 npm run db:migrate:v3，把库升到本版后再打开闪记。当前程序拒开 schema 2。')
        ctx.log('开发库（%APPDATA%\\工程记录-dev\\data.db）是另一个文件，需要单独迁移。')
      }
      return { ...base, ...r }
    } finally {
      closeQuietly(id.conn)                          // 关闭时 SQLite 把 WAL 并回主文件，并释放锁
    }
  }

  // ── 试运行：复制到临时目录，在副本上完整跑一遍 ──
  let tempDir: string | null = null
  try {
    tempDir = mkdtempSync(join(tmpdir(), 'gj-migrate-dryrun-'))
    const copy = join(tempDir, basename(dbPath))
    try {
      await backup(id.conn, copy)                    // 在线备份 API 复制，原库只被读取
    } finally {
      closeQuietly(id.conn)                          // 复制完立刻放开原库
    }
    ctx.log(`临时副本：${copy}`)
    ctx.log(`（正式迁移时，备份会写到：${join(dirname(dbPath), '备份', '迁移前')}）`)

    const inner = lockAndIdentify(copy)
    if (inner.kind !== 'v1') {
      ctx.log(`临时副本认不出是 v1（${inner.kind}），试运行中止。`)
      return { ...base, tempDir }
    }
    let r: Awaited<ReturnType<typeof migrateLocked>>
    try {
      r = await migrateLocked(copy, inner.conn, inner.counts, ctx, ref, dbPath)
    } finally {
      closeQuietly(inner.conn)
    }
    if (r.outcome === 'migrated') return { ...base, ...r, outcome: 'dry-run-ok', backupPath: null, tempDir }
    return { ...base, ...r, backupPath: null, tempDir }
  } catch (e) {
    ctx.log(`试运行出错：${errText(e)}。`)
    return { ...base, tempDir }
  } finally {
    closeQuietly(id.conn)
    if (tempDir) {
      try { rmSync(tempDir, { recursive: true, force: true }) } catch { /* 下面会报 */ }
      ctx.log(existsSync(tempDir)
        ? `⚠ 临时目录没能删掉，请手动删除：${tempDir}`
        : `临时副本已删除：${tempDir}`)
    }
  }
}

/* ── 命令行入口 ─────────────────────────────────────────────── */

/* `import.meta.main` 是 Node 24.2 才有的；更早的 Node 上它是 undefined，
 * 不兜底的话命令行会什么都不做、静默退出 0——那比报错还糟。 */
const isMain = (import.meta as { main?: boolean }).main ??
  (typeof import.meta.url === 'string' && process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url))

async function runCli(): Promise<void> {
  const args = process.argv.slice(2)
  const dryRun = args.includes('--dry-run')
  const unknown = args.filter(a => a.startsWith('-') && a !== '--dry-run')
  const paths = args.filter(a => !a.startsWith('-'))
  if (unknown.length > 0 || paths.length !== 1) {
    console.error('用法：npm run db:migrate -- <数据库文件路径> [--dry-run]')
    console.error('  路径必须写明，没有默认值——防止误迁正式库。')
    console.error('  建议先加 --dry-run 试一遍：只在临时副本上迁移，结束时核对原库有没有被改动。')
    if (unknown.length > 0) console.error(`  不认识的参数：${unknown.join(' ')}`)
    process.exitCode = EXIT.USAGE
  } else {
    /* npm run 会把工作目录切到项目根；相对路径按用户敲命令时所在的目录解析。 */
    const cwd = process.env['INIT_CWD'] ?? process.cwd()
    const report = await migrateV1ToV2(resolve(cwd, paths[0]!), { dryRun })
    process.exitCode = report.exitCode
  }
}
if (isMain) void runCli()
