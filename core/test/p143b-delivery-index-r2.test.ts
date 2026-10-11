import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
const root = resolve(import.meta.dirname, '../..')
const doc = readFileSync(resolve(root, 'docs/history/p4/1.4.3/1.4.3-B-文案与首次使用-说明.md'), 'utf8')
/* 1.4.4 B1：这份是 1.4.3 的交付说明，行号对应 1.4.3 发版时的源码。1.4.4 起源码继续改动，行号必然漂移，
 * 所以改为对照 1.4.3 基线提交（adaeb83，p144 分支基点）里的同一文件逐行核对，核对强度不变。 */
const BASE_1_4_3 = 'adaeb83ab8a570eb00b86b94fc585f29e9618f63'
const baseCache = new Map<string, string[]>()
const baseLines = (path: string): string[] => {
  if (!baseCache.has(path)) {
    const text = execFileSync('git', ['show', `${BASE_1_4_3}:${path}`], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    baseCache.set(path, text.split(/\r?\n/))
  }
  return baseCache.get(path)!
}
test('r2 文案96条：都有数字源码行号、改前和改后，落点逐行核对', () => {
  const rows = doc.split(/\r?\n/).filter(line => /^\| [ABC]\d{2} \|/.test(line))
  assert.equal(rows.length, 96)
  assert.equal(new Set(rows.map(line => line.split('|')[1]!.trim())).size, 96)
  for (const row of rows) {
    const columns = row.split('|').slice(1, -1).map(s => s.trim())
    assert.equal(columns.length, 4, row)
    assert.ok(columns[2] && columns[3], row)
    const locations = [...columns[1]!.matchAll(/`((?:app|main|core)\/[^`]+\.(?:tsx?|css)):(\d+)`/g)]
    assert.ok(locations.length, `缺数字源码行号：${columns[0]}`)
    for (const match of locations) {
      const lines = baseLines(match[1]!)
      const source = lines[Number(match[2]) - 1]
      assert.ok(source?.trim(), `不存在的源码行：${match[0]}`)
      // 改后列包含落点的实际源码片段，不能只用概括语替代证据。
      assert.ok(columns[3]!.includes(source!.trim().replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('|', '&#124;').replaceAll('`', '&#96;')), `源码不一致：${columns[0]} ${match[0]}`)
    }
  }
})
