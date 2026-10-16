import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { testTempDir } from './temp-dir-node.ts'
import { openDb } from '../src/db.ts'
import { openAppDb, NotAppDatabaseError, EXPECTED_SCHEMA_VERSION } from '../src/open-app-db.ts'

const SQL = readFileSync(new URL('../schema/001-init.sql', import.meta.url), 'utf8')
const sha = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex')
type Kind = 'view' | 'trigger' | 'index' | 'empty' | 'items-view' | 'meta-view'

function seed(path: string, kind: Kind): void {
  // 只用于合成外部库。DROP TABLE 会连带删对象；保留孤立 schema 行须关闭
  // fixture 连接的 defensive，再还原行。生产适配层及其保护完全不变。
  const db = new DatabaseSync(path, { defensive: false })
  try {
    db.exec('PRAGMA application_id=54321')
    if (kind === 'view') db.exec('CREATE VIEW external_view AS SELECT 42 AS answer')
    else if (kind === 'items-view') db.exec(`CREATE VIEW items AS SELECT 1 AS id; CREATE TABLE meta(k TEXT,v TEXT); INSERT INTO meta VALUES('schema_version','${EXPECTED_SCHEMA_VERSION}')`)
    else if (kind === 'meta-view') db.exec(`CREATE TABLE items(id TEXT); CREATE VIEW meta AS SELECT 'schema_version' AS k,'${EXPECTED_SCHEMA_VERSION}' AS v`)
    else if (kind === 'trigger' || kind === 'index') {
      db.exec('CREATE TABLE seed(id INTEGER)')
      db.exec(kind === 'trigger'
        ? 'CREATE TRIGGER external_trigger AFTER INSERT ON seed BEGIN SELECT 1; END'
        : 'CREATE INDEX external_index ON seed(id)')
      const row = db.prepare('SELECT type,name,tbl_name,rootpage,sql FROM sqlite_master WHERE type=?').get(kind)!
      db.exec('DROP TABLE seed; PRAGMA writable_schema=ON')
      db.prepare('INSERT INTO sqlite_master(type,name,tbl_name,rootpage,sql) VALUES(?,?,?,?,?)')
        .run(row['type']!, row['name']!, row['tbl_name']!, row['rootpage']!, row['sql']!)
      db.exec('PRAGMA writable_schema=OFF')
    }
  } finally { db.close() }

  // 孤立 trigger/index 的定义引用已删除的表，默认 schema 装载会报 CORRUPT。
  // 仅夹具只读探针忽略坏定义，证明文件里确实只有目标对象，未混入表。
  const probe = new DatabaseSync(path, { readOnly: true, defensive: false })
  try {
    probe.exec('PRAGMA writable_schema=ON')
    const types = probe.prepare('SELECT type FROM sqlite_master ORDER BY type').all().map(row => row['type'])
    assert.deepEqual(types, kind === 'empty' ? [] : kind.endsWith('-view') ? ['table', 'view'] : [kind])
  } finally { probe.close() }
  assert.ok(statSync(path).size > 0)
}

for (const scenario of ['已有库启动', '发布竞态'] as const) {
  for (const kind of ['view', 'trigger', 'index', 'items-view', 'meta-view'] as const) {
    test(`r5 ${scenario}：${kind}外部对象库拒开，SHA256不变，无.bak及旁文件`, () => {
      const dir = testTempDir(join(tmpdir(), 'p143b-r5-')), path = join(dir, 'data.db')
      let before = ''
      const create = () => { seed(path, kind); before = sha(path) }
      if (scenario === '已有库启动') create()
      const options = scenario === '发布竞态' ? { beforePublish: create } : {}
      assert.throws(() => {
        const result = openAppDb(path, SQL, options)
        result.db.close() // 修前错误放行时也关闭连接，避免清理失败掩盖行为断言。
      }, kind === 'trigger' || kind === 'index'
        ? (error: unknown) => error instanceof Error &&
          (error as Error & { code?: string; errcode?: number }).code === 'ERR_SQLITE_ERROR' &&
          (error as Error & { errcode?: number }).errcode === 11
        : NotAppDatabaseError)
      assert.ok(before, '竞态必须确实创建目标')
      assert.equal(sha(path), before)
      assert.deepEqual(readdirSync(dir), ['data.db'], '拒开不得归档、发布或新增旁文件')
    })
  }

  test(`r5 ${scenario}：真正零对象库仍归档原字节并首次新建`, () => {
    const dir = testTempDir(join(tmpdir(), 'p143b-r5-')), path = join(dir, 'data.db')
    let before = ''
    const create = () => { seed(path, 'empty'); before = sha(path) }
    if (scenario === '已有库启动') create()
    const result = openAppDb(path, SQL, scenario === '发布竞态' ? { beforePublish: create } : {})
    try {
      assert.equal(result.fresh, true)
      assert.equal(result.schemaVersion, EXPECTED_SCHEMA_VERSION)
      assert.equal(result.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM items')?.n, 0)
    } finally { result.db.close() }
    assert.ok(before)
    const backups = readdirSync(dir).filter(name => name.endsWith('.bak'))
    assert.equal(backups.length, 1)
    assert.equal(sha(join(dir, backups[0]!)), before)
    const original = openDb(join(dir, backups[0]!), { readonly: true, immutable: true })
    try { assert.deepEqual(original.all('SELECT type,name FROM sqlite_master'), []) }
    finally { original.close() }
    const reopened = openAppDb(path, SQL)
    try { assert.equal(reopened.fresh, false) } finally { reopened.db.close() }
    assert.deepEqual(readdirSync(dir).filter(name => name.includes('.creating-')), [])
    assert.equal(readdirSync(dir).filter(name => name.endsWith('.bak')).length, 1)
  })
}
