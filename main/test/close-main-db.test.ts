// @vitest-environment node
import { expect, test, vi } from 'vitest'
import { existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { testTempDir } from './temp-dir.ts'
import { openDb, type Db } from '../../core/src/db.ts'
import { closeMainDatabase } from '../src/close-main-db.ts'

test('退出检查点并关闭真 WAL 数据库，主文件完整且无伴随文件', () => {
  const dir = testTempDir(join(tmpdir(), 'close-main-db-')), path = join(dir, 'data.db')
  const db = openDb(path)
  db.exec('CREATE TABLE recent(text);INSERT INTO recent VALUES(\'日志独有记录\')')
  expect(existsSync(path + '-wal')).toBe(true)
  const warn = vi.fn()
  closeMainDatabase(db, warn)
  expect(warn).not.toHaveBeenCalled()
  expect(existsSync(path + '-wal')).toBe(false)
  expect(existsSync(path + '-shm')).toBe(false)
  const check = openDb(path, { immutable: true })
  try { expect(check.get('SELECT * FROM recent')).toEqual({ text: '日志独有记录' }) } finally { check.close() }
  rmSync(dir, { recursive: true, force: true })
})

test.each(['busy', 'throw'])('退出检查点 %s 也会关闭，诊断只走日志回调', outcome => {
  const close = vi.fn(), warn = vi.fn()
  closeMainDatabase({ get: () => {
    if (outcome === 'throw') throw new Error('磁盘错误')
    return { busy: 1, log: 5, checkpointed: 2 }
  }, close } as unknown as Db, warn)
  expect(close).toHaveBeenCalledOnce()
  expect(warn).toHaveBeenCalledOnce()
})
