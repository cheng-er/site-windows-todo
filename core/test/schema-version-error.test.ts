import { testTempDir as mkdtempSync } from './temp-dir-node.ts'
/* 版本拒开必须是**类型化**错误
 *
 * 拒开页要按「当前版本 / 期望版本 / 建议命令」渲染专门说明，
 * 这些字段只能由结构化错误带出来——去匹配 message 字符串的做法，
 * 文案一改就静默坏掉，比没有更糟。
 */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDb } from '../src/db.ts'
import { openAppDb, NotAppDatabaseError, SchemaVersionError, EXPECTED_SCHEMA_VERSION } from '../src/open-app-db.ts'

const scratch = (): string => mkdtempSync(join(tmpdir(), 'gj-schemaerr-'))
const cleanup = (dir: string): void => {
  rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
}

/** 造一个只带 items 表 + 指定 schema_version 的库——版本闸只读这两样。 */
const dbWithVersion = (dir: string, v: string): string => {
  const path = join(dir, 'data.db')
  const db = openDb(path)
  try {
    db.exec(`CREATE TABLE items(id TEXT PRIMARY KEY);
      CREATE TABLE meta(k TEXT PRIMARY KEY, v TEXT);
      INSERT INTO meta VALUES ('schema_version','${v}')`)
  } finally { db.close() }
  return path
}

/** 版本不匹配必须抛 SchemaVersionError；别的打开失败不走这条路。 */
const refused = (path: string): SchemaVersionError => {
  try { openAppDb(path, 'SELECT 1') } catch (e) {
    assert.ok(e instanceof SchemaVersionError, '必须是可识别的 SchemaVersionError，不许靠匹配错误字符串')
    return e
  }
  assert.fail('版本不匹配必须拒开')
}

describe('SchemaVersionError：各种版本各自给出正确命令', () => {
  for (const found of [4,5]) test(`schema ${found} → 逐级迁移命令直到 v6`,()=>{
    const dir=scratch()
    try {
      const path=dbWithVersion(dir,String(found)), error=refused(path)
      assert.equal(error.expected,6)
      assert.deepEqual(error.commands,Array.from({length:6-found},(_,i)=>`npm run db:migrate:v${found+i+1} -- "${path}" "${path}.before-v${found+i+1}.db"`))
      for(const command of error.commands) assert.ok(error.message.includes(command))
    } finally {cleanup(dir)}
  })
  test('schema 3 → v4/v5/v6 迁移命令，路径是真实 dbPath', () => {
    const dir = scratch()
    try {
      const path = dbWithVersion(dir, '3')
      const e = refused(path)
      assert.equal(e.code, 'SCHEMA_VERSION_MISMATCH')
      assert.equal(e.found, 3)
      assert.equal(e.expected, EXPECTED_SCHEMA_VERSION)
      assert.equal(e.dbPath, path)
      assert.deepEqual(e.commands, [
        `npm run db:migrate:v4 -- "${path}" "${path}.before-v4.db"`,
        `npm run db:migrate:v5 -- "${path}" "${path}.before-v5.db"`,
        `npm run db:migrate:v6 -- "${path}" "${path}.before-v6.db"`,
      ])
      assert.ok(e.message.includes(e.commands[0]!), e.message)
      assert.match(e.message, /备份并升级/)
    } finally { cleanup(dir) }
  })

  test('schema 2 → v3 至 v6 四条迁移命令按序给出，路径是真实 dbPath', () => {
    const dir = scratch()
    try {
      const path = dbWithVersion(dir, '2')
      const e = refused(path)
      assert.equal(e.code, 'SCHEMA_VERSION_MISMATCH')
      assert.equal(e.found, 2)
      assert.equal(e.expected, EXPECTED_SCHEMA_VERSION)
      assert.equal(e.dbPath, path)
      assert.deepEqual(e.commands, [
        `npm run db:migrate:v3 -- "${path}" "${path}.before-v3.db"`,
        `npm run db:migrate:v4 -- "${path}" "${path}.before-v4.db"`,
        `npm run db:migrate:v5 -- "${path}" "${path}.before-v5.db"`,
        `npm run db:migrate:v6 -- "${path}" "${path}.before-v6.db"`,
      ])
    } finally { cleanup(dir) }
  })

  test('schema 1 → 先 v2（试运行再正式）再 v3 至 v6，六条命令按序给出', () => {
    const dir = scratch()
    try {
      const path = dbWithVersion(dir, '1')
      const e = refused(path)
      assert.equal(e.found, 1)
      assert.equal(e.expected, EXPECTED_SCHEMA_VERSION)
      assert.deepEqual(e.commands, [
        `npm run db:migrate -- "${path}" --dry-run`,
        `npm run db:migrate -- "${path}"`,
        `npm run db:migrate:v3 -- "${path}" "${path}.before-v3.db"`,
        `npm run db:migrate:v4 -- "${path}" "${path}.before-v4.db"`,
        `npm run db:migrate:v5 -- "${path}" "${path}.before-v5.db"`,
        `npm run db:migrate:v6 -- "${path}" "${path}.before-v6.db"`,
      ])
    } finally { cleanup(dir) }
  })

  test('比本版新 → 拒开但没有可给命令，message 仍说明版本', () => {
    const dir = scratch()
    try {
      const path = dbWithVersion(dir, '99')
      const e = refused(path)
      assert.equal(e.found, 99)
      assert.equal(e.expected, EXPECTED_SCHEMA_VERSION)
      assert.deepEqual(e.commands, [])
      assert.match(e.message, /99/)
      assert.match(e.message, /不自动迁移/)
    } finally { cleanup(dir) }
  })

  test('meta 里没有 schema_version → 缺合法版本标记，归「不是本应用的库」', () => {
    const dir = scratch()
    try {
      const path = join(dir, 'data.db')
      const db = openDb(path)
      db.exec('CREATE TABLE items(id TEXT PRIMARY KEY); CREATE TABLE meta(k TEXT PRIMARY KEY, v TEXT)')
      db.close()
      /* r1-I3：items+meta 都在但版本标记缺失，不再是「版本 0」，直接 notadb */
      assert.throws(() => openAppDb(path, 'SELECT 1'),
        (e: unknown) => e instanceof NotAppDatabaseError)
    } finally { cleanup(dir) }
  })
})
