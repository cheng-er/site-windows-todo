import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createTestTempDirs } from './temp-dirs.ts'

test('F 清理只删除本次登记目录；相同前缀的未登记目录保留，重复清理安全', () => {
  const historical = createTestTempDirs(), current = createTestTempDirs()
  const prefix = join(tmpdir(), 'shanji-temp-owner-')
  const old = historical.make(prefix), path = current.make(prefix)
  try {
    writeFileSync(join(path, 'test.db'), '测试自建文件')
    current.cleanup()
    assert.equal(existsSync(path), false)
    assert.equal(existsSync(old), true)
    current.cleanup()
  } finally { current.cleanup(); historical.cleanup() }
})


test('F 核对脚本只判本项目前缀与本次创建时间，历史和其他项目不列入残留', async () => {
  const { newTestDirectories } = await import('../../build/check-test-temp.mjs')
  const before = [{ name: 'gj-appdb-old', createdAt: 100 }]
  const after = [...before, { name: 'gj-appdb-new', createdAt: 300 },
    { name: 'gj-appdb-history', createdAt: 100 }, { name: 'other-project-new', createdAt: 300 }]
  assert.deepEqual(newTestDirectories(before, after, 200), [{ name: 'gj-appdb-new', createdAt: 300 }])
})
