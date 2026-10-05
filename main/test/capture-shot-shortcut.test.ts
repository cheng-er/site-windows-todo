import { expect, test, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { openDb, type Db } from '@core/db.ts'
import { CaptureService, type CaptureWindowLike, type CaptureWinHandlers } from '../src/capture-service.ts'
import { CaptureShotService } from '../src/capture-shot-service.ts'
import { restoreState } from '../../app/src/capture/logic.ts'
import { SEED_CAPTURE_TEXT, readSeedCapture, seedCaptureState } from '../../build/capture-p2e-seed.mjs'

const SCHEMA = readFileSync(join(__dirname, '../../core/schema/001-init.sql'), 'utf8')
function makeDb(): Db {
  const db = openDb(':memory:')
  db.exec(SCHEMA)
  return db
}

class StubWin implements CaptureWindowLike {
  calls: string[] = []
  visible = false
  destroyed = false
  focused = false
  loading = false
  h: CaptureWinHandlers
  constructor(h: CaptureWinHandlers) { this.h = h }
  isDestroyed(): boolean { return this.destroyed }
  isVisible(): boolean { return this.visible }
  isFocused(): boolean { return this.focused }
  show(): void { this.visible = true; this.calls.push('show') }
  hide(): void { this.visible = false; this.focused = false; this.calls.push('hide') }
  focus(): void { this.focused = true; this.calls.push('focus') }
  blur(): void { this.focused = false; this.calls.push('blur') }
  setAlwaysOnTop(f: boolean): void { this.calls.push(`aot:${f}`) }
  setBounds(): void { this.calls.push('bounds') }
  webContents = { send: (): void => {}, isLoading: (): boolean => this.loading }
}

class StubSelector {
  destroyed = false
  calls: string[] = []
  isDestroyed(): boolean { return this.destroyed }
  focus(): void {
    if (this.destroyed) throw Error('Object has been destroyed')
    this.calls.push('focus')
  }
  destroy(): void { this.destroyed = true }
}

function flush(): Promise<void> {
  return Promise.resolve().then(() => Promise.resolve()).then(() => Promise.resolve()).then(() => Promise.resolve()).then(() => Promise.resolve()).then(() => Promise.resolve())
}

const box = { displayId: 1, rect: { x: 10, y: 20, width: 100, height: 80 } }

function harness(patch: { restore?: () => void; closeDuring?: (h: ReturnType<typeof base>) => void } = {}) {
  return base(patch)
}

function base(patch: { restore?: () => void; closeDuring?: (h: Harness) => void } = {}): Harness {
  const wins: StubWin[] = []
  const selector = new StubSelector()
  let choose!: (choice: unknown) => void
  const gateway = {
    available: () => true,
    contentScope: () => ({ title: false, steps: false, note: false, timeline: false }),
    complete: vi.fn(async () => ({ ok: true, json: { text: '字' }, provider: 'f', providerId: 'f', model: 'm', ms: 0 })),
  }
  const h = {
    selector,
    wins,
    win: null as unknown as StubWin,
    shot: null as unknown as CaptureShotService<unknown>,
    svc: null as unknown as CaptureService,
    deps: null as unknown as Harness['deps'],
    choose: (v: unknown) => choose(v),
    gateway,
  } as Harness
  const deps = {
    gateway,
    hide: vi.fn(async () => { wins[0]?.hide() }),
    restore: vi.fn(() => { if (patch.restore) patch.restore(); else wins[0]?.show() }),
    capture: vi.fn(async () => [{ display: { id: 1, bounds: { x: 0, y: 0, width: 1000, height: 800 }, scaleFactor: 1 }, image: { fake: 'screen' }, imageSize: { width: 1000, height: 800 } }]),
    select: vi.fn(async () => await new Promise(r => { choose = r })),
    closeSelectors: vi.fn(() => {
      selector.destroy()
      patch.closeDuring?.(h)
    }),
    encode: vi.fn(() => Buffer.from('PNG')),
    onReading: vi.fn(),
  }
  const shot = new CaptureShotService(deps)
  const svc = new CaptureService({
    db: makeDb(),
    createWin: handlers => { const w = new StubWin(handlers); wins.push(w); return w },
    cursorWorkArea: () => ({ x: 0, y: 0, width: 1920, height: 1040 }),
    register: () => true,
    unregister: () => {},
    shotSession: {
      isSelecting: () => shot.isSelecting(),
      refocusSelectors: () => { if (!selector.isDestroyed()) selector.focus() },
    },
  })
  svc.start()
  svc.toggle()
  h.win = wins[0]!
  h.shot = shot
  h.svc = svc
  h.deps = deps
  return h
}

interface Harness {
  selector: StubSelector
  wins: StubWin[]
  win: StubWin
  shot: CaptureShotService<unknown>
  svc: CaptureService
  deps: {
    hide: ReturnType<typeof vi.fn>
    restore: ReturnType<typeof vi.fn>
    capture: ReturnType<typeof vi.fn>
    select: ReturnType<typeof vi.fn>
    closeSelectors: ReturnType<typeof vi.fn>
    encode: ReturnType<typeof vi.fn>
    onReading: ReturnType<typeof vi.fn>
  }
  choose: (v: unknown) => void
  gateway: { complete: ReturnType<typeof vi.fn> }
}

async function selecting(): Promise<{ h: Harness; job: Promise<unknown> }> {
  const h = harness()
  const job = h.shot.start(1, 'a')
  await flush()
  h.win.calls.length = 0
  h.selector.calls.length = 0
  return { h, job }
}

function expectOpenClose(h: Harness): void {
  const visible = h.win.visible
  h.svc.toggle()
  expect(h.win.visible).toBe(!visible)
  h.svc.toggle()
  expect(h.win.visible).toBe(visible)
}

test('E-r7-R6RB1 seed暂存可被产品restoreState读回非空原话', () => {
  const raw = seedCaptureState()
  expect(readSeedCapture(raw)).toEqual({ text: SEED_CAPTURE_TEXT })
  const restored = restoreState(raw)
  expect(restored?.text).toBe(SEED_CAPTURE_TEXT)
  expect(restored?.phase).toBe('input')
  expect(readSeedCapture(JSON.stringify({ v: 1, text: '' }))).toBeNull()
})

test('E-r7-R6RB1 会话进行中调toggle：小窗不show/hide、会话不结束、框选窗被focus', async () => {
  const { h, job } = await selecting()
  expect(h.win.visible).toBe(false)
  expect(h.shot.isSelecting()).toBe(true)
  h.svc.toggle()
  expect(h.win.calls.filter(c => c === 'show' || c === 'hide')).toEqual([])
  expect(h.win.visible).toBe(false)
  expect(h.selector.calls).toEqual(['focus'])
  expect(h.shot.isSelecting()).toBe(true)
  expect(h.shot.activeCount).toBe(1)
  h.choose(null)
  expect(await job).toMatchObject({ reason: 'cancelled' })
})

test('E-r7-R6RB1 会话正常结束后toggle恢复原来的开合', async () => {
  const { h, job } = await selecting()
  h.choose(box)
  expect(await job).toMatchObject({ ok: true })
  expect(h.shot.isSelecting()).toBe(false)
  expect(h.shot.activeCount).toBe(0)
  expect(h.win.visible).toBe(true)
  expectOpenClose(h)
})

for (const ending of ['failure', 'timeout', 'selector-closed', 'restore-throw'] as const) {
  test(`E-r7-R6RB1 ${ending} 异常收尾后toggle恢复原来的开合`, async () => {
    const h = ending === 'restore-throw' ? harness({ restore: () => { throw Error('恢复失败') } }) : harness()
    let job: Promise<unknown>
    if (ending === 'failure') {
      h.deps.capture.mockRejectedValueOnce(Error('capture failed'))
      job = h.shot.start(1, 'a')
    } else if (ending === 'timeout') {
      h.deps.select.mockRejectedValueOnce(Error('框选页面没有回报尺寸'))
      job = h.shot.start(1, 'a')
    } else {
      job = h.shot.start(1, 'a')
      await flush()
      if (ending === 'selector-closed') h.choose(null)
      else h.choose(null)
    }
    expect(await job).toMatchObject({ ok: false })
    expect(h.shot.isSelecting()).toBe(false)
    expect(h.shot.activeCount).toBe(0)
    expectOpenClose(h)
  })
}

test('E-r7-R6RB1 框选窗已销毁、会话未清时toggle不抛错、不显示小窗', async () => {
  let during: { threw?: unknown; shows?: number } = {}
  const h = harness({
    closeDuring: current => {
      expect(current.selector.destroyed).toBe(true)
      expect(current.shot.isSelecting()).toBe(true)
      try {
        current.svc.toggle()
        during = { shows: current.win.calls.filter(c => c === 'show').length }
      } catch (error) {
        during = { threw: error, shows: current.win.calls.filter(c => c === 'show').length }
      }
    },
  })
  const job = h.shot.start(1, 'a')
  await flush()
  const showsBefore = h.win.calls.filter(c => c === 'show').length
  h.choose(null)
  expect(await job).toMatchObject({ reason: 'cancelled' })
  expect(during.threw).toBeUndefined()
  expect(during.shows).toBe(showsBefore)
  expect(h.win.visible).toBe(true)
})

test('E-r7-R6RB1 读取中toggle仍收起小窗，不走框选守卫', async () => {
  const { h, job } = await selecting()
  let finish!: (value: unknown) => void
  h.gateway.complete.mockImplementationOnce(async () => await new Promise(resolve => { finish = resolve }))
  h.choose(box)
  await flush()
  expect(h.shot.isSelecting()).toBe(false)
  expect(h.shot.activeCount).toBe(1)
  expect(h.win.visible).toBe(true)
  h.win.calls.length = 0
  h.svc.toggle()
  expect(h.win.calls).toContain('hide')
  expect(h.win.visible).toBe(false)
  finish({ ok: true, json: { text: '字' }, provider: 'f', providerId: 'f', model: 'm', ms: 0 })
  expect(await job).toMatchObject({ ok: true })
})

test('E-r7-R6RB1 装配用截图会话做唯一状态源；托盘菜单不调用show', () => {
  const shot = readFileSync(join(__dirname, '../src/capture-shot-service.ts'), 'utf8')
  const capture = readFileSync(join(__dirname, '../src/capture-service.ts'), 'utf8')
  const windowSrc = readFileSync(join(__dirname, '../src/capture-window.ts'), 'utf8')
  const adapter = readFileSync(join(__dirname, '../src/capture-shot-window.ts'), 'utf8')
  const tray = readFileSync(join(__dirname, '../src/tray.ts'), 'utf8')
  const main = readFileSync(join(__dirname, '../src/main.ts'), 'utf8')
  expect(shot).toMatch(/isSelecting\(\):boolean\{/)
  expect(shot).toContain("session.phase!=='reading'")
  expect(capture).toContain('shotSession?.isSelecting()')
  expect(capture).toContain('refocusSelectors()')
  expect(windowSrc).toMatch(/shotSession:\s*shots/)
  expect(adapter).toContain('pickSelectorByMouseScreen(')
  expect(adapter).toContain('isFocused()')
  expect(adapter).toContain('refocusSelectors')
  expect(tray).not.toMatch(/CaptureService|startCapture|captureSvc/)
  expect(main).not.toMatch(/captureSvc\?\.show|captureSvc\?\.toggle/)
})
