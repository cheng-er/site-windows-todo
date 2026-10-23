import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { testTempDir } from './temp-dir-node.ts'
import { openDb } from '../src/db.ts'
import { openAppDb } from '../src/open-app-db.ts'

const schema = readFileSync(new URL('../schema/001-init.sql', import.meta.url), 'utf8')

test('主连接按需使用 128 MiB 页面缓存；配置不写入库，不影响旁路读、提交和回滚', () => {
  const path = join(testTempDir(join(tmpdir(), 'gj-app-cache-')), 'app.db')
  for (const fresh of [true, false]) {
    const app = openAppDb(path, schema)
    const reader = openDb(path, { readonly: true })
    try {
      assert.equal(app.fresh, fresh)
      assert.equal(app.db.get<{ cache_size: number }>('PRAGMA cache_size')!.cache_size, -131072)
      assert.notEqual(reader.get<{ cache_size: number }>('PRAGMA cache_size')!.cache_size, -131072)
      const before = app.db.all('SELECT type,name,sql FROM sqlite_schema ORDER BY type,name')
      app.db.tx(() => app.db.run("INSERT OR REPLACE INTO meta(k,v) VALUES ('cache-test',?)", String(fresh)))
      assert.equal(reader.get<{ v: string }>("SELECT v FROM meta WHERE k='cache-test'")!.v, String(fresh))
      assert.throws(() => app.db.tx(() => {
        app.db.run("UPDATE meta SET v='rolled-back' WHERE k='cache-test'")
        throw new Error('rollback')
      }), /rollback/)
      assert.equal(reader.get<{ v: string }>("SELECT v FROM meta WHERE k='cache-test'")!.v, String(fresh))
      assert.deepEqual(app.db.all('SELECT type,name,sql FROM sqlite_schema ORDER BY type,name'), before)
      assert.equal(app.db.get<{ integrity_check: string }>('PRAGMA integrity_check')!.integrity_check, 'ok')
    } finally { reader.close(); app.db.close() }
    const plain = openDb(path)
    try { assert.notEqual(plain.get<{ cache_size: number }>('PRAGMA cache_size')!.cache_size, -131072) }
    finally { plain.close() }
  }
})

test('可选页面缓存大小只接受正整数 KiB，未设置的连接保留默认值', () => {
  for (const cacheSizeKiB of [0, -1, 1.5, NaN, Infinity, 2147483648]) {
    assert.throws(() => openDb(':memory:', { cacheSizeKiB }), RangeError)
  }
  const db = openDb(':memory:', { cacheSizeKiB: 4096 })
  try { assert.equal(db.get<{ cache_size: number }>('PRAGMA cache_size')!.cache_size, -4096) }
  finally { db.close() }
})
