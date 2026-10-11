// @vitest-environment node
import { expect, test } from 'vitest'
import { mkdirSync, readFileSync, writeFileSync, copyFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { build } from 'esbuild'
import { testTempDir } from './temp-dir.ts'

test('F1 隐藏 Electron：逐行菜单几何不变、首击守卫、300px 日期与域切换', async () => {
  const evidence = process.env['F1_EVIDENCE_DIR']
  const dir = evidence ? join(evidence, `hidden-${Date.now()}`) : testTempDir(join(tmpdir(), 'reminder-f1-'))
  const repo = resolve(import.meta.dirname, '../..')
  mkdirSync(join(dir, 'dist/main'), { recursive: true })
  mkdirSync(join(dir, 'dist/renderer'), { recursive: true })
  mkdirSync(join(dir, 'shots'), { recursive: true })
  const alias = { '@core': join(repo, 'core/src') }
  for (const page of ['reminder', 'widget']) {
    await build({ entryPoints: [join(repo, `app/src/${page}/main.tsx`)], bundle: true,
      outfile: join(dir, `dist/renderer/${page}.js`), platform: 'browser', jsx: 'automatic', alias })
    writeFileSync(join(dir, `dist/renderer/${page}.html`), `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="${page}.css"></head><body><div id="root"></div><script src="${page}.js"></script></body></html>`)
  }
  for (const preload of ['preload', 'widget-preload']) {
    await build({ entryPoints: [join(repo, `main/src/${preload}.ts`)], bundle: true,
      outfile: join(dir, `dist/main/${preload}.cjs`), platform: 'node', format: 'cjs', external: ['electron'] })
  }
  await build({ entryPoints: [join(repo, 'main/test/fixtures/reminder-hidden-f1.mjs')], bundle: true,
    outfile: join(dir, 'main.cjs'), platform: 'node', format: 'cjs', external: ['electron'], alias, loader: { '.sql': 'text' } })
  let code = 0, output = ''
  try {
    output = execFileSync(process.execPath, [join(repo, 'main/test/fixtures/widget-hidden-runner-r2.mjs'),
      createRequire(import.meta.url)('electron') as string, dir, repo],
    { windowsHide: true, encoding: 'utf8', timeout: 90_000 })
  } catch (e) {
    const error = e as { status?: number; stdout?: string }
    code = error.status ?? 1; output = String(error.stdout ?? e)
  }
  if (evidence) {
    for (const name of ['result.json', 'hidden-run.log', 'electron-processes.json']) copyFileSync(join(dir, name), join(evidence, name))
    const shots = process.env['F1_SHOTS_DIR'] ?? join(evidence, 'shots')
    mkdirSync(shots, { recursive: true })
    for (const shot of readdirSync(join(dir, 'shots'))) copyFileSync(join(dir, 'shots', shot), join(shots, shot))
    writeFileSync(join(evidence, 'hidden-summary.log'), output)
  }
  const result = JSON.parse(readFileSync(join(dir, 'result.json'), 'utf8'))
  expect(code, JSON.stringify(result)).toBe(0)
  expect(result.verdict, JSON.stringify(result)).toBe('pass')
  expect(result.showEvents).toBe(0)
  expect(result.focusEvents).toBe(0)
}, 100_000)
