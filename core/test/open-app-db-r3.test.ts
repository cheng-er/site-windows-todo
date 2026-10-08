import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { copyFileSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { testTempDir } from './temp-dir-node.ts'
import { openDb } from '../src/db.ts'
import { openAppDb, NotAppDatabaseError, SchemaVersionError } from '../src/open-app-db.ts'
import { V2_SCHEMA } from './v1-db.ts'

const SQL = readFileSync(new URL('../schema/001-init.sql', import.meta.url), 'utf8')
const sha = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex')
const scratch = () => testTempDir(join(tmpdir(), 'p143b-r3-db-'))
function fixture(path: string, kind: 'external' | 'v2' | 'meta-only' | 'v3') {
  const db = openDb(path)
  try {
    db.exec(kind === 'v2' ? V2_SCHEMA : kind === 'v3' ? SQL : kind === 'external'
      ? 'CREATE TABLE external(id TEXT)' : "CREATE TABLE meta(k TEXT,v TEXT);INSERT INTO meta VALUES('schema_version','3')")
  } finally { db.close() }
}

for (const kind of ['external', 'v2', 'meta-only'] as const) {
  test(`r3 M1 正常关闭的WAL ${kind}拒开：文件集合及SHA256不变`, () => {
    const dir = scratch(), path = join(dir, 'data # %.db')
    fixture(path, kind)
    const before = sha(path), names = readdirSync(dir)
    assert.equal(names.length, 1)
    assert.throws(() => openAppDb(path, SQL).db.close(), kind === 'v2' ? SchemaVersionError : NotAppDatabaseError)
    assert.equal(sha(path), before)
    assert.deepEqual(readdirSync(dir), names)
  })
}

for (const initial of ['missing', 'zero'] as const) {
  for (const kind of ['external', 'v2', 'meta-only'] as const) {
    test(`r3 M2 fresh ${initial}最终打开前换入${kind}：完整拒开且SHA256不变`, () => {
      const dir = scratch(), path = join(dir, 'data.db'), replacement = join(dir, 'replacement.db')
      if (initial === 'zero') writeFileSync(path, '')
      fixture(replacement, kind)
      const before = sha(replacement)
      assert.throws(() => openAppDb(path, SQL, { beforeWritableOpen: () => copyFileSync(replacement, path) }).db.close(),
        kind === 'v2' ? (error: unknown) => error instanceof SchemaVersionError && error.found === 2 : NotAppDatabaseError)
      assert.equal(sha(path), before)
    })
  }
}

for (const initial of ['missing', 'zero'] as const) {
  test(`r3 M2 报告的fresh ${initial}换入DELETE冻结v2：拒开found=2且字节不变`, () => {
    const dir = scratch(), path = join(dir, 'data.db'), replacement = join(dir, 'replacement.db')
    if (initial === 'zero') writeFileSync(path, '')
    fixture(replacement, 'v2')
    const db = openDb(replacement)
    db.exec('PRAGMA journal_mode=DELETE'); db.close()
    const before = sha(replacement)
    assert.throws(() => openAppDb(path, SQL, { beforeWritableOpen: () => copyFileSync(replacement, path) }).db.close(),
      (error: unknown) => error instanceof SchemaVersionError && error.found === 2)
    assert.equal(sha(path), before)
  })
  test(`r3 M2 fresh ${initial}最终换入正常v3：不重复初始化且可以写入`, () => {
    const dir = scratch(), path = join(dir, 'data.db'), replacement = join(dir, 'replacement.db')
    if (initial === 'zero') writeFileSync(path, '')
    fixture(replacement, 'v3')
    const result = openAppDb(path, SQL, { beforeWritableOpen: () => copyFileSync(replacement, path) })
    try {
      assert.equal(result.fresh, false)
      result.db.run("INSERT INTO meta VALUES('r3-write','ok')")
      assert.equal(result.db.get<{ v: string }>("SELECT v FROM meta WHERE k='r3-write'")?.v, 'ok')
    } finally { result.db.close() }
  })
}
