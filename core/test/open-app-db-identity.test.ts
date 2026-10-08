import { testTempDir as mkdtempSync } from './temp-dir-node.ts'
/* `openAppDb` 的身份判定（r1 返工 I3 / I4）
 *
 * 两条红线：
 *   · 缺本应用必需表（items、meta）或缺/非法 schema_version 标记的库，
 *     一律归「不是本应用的库」（NotAppDatabaseError）；
 *   · 判定全程不许动文件——被拒的库前后 SHA256 必须一致，
 *     DELETE 库不新增 sidecar；WAL 库允许共享索引或空 WAL，主文件和提交不变。
 *
 * 测试用的全是真实 SQLite 文件（openDb 建出来再拆掉表），不是构造错误对象。 */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openDb } from '../src/db.ts'
import {
  EXPECTED_SCHEMA_VERSION, NotAppDatabaseError, openAppDb, SchemaVersionError,
} from '../src/open-app-db.ts'
import { V2_SCHEMA } from './v1-db.ts'

const SCHEMA = readFileSync(
  fileURLToPath(new URL('../schema/001-init.sql', import.meta.url)), 'utf8',
)

const scratch = (): string => mkdtempSync(join(tmpdir(), 'gj-identity-'))
const cleanup = (dir: string): void => {
  rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
}
const sha = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex')
/** 目录里不得新增任何 SQLite 伴随文件 */
const sidecars = (dir: string): string[] =>
  readdirSync(dir).filter(n => /-(wal|shm|journal)$/.test(n))

/** 外部 SQLite 库（回滚日志模式，模拟别的程序建的库），apply 里捏形状。 */
function foreignDb(dir: string, apply: (sql: string[]) => string[]): { path: string; before: string } {
  const path = join(dir, 'data.db')
  const db = openDb(path)
  try {
    for (const sql of apply([])) db.exec(sql)
    /* 别的程序的库一般是旧式日志；拒开时不需要建立 WAL 共享索引 */
    db.exec('PRAGMA journal_mode = DELETE')
  } finally {
    db.close()
  }
  return { path, before: sha(path) }
}

const META_ONLY = [
  "CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT)",
  `INSERT INTO meta (k, v) VALUES ('schema_version', '${EXPECTED_SCHEMA_VERSION}')`,
]
const ITEMS_ONLY = [
  "CREATE TABLE items (id TEXT PRIMARY KEY)",
]
const NO_APP_TABLES = [
  "CREATE TABLE other_program_data (id INTEGER PRIMARY KEY, blob TEXT)",
]
const META_NO_VERSION = [
  "CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT)",
  "INSERT INTO meta (k, v) VALUES ('note', 'x')",
]
const META_BAD_VERSION = [
  "CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT)",
  "INSERT INTO meta (k, v) VALUES ('schema_version', 'abc')",
  "CREATE TABLE items (id TEXT PRIMARY KEY)",
]

describe('openAppDb 身份判定：缺表 / 缺标记一律拒开且字节不变', () => {
  for (const [name, sqls] of [
    ['只有 meta 没有 items', META_ONLY],
    ['只有 items 没有 meta', ITEMS_ONLY],
    ['items、meta 都没有', NO_APP_TABLES],
    ['meta 里没有 schema_version', META_NO_VERSION],
    ['schema_version 不是整数', META_BAD_VERSION],
  ] as const) {
    test(`${name} → NotAppDatabaseError，文件 SHA256 与目录内容不变`, () => {
      const dir = scratch()
      try {
        const { path, before } = foreignDb(dir, () => [...sqls])
        assert.throws(() => openAppDb(path, SCHEMA), NotAppDatabaseError)
        assert.equal(sha(path), before, '拒开前后文件字节必须一致')
        assert.deepEqual(sidecars(dir), [], '不得新增 -wal / -shm / -journal')
      } finally {
        cleanup(dir)
      }
    })
  }

  test('v2 库 → SchemaVersionError，字节与目录同样不变', () => {
    const dir = scratch()
    try {
      const path = join(dir, 'data.db')
      const db = openDb(path)
      try {
        db.exec(V2_SCHEMA)
        db.run("UPDATE meta SET v='2' WHERE k='schema_version'")
        db.exec('PRAGMA journal_mode = DELETE')
      } finally { db.close() }
      const before = sha(path)

      assert.throws(() => openAppDb(path, SCHEMA), (e: unknown) => {
        assert.ok(e instanceof SchemaVersionError)
        assert.equal((e as SchemaVersionError).found, 2)
        return true
      })
      assert.equal(sha(path), before)
      assert.deepEqual(sidecars(dir), [])
    } finally {
      cleanup(dir)
    }
  })

  test('WAL 形态的库缺 items：无WAL探针拒开，主文件不变且不新增旁文件', () => {
    const dir = scratch()
    try {
      const path = join(dir, 'data.db')
      const db = openDb(path)   // openDb 默认 WAL
      try { db.exec("CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT); INSERT INTO meta VALUES ('schema_version','3')") }
      finally { db.close() }
      const before = sha(path)

      assert.throws(() => openAppDb(path, SCHEMA), NotAppDatabaseError)
      assert.equal(sha(path), before)
      assert.deepEqual(sidecars(dir), [])
    } finally {
      cleanup(dir)
    }
  })

  test('正常 v3 库照常可写打开，版本正确', () => {
    const dir = scratch()
    try {
      const path = join(dir, 'data.db')
      const created = openAppDb(path, SCHEMA)
      created.db.close()
      const r = openAppDb(path, SCHEMA)
      try {
        assert.equal(r.fresh, false)
        assert.equal(r.schemaVersion, EXPECTED_SCHEMA_VERSION)
        /* 可写打开后仍要写进去——证明最终连接不是只读探针 */
        r.db.run("INSERT INTO meta (k, v) VALUES ('write-probe', '1')")
        assert.equal(r.db.get<{ v: string }>("SELECT v FROM meta WHERE k='write-probe'")?.v, '1')
      } finally { r.db.close() }
    } finally {
      cleanup(dir)
    }
  })

  test('损坏文件：探针抛原始 SQLite 错误，不建表、不改字节', () => {
    const dir = scratch()
    try {
      const path = join(dir, 'data.db')
      writeFileSync(path, Buffer.alloc(4096, 0x7f))
      const before = sha(path)
      assert.throws(() => openAppDb(path, SCHEMA))
      assert.equal(sha(path), before)
      assert.deepEqual(sidecars(dir), [])
    } finally {
      cleanup(dir)
    }
  })
})
