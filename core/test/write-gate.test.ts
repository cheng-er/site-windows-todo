/* 浸泡态写闸 · 四种库
 *
 * 每条都把配置存成 dryRunOnly: false 再读——只测默认 true 等于没测。
 */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openDb, type Db } from '../src/db.ts'
import { makeHarness } from './helpers.ts'
import {
  lockedDryRunOnly,
  META_CUTOVER_IMPORT_AT_MS,
  META_SOAK_IMPORT_AT_MS,
  writeGateLock,
} from '../src/sync/write-gate.ts'

const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const OLD_DB = 'D:/CCSwitch/claude/site-windows/data/console.db'

function mark(db: Db, key: string): void {
  db.run('INSERT INTO meta (k, v) VALUES (?, ?)', key, '1')
}

describe('写闸：四种库（存的是 dryRunOnly: false）', () => {
  test('无标记 → 强制只试跑', () => {
    const { db } = makeHarness()
    assert.equal(writeGateLock(db), 'no-cutover')
    assert.equal(lockedDryRunOnly(db, false), true)
  })

  test('只有 soak_import_at_ms → 强制只试跑', () => {
    const { db } = makeHarness()
    mark(db, META_SOAK_IMPORT_AT_MS)
    assert.equal(writeGateLock(db), 'soak')
    assert.equal(lockedDryRunOnly(db, false), true)
  })

  test('只有 cutover_import_at_ms → 按配置（false 就放过）', () => {
    const { db } = makeHarness()
    mark(db, META_CUTOVER_IMPORT_AT_MS)
    assert.equal(writeGateLock(db), 'none')
    assert.equal(lockedDryRunOnly(db, false), false)
    assert.equal(lockedDryRunOnly(db, true), true)
  })

  test('两个标记都有 → 强制（浸泡优先）', () => {
    const { db } = makeHarness()
    mark(db, META_SOAK_IMPORT_AT_MS)
    mark(db, META_CUTOVER_IMPORT_AT_MS)
    assert.equal(writeGateLock(db), 'soak')
    assert.equal(lockedDryRunOnly(db, false), true)
  })
})

function copyOldDb(dir: string): string {
  assert.equal(existsSync(OLD_DB), true, `找不到老库，无法测导入标记：${OLD_DB}`)
  const dest = join(dir, 'old.db')
  copyFileSync(OLD_DB, dest)
  for (const suf of ['-wal', '-shm'] as const) {
    if (existsSync(OLD_DB + suf)) copyFileSync(OLD_DB + suf, dest + suf)
  }
  return dest
}

describe('导入器写下的标记', () => {
  test('正常导入只写 cutover_import_at_ms，闸可按配置关', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cutover-import-'))
    try {
      const dest = join(dir, 'new.db')
      execFileSync(process.execPath, ['core/import/import.mjs', copyOldDb(dir), dest], {
        cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
      })
      const db = openDb(dest, { readonly: true })
      try {
        assert.ok(db.get<{ v: string }>('SELECT v FROM meta WHERE k = ?', META_CUTOVER_IMPORT_AT_MS))
        assert.equal(db.get<{ v: string }>('SELECT v FROM meta WHERE k = ?', META_SOAK_IMPORT_AT_MS), undefined)
        assert.equal(writeGateLock(db), 'none')
        assert.equal(lockedDryRunOnly(db, false), false)
      } finally {
        db.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('--soak 只写 soak_import_at_ms，配置 false 也压成 true', () => {
    const dir = mkdtempSync(join(tmpdir(), 'soak-import-'))
    try {
      const dest = join(dir, 'new.db')
      execFileSync(process.execPath, ['core/import/import.mjs', copyOldDb(dir), dest, '--soak'], {
        cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
      })
      const db = openDb(dest, { readonly: true })
      try {
        assert.ok(db.get<{ v: string }>('SELECT v FROM meta WHERE k = ?', META_SOAK_IMPORT_AT_MS))
        assert.equal(db.get<{ v: string }>('SELECT v FROM meta WHERE k = ?', META_CUTOVER_IMPORT_AT_MS), undefined)
        assert.equal(writeGateLock(db), 'soak')
        assert.equal(lockedDryRunOnly(db, false), true)
      } finally {
        db.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
