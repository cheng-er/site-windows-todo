// @vitest-environment node
import { expect, test } from 'vitest'
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { spawn, execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { build } from 'esbuild'
import { testTempDir } from './temp-dir.ts'
import { MIN_WINDOW } from '../src/ui-state.ts'

test('r2 1024×640：筛选、行菜单、批量菜单、日期面板贴四边时实际外框各留 8px', async () => {
  expect(MIN_WINDOW).toEqual({ width: 1024, height: 640 })
  const dir = testTempDir(join(tmpdir(), 'popover-r2-'))
  const repo = resolve(import.meta.dirname, '../..')
  await build({ entryPoints: [join(repo, 'app/test/fixtures/popover-geometry-r2.tsx')],
    bundle: true, outfile: join(dir, 'ui.js'), platform: 'browser', jsx: 'automatic',
    alias: { '@core': join(repo, 'core/src') } })
  writeFileSync(join(dir, 'index.html'), '<!doctype html><html data-theme="light"><head><meta charset="utf-8"><link rel="stylesheet" href="ui.css"></head><body><div id="root"></div><script src="ui.js"></script></body></html>')
  const executable = createRequire(import.meta.url)('electron') as string
  const env = { ...process.env }
  delete env['ELECTRON_RUN_AS_NODE']
  let output = ''
  await new Promise<void>((done, fail) => {
    const child = spawn(executable, [join(repo, 'main/test/fixtures/popover-geometry-r2.cjs'), dir], { env, windowsHide: true })
    child.stdout.on('data', chunk => { output += chunk.toString() })
    child.stderr.on('data', chunk => { output += chunk.toString() })
    const timer = setTimeout(() => {
      // 只强杀本测试启动的 PID 及其子进程，75 秒上限。
      if (child.pid && process.platform === 'win32') execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true })
      else child.kill('SIGKILL')
      fail(new Error(`隐藏 Electron 超时：${output}`))
    }, 75000)
    child.once('error', error => { clearTimeout(timer); fail(error) })
    child.once('close', code => {
      clearTimeout(timer)
      if (code === 0) done()
      else fail(new Error(`隐藏 Electron exit ${code}：${output}`))
    })
  })
  if (process.env['P143A_R2_EVIDENCE_DIR']) {
    copyFileSync(join(dir, 'geometry.json'), join(process.env['P143A_R2_EVIDENCE_DIR'], 'r2-ui-geometry.json'))
    writeFileSync(join(process.env['P143A_R2_EVIDENCE_DIR'], 'r2-hidden-electron.log'), output)
  }
  const rows = JSON.parse(readFileSync(join(dir, 'geometry.json'), 'utf8'))
  expect(rows).toHaveLength(16)
  for (const row of rows) {
    expect(row.hidden, JSON.stringify(row)).toBe(true)
    expect(row.viewport).toEqual([1024, 640])
    // DOMRect 是含 padding、border 的最终外框，不能仅用写入的 maxWidth 证明。
    expect(row.width).toBeGreaterThan(0)
    expect(row.height).toBeGreaterThan(0)
    expect(row.left, JSON.stringify(row)).toBeGreaterThanOrEqual(8)
    expect(row.top, JSON.stringify(row)).toBeGreaterThanOrEqual(8)
    expect(row.right, JSON.stringify(row)).toBeLessThanOrEqual(1016)
    expect(row.bottom, JSON.stringify(row)).toBeLessThanOrEqual(632)
  }
}, 85000)
