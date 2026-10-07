import { testTempDir as mkdtempSync } from './temp-dir-node.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, rmSync, existsSync } from 'node:fs'
import { join, toNamespacedPath } from 'node:path'
import { tmpdir } from 'node:os'
import { openDb } from '../src/db.ts'

for (const path of ['\\\\host\\share\\data.db', '\\\\localhost\\share\\data.db', '//localhost/share/data.db', '\\\\?\\UNC\\localhost\\share\\data.db']) {
  test(`immutable 明确拒绝 UNC 路径：${path}`, () => {
    assert.throws(() => openDb(path, { immutable: true }), /immutable.*不支持 UNC 路径/)
  })
}

test('immutable 保留本地长路径前缀和 URI 特殊字符，不建伴随文件且不可写', { skip: process.platform !== 'win32' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'p4-db-immutable-'))
  try {
    const folder = join(dir, '中文 空格 # %25 &')
    mkdirSync(folder)
    const path = join(folder, '库 文件.db')
    const db = openDb(path)
    try { db.exec("CREATE TABLE marker(v TEXT); INSERT INTO marker VALUES ('正确文件')") } finally { db.close() }
    for (const target of [path, toNamespacedPath(path)]) {
      const probe = openDb(target, { immutable: true })
      try {
        assert.equal(probe.get<{ v: string }>('SELECT v FROM marker')?.v, '正确文件')
        assert.throws(() => probe.exec("INSERT INTO marker VALUES ('不得写入')"), /readonly/)
      } finally { probe.close() }
    }
    for (const suffix of ['-wal', '-shm', '-journal']) assert.equal(existsSync(path + suffix), false)
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }) }
})
