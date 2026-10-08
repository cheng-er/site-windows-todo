// @vitest-environment node
import { expect, test } from 'vitest'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { build } from 'esbuild'
import { testTempDir } from './temp-dir.ts'
import { successful } from './fixtures/widget-hidden-runner-r2.mjs'

test.each(['fail', 'error', undefined])('N2：Electron exit 0、行为结果 %s，启动器必须失败', verdict => {
  expect(successful(0, false, 0, { verdict, checks: [{ ok: false }] })).toBe(false)
})
test('N2：仅完整通过且无超时无残留才成功', () => {
  const result = { verdict: 'pass', checks: [{ ok: true }] }
  expect(successful(0, false, 0, result)).toBe(true)
  expect(successful(0, true, 0, result)).toBe(false)
  expect(successful(0, false, 1, result)).toBe(false)
  expect(successful(0, false, 0, { ...result, checks: [{ ok: false }] })).toBe(false)
})

test('N1 真实隐藏 Electron：省略恢复回声，之后唯一真实变化仍查询并渲染', async () => {
  const dir = testTempDir(join(tmpdir(), 'widget-hidden-r2-'))
  const repo = resolve(import.meta.dirname, '../..')
  mkdirSync(join(dir, 'dist/main'), { recursive: true })
  mkdirSync(join(dir, 'dist/renderer'), { recursive: true })
  const alias = { '@core': join(repo, 'core/src') }
  await build({ entryPoints: [join(repo, 'app/src/widget/main.tsx')], bundle: true,
    outfile: join(dir, 'dist/renderer/ui.js'), platform: 'browser', jsx: 'automatic', alias })
  await build({ entryPoints: [join(repo, 'main/src/widget-preload.ts')], bundle: true,
    outfile: join(dir, 'dist/main/widget-preload.cjs'), platform: 'node', format: 'cjs', external: ['electron'] })
  await build({ entryPoints: [join(repo, 'main/test/fixtures/widget-hidden-r2.ts')], bundle: true,
    outfile: join(dir, 'main.cjs'), platform: 'node', format: 'cjs', target: 'node24', external: ['electron'], alias, loader: { '.sql': 'text' } })
  writeFileSync(join(dir, 'dist/renderer/widget.html'), '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="ui.css"></head><body><div id="root"></div><script src="ui.js"></script></body></html>')
  const executable = createRequire(import.meta.url)('electron') as string
  let output = '', code = 0
  try {
    output = execFileSync(process.execPath, [join(repo, 'main/test/fixtures/widget-hidden-runner-r2.mjs'), executable, dir, dir],
      { windowsHide: true, encoding: 'utf8', timeout: 90_000 })
  } catch (e) {
    const error = e as { status?: number; stdout?: string }
    code = error.status ?? 1
    output = String(error.stdout ?? e)
  }
  const evidence = process.env['P143D2_R2_EVIDENCE_DIR']
  if (evidence) {
    for (const name of ['result.json', 'hidden-run.log', 'electron-processes.json']) copyFileSync(join(dir, name), join(evidence, `widget-${name}`))
    writeFileSync(join(evidence, 'hidden-summary.log'), output)
  }
  const result = JSON.parse(readFileSync(join(dir, 'result.json'), 'utf8'))
  expect(code, JSON.stringify(result)).toBe(0)
  expect(result.verdict, JSON.stringify(result.checks.filter((c: { ok: boolean }) => !c.ok))).toBe('pass')
  expect(result.showEvents).toBe(0)
  expect(result.focusEvents).toBe(0)
}, 100_000)
