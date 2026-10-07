import { testTempDir as mkdtempSync } from './temp-dir-node.ts'
/* 存档目录解析：四种情形，注入 appData，不碰真环境。 */

import { test, describe, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { findArchiveDir } from '../../build/archive-dir.mjs'

const temps: string[] = []
after(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true })
})

function fakeAppData(): string {
  const dir = mkdtempSync(join(tmpdir(), 'archive-dir-'))
  temps.push(dir)
  return dir
}

function mkdirArchive(appData: string, product: '工程记录' | '工程记录-dev'): string {
  const dir = join(appData, product, 'dry-run存档')
  mkdirSync(dir, { recursive: true })
  return dir
}

describe('findArchiveDir', () => {
  test('只有正式 → source=release、fellBackToDev=false', () => {
    const appData = fakeAppData()
    const release = mkdirArchive(appData, '工程记录')
    const r = findArchiveDir({ appData })
    assert.equal(r.source, 'release')
    assert.equal(r.fellBackToDev, false)
    assert.equal(r.dir, release)
    assert.equal(r.note, '正式版')
  })

  test('只有 dev → source=dev、fellBackToDev=true', () => {
    const appData = fakeAppData()
    const dev = mkdirArchive(appData, '工程记录-dev')
    const r = findArchiveDir({ appData })
    assert.equal(r.source, 'dev')
    assert.equal(r.fellBackToDev, true)
    assert.equal(r.dir, dev)
    assert.equal(r.note, 'dev 版')
  })

  test('两者都有 → 选正式、otherDir 指向 dev', () => {
    const appData = fakeAppData()
    const release = mkdirArchive(appData, '工程记录')
    const dev = mkdirArchive(appData, '工程记录-dev')
    const r = findArchiveDir({ appData })
    assert.equal(r.source, 'release')
    assert.equal(r.fellBackToDev, false)
    assert.equal(r.dir, release)
    assert.equal(r.otherDir, dev)
  })

  test('都没有 → dir === null，不抛、不退出进程', () => {
    const appData = fakeAppData()
    const r = findArchiveDir({ appData })
    assert.equal(r.dir, null)
    assert.equal(r.source, null)
    assert.equal(r.fellBackToDev, false)
  })
})
