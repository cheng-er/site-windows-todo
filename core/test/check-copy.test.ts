/* build/check-copy.mjs 的正式测试（r1 返工：文案检查脚本补强）
 *
 * 终验点名的三种情况各一例：
 *   1. JSX 可见文字里的裸 key（<span>填写 key</span>）必须被抓出来；
 *   2. 白名单按单个命中放行——同一行上另一处违例照常报错；
 *   3. 去掉块注释时保留换行——多行注释后面的违例行号必须准确。
 *
 * 办法：把脚本复制到临时目录（它按自身位置推 ROOT），
 * 在临时 ROOT 下放 app/src 夹具文件，跑 node build/check-copy.mjs 看退出码。 */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { testTempDir } from './temp-dir-node.ts'
import { fileURLToPath } from 'node:url'

const REPO = fileURLToPath(new URL('../..', import.meta.url))
const SCRIPT = join(REPO, 'build', 'check-copy.mjs')

/** 建一个临时 ROOT：build/check-copy.mjs 是脚本副本，app/src/probe.tsx 是夹具。 */
function fixture(files: Record<string, string>, injectAllow?: string): string {
  const root = testTempDir(join(tmpdir(), 'check-copy-'))
  mkdirSync(join(root, 'build'), { recursive: true })
  mkdirSync(join(root, 'app', 'src'), { recursive: true })
  let script = readFileSync(SCRIPT, 'utf8')
  if (injectAllow) {
    script = script.replace('const ALLOW = [', `const ALLOW = [\n  ${injectAllow},`)
    assert.notEqual(script.indexOf(injectAllow), -1)
  }
  writeFileSync(join(root, 'build', 'check-copy.mjs'), script)
  for (const [name, src] of Object.entries(files)) {
    writeFileSync(join(root, 'app', 'src', name), src)
  }
  return root
}

function run(root: string): { status: number; stderr: string } {
  try {
    execFileSync(process.execPath, ['build/check-copy.mjs'], { cwd: root, encoding: 'utf8', stdio: 'pipe' })
    return { status: 0, stderr: '' }
  } catch (e) {
    const err = e as { status?: number; stderr?: string }
    return { status: err.status ?? -1, stderr: err.stderr ?? '' }
  }
}

describe('check-copy：JSX 可见文字', () => {
  test('JSX 文本里的裸 key（填写 key）被抓', () => {
    const root = fixture({ 'probe.tsx': 'export const p = <span>填写 key</span>\n' })
    const r = run(root)
    assert.equal(r.status, 1, `应失败：${r.stderr}`)
    assert.match(r.stderr, /裸 key/)
    assert.match(r.stderr, /probe\.tsx:1/)
  })

  test('代码里的 key 标识符（泛型、回调参数）不误报', () => {
    const root = fixture({
      'probe.ts': [
        'export function f<T>(key: string): Record<string, T> {',
        '  return [key].every(k => k.length > 0 && k.length <= 200) as never',
        '}',
      ].join('\n'),
    })
    assert.equal(run(root).status, 0, '纯代码 key 不该被抓')
  })
})

describe('check-copy：白名单按单个命中放行', () => {
  test('同一行：白名单命中放行，另一处照报', () => {
    /* 同一行两个「找回」：白名单只放行「找回旧词」，「找回」第二个命中必须报 */
    const root = fixture(
      { 'probe.tsx': 'export const p = <span>找回旧词</span><b>找回</b>\n' },
      `{ file: 'app/src/probe.tsx', match: '找回旧词', why: '测试放行' }`,
    )
    const r = run(root)
    assert.equal(r.status, 1, '同行第二个命中不能被整行放行')
    assert.equal((r.stderr.match(/命中「找回」/g) ?? []).length, 1, '只报一个命中')
  })
})

describe('check-copy：块注释保换行、行号准确', () => {
  test('多行块注释后的违例报实际行号', () => {
    /* 注释跨 1–4 行，违例在第 5 行；若不保换行会被报成第 2 行 */
    const src = [
      '/*',
      ' * 注释里的 “弯引号” 不算文案，不该报',
      ' */',
      '',
      'export const p = <span>“错”</span>',
    ].join('\n')
    const root = fixture({ 'probe.tsx': src + '\n' })
    const r = run(root)
    assert.equal(r.status, 1)
    assert.match(r.stderr, /probe\.tsx:5/, `行号必须准确：${r.stderr}`)
    /* 「“错”」两个弯引号各算一次命中，都在第 5 行；注释里的 2 个不报 */
    assert.equal((r.stderr.match(/probe\.tsx:5/g) ?? []).length, 2, `两个命中都应报在第 5 行：${r.stderr}`)
    assert.equal((r.stderr.match(/命中「中文弯引号」/g) ?? []).length, 2, '注释里的不该报')
  })
})

describe('check-copy：干净文件通过', () => {
  test('无违例 → 退出码 0', () => {
    const root = fixture({ 'probe.tsx': 'export const p = <span>填写密钥</span>\n' })
    assert.equal(run(root).status, 0)
  })
})
