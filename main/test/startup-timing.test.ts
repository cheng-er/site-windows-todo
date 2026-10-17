// @vitest-environment node
import { expect, test, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { mkdtemp, readFile, writeFile, mkdir, readdir, stat } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { appendStartupTiming, parseRendererTiming, StartupTiming } from '../src/startup-timing.ts'

// Exercise the actual module bootstrap, including where it enables timing persistence.
const mainSource = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8')
const bootstrap = mainSource.slice(mainSource.indexOf('configureUserData(app, process.env)'), mainSource.indexOf('function main(): void'))
function runBootstrap(timing: StartupTiming, userData: string, ownsLock: boolean) {
  const app = { getPath: () => userData, requestSingleInstanceLock: vi.fn(() => ownsLock), quit: vi.fn(), on: vi.fn() }
  const main = vi.fn()
  runInNewContext(bootstrap, { app, process: { env: {} }, join, startupTiming: timing, main,
    configureUserData: vi.fn(), registerPhotoScheme: vi.fn(), checkShotDebugIsolation: () => true, showMainWindow: vi.fn() })
  return { app, main }
}

test.each([false, true])('second instance does not create or modify timing history (existing=%s)', async existing => {
  const dir = await mkdtemp(join(tmpdir(), 'perf-second-instance-'))
  const file = join(dir, 'startup-timing.json')
  const content = '{"version":1,"runs":[]}'
  if (existing) await writeFile(file, content)
  const modified = existing ? (await stat(file)).mtimeMs : null
  const timing = new StartupTiming('second', 1000)
  timing.mark('main.module-start')
  const { app, main } = runBootstrap(timing, dir, false)
  expect(app.requestSingleInstanceLock).toHaveBeenCalledOnce()
  expect(app.quit).toHaveBeenCalledOnce()
  expect(main).not.toHaveBeenCalled()
  expect(await timing.flush()).toBe(false)
  expect(await readdir(dir)).toEqual(existing ? ['startup-timing.json'] : [])
  if (existing) {
    expect(await readFile(file, 'utf8')).toBe(content)
    expect((await stat(file)).mtimeMs).toBe(modified)
  }
  expect(timing.snapshot().marks[0]?.name).toBe('main.module-start')
})

test('single instance owner persists its module-start mark', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'perf-first-instance-'))
  const timing = new StartupTiming('first', 1000)
  timing.mark('main.module-start')
  const { app, main } = runBootstrap(timing, dir, true)
  expect(app.quit).not.toHaveBeenCalled()
  expect(main).toHaveBeenCalledOnce()
  expect(await timing.flush()).toBe(true)
  const saved = JSON.parse(await readFile(join(dir, 'startup-timing.json'), 'utf8'))
  expect(saved.runs[0].marks[0].name).toBe('main.module-start')
})

test('startup history round trips, replaces a session snapshot and keeps the latest 20', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'perf-timing-'))
  const file = join(dir, 'startup-timing.json')
  for (let i = 0; i < 24; i++) {
    const timing = new StartupTiming(String(i), 1000)
    timing.mark('main.module-start', { count: i })
    expect(await appendStartupTiming(file, timing.snapshot())).toBe(true)
  }
  const timing = new StartupTiming('23', 1000)
  timing.mark('main.selfcheck-end')
  await appendStartupTiming(file, timing.snapshot())
  const history = JSON.parse(await readFile(file, 'utf8'))
  expect(history.version).toBe(1)
  expect(history.runs).toHaveLength(20)
  expect(history.runs[0].id).toBe('4')
  expect(history.runs[19].marks[0].name).toBe('main.selfcheck-end')
})

test('corrupt or invalid history is rebuilt; unwritable target never rejects', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'perf-timing-'))
  const file = join(dir, 'startup-timing.json')
  const timing = new StartupTiming('test', 1000)
  timing.mark('main.module-start')
  for (const content of ['{broken', '{"version":1,"runs":[null]}']) {
    await writeFile(file, content)
    expect(await appendStartupTiming(file, timing.snapshot())).toBe(true)
    expect(JSON.parse(await readFile(file, 'utf8')).runs).toHaveLength(1)
  }
  await mkdir(join(dir, 'directory'))
  expect(await appendStartupTiming(join(dir, 'directory'), timing.snapshot())).toBe(false)
})

test('renderer marks are bounded, numeric, allowlisted and aligned to the main clock', () => {
  const timing = new StartupTiming('test', 1000)
  const payload = { timeOrigin: 1020, marks: [{ name: 'renderer.first-content-painted', atMs: 5, details: { count: 12 } }] }
  const parsed = parseRendererTiming(payload)
  expect(parsed).not.toBeNull()
  timing.mergeRenderer(parsed!)
  expect(timing.snapshot().marks[0]).toEqual({ name: 'renderer.first-content-painted', atMs: 25, source: 'renderer', details: { count: 12 } })
  for (const bad of [null, { ...payload, timeOrigin: Infinity }, { ...payload, marks: Array(129).fill(payload.marks[0]) },
    { ...payload, marks: [{ name: 'arbitrary', atMs: 0 }] },
    { ...payload, marks: [{ name: 'renderer.script-start', atMs: -1 }] },
    { ...payload, marks: [{ name: 'renderer.script-start', atMs: 1, details: { text: 'private content' } }] }]) {
    expect(parseRendererTiming(bad)).toBeNull()
  }
})

test('关闭计时等待已排队写入和最终快照，关闭后迟到的埋点及 flush 不再写盘', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'perf-timing-close-'))
  const file = join(dir, 'startup-timing.json')
  const timing = new StartupTiming('closing', 1000)
  timing.setFile(file)
  timing.mark('main.before-quit')
  const queued = timing.flush()
  timing.mark('main.final-mark')
  const closing = timing.close()
  expect(timing.close()).toBe(closing)
  expect(await closing).toBe(true)
  expect(await queued).toBe(true)
  const saved = await readFile(file, 'utf8')
  expect(JSON.parse(saved).runs[0].marks.map((m: { name: string }) => m.name))
    .toEqual(['main.before-quit', 'main.final-mark'])
  timing.mark('main.late-mark')
  timing.mergeRenderer({ timeOrigin: 1000, marks: [{ name: 'renderer.script-start', atMs: 1 }] })
  timing.setFile(join(dir, 'late.json'))
  expect(timing.flush()).toBe(closing)
  expect(await readFile(file, 'utf8')).toBe(saved)
  expect(await readdir(dir)).toEqual(['startup-timing.json'])
})
