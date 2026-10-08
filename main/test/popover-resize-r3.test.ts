// @vitest-environment node
import { beforeAll, expect, test } from 'vitest'
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { spawn, execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { build } from 'esbuild'
import { testTempDir } from './temp-dir.ts'

interface Geometry {
  viewport: number[]; left: number; top: number; right: number; bottom: number
  width: number; height: number; maxHeight: string; sameInstance: boolean; focusInside: boolean
  anchorLeft: number; anchorRight: number
}
let rows: { mode: string; kind: string; hidden: boolean; before: Geometry; after: Geometry }[]

beforeAll(async () => {
  const dir = testTempDir(join(tmpdir(), 'popover-r3-'))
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
    const child = spawn(executable, [join(repo, 'main/test/fixtures/popover-resize-r3.cjs'), dir], { env, windowsHide: true })
    child.stdout.on('data', chunk => { output += chunk.toString() })
    child.stderr.on('data', chunk => { output += chunk.toString() })
    const timer = setTimeout(() => {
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
  const evidence = process.env['P143A_R3_EVIDENCE_DIR']
  if (evidence) {
    copyFileSync(join(dir, 'geometry.json'), join(evidence, 'r3-ui-geometry.json'))
    writeFileSync(join(evidence, 'r3-hidden-electron.log'), output)
  }
  rows = JSON.parse(readFileSync(join(dir, 'geometry.json'), 'utf8'))
  expect(rows).toHaveLength(8)
}, 85000)

test.each(['filter', 'date', 'row', 'batch'])('r3 %s：保持挂载从1280×800缩至1024×640，实际外框四边留8px', mode => {
  const row = rows.find(r => r.mode === mode && r.kind === 'resize')!
  expect(row.hidden).toBe(true)
  expect(row.before.viewport).toEqual([1280, 800])
  expect(row.after.viewport).toEqual([1024, 640])
  expect(row.after.sameInstance).toBe(true)
  expect(row.after.focusInside).toBe(true)
  expect(row.after.width).toBeGreaterThan(0)
  expect(row.after.height).toBeGreaterThan(0)
  expect(row.after.left, JSON.stringify(row)).toBeGreaterThanOrEqual(8)
  expect(row.after.top, JSON.stringify(row)).toBeGreaterThanOrEqual(8)
  expect(row.after.right, JSON.stringify(row)).toBeLessThanOrEqual(1016)
  expect(row.after.bottom, JSON.stringify(row)).toBeLessThanOrEqual(632)
})

test.each(['filter', 'date'])('r3 %s：同坐标新anchor重渲染保留实际限高', mode => {
  const row = rows.find(r => r.mode === mode && r.kind === 'same-anchor')!
  expect(row.hidden).toBe(true)
  expect(row.after.sameInstance).toBe(true)
  expect(row.before.maxHeight).toBe('306px')
  expect(row.after.maxHeight).toBe(row.before.maxHeight)
  expect(row.after.height).toBeLessThanOrEqual(306)
})

test.each(['filter', 'date'])('r3 %s：缩窗重测当前元素锚点，保持与按钮对齐', mode => {
  const row = rows.find(r => r.mode === mode && r.kind === 'live-anchor')!
  expect(row.hidden).toBe(true)
  expect(row.after.sameInstance).toBe(true)
  expect(row.after.focusInside).toBe(true)
  expect(row.after.anchorLeft).toBe(row.before.anchorLeft - 256)
  expect(row.after.left).toBeGreaterThanOrEqual(8)
  expect(row.after.right).toBeLessThanOrEqual(1016)
  expect(row.after.top).toBeGreaterThanOrEqual(8)
  expect(row.after.bottom).toBeLessThanOrEqual(632)
  if (mode === 'filter') expect(row.after.left).toBe(row.after.anchorLeft)
  else expect(row.after.right).toBe(row.after.anchorRight)
})
