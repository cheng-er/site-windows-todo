import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const native = vi.hoisted(() => ({
  windows: [] as ShotWin[],
  ipc: new Map<string, (...args: unknown[]) => unknown>(),
  sources: vi.fn(),
  displays: [] as Display[],
  cursor: { x: 0, y: 0 },
}))

interface Display { id: number; bounds: { x: number; y: number; width: number; height: number }; scaleFactor: number }
interface ShotWin {
  options: { x: number; y: number; width: number; height: number }
  visible: boolean
  destroyed: boolean
  focused: boolean
  focusCalls: number
  contents: {
    id: number
    isDestroyed: () => boolean
    mainFrame: { url: string }
    setWindowOpenHandler: () => void
    send: (channel: string, id: string) => void
  }
  isDestroyed: () => boolean
  isVisible: () => boolean
  isFocused: () => boolean
  focus: () => void
  show: () => void
  hide: () => void
  destroy: () => void
  webContents: ShotWin['contents']
}

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  class Window extends EventEmitter {
    options: ShotWin['options']
    visible = false
    destroyed = false
    focused = false
    focusCalls = 0
    contents: ShotWin['contents']
    constructor(options: ShotWin['options']) {
      super()
      this.options = options
      native.windows.push(this as unknown as ShotWin)
      this.contents = Object.assign(new EventEmitter(), {
        id: native.windows.length,
        isDestroyed: () => this.destroyed,
        mainFrame: { url: 'http://fixture.local/capture.html' },
        setWindowOpenHandler: vi.fn(),
        send: (channel: string, id: string) => {
          this.alive()
          if (channel !== 'capture-shot:measure') return
          queueMicrotask(() => {
            if (this.destroyed) return
            native.ipc.get('capture-shot:viewport')?.(
              { sender: this.contents, senderFrame: this.contents.mainFrame },
              { requestId: id, width: this.options.width, height: this.options.height },
            )
          })
        },
      })
    }
    alive(): void { if (this.destroyed) throw Error('Object has been destroyed') }
    get webContents(): ShotWin['contents'] { this.alive(); return this.contents }
    isDestroyed(): boolean { return this.destroyed }
    isVisible(): boolean { this.alive(); return this.visible }
    isFocused(): boolean { this.alive(); return this.focused }
    focus(): void { this.alive(); this.focusCalls += 1; this.focused = true }
    hide(): void { this.alive(); this.visible = false; this.emit('hide') }
    show(): void { this.alive(); this.visible = true }
    setBounds(bounds: ShotWin['options']): void { this.alive(); Object.assign(this.options, bounds) }
    setContentBounds(bounds: ShotWin['options']): void { this.alive(); Object.assign(this.options, bounds) }
    getBounds(): ShotWin['options'] { this.alive(); return this.getContentBounds() }
    getContentBounds(): ShotWin['options'] {
      this.alive()
      const { x, y, width, height } = this.options
      return { x, y, width, height }
    }
    setAlwaysOnTop(): void { this.alive() }
    setVisibleOnAllWorkspaces(): void { this.alive() }
    setFullScreen(): void { this.alive() }
    async loadURL(url: string): Promise<void> { this.webContents.mainFrame.url = url }
    destroy(): void { this.alive(); this.destroyed = true; this.visible = false; this.focused = false; this.emit('closed') }
  }
  return {
    BrowserWindow: Window,
    ipcMain: {
      handle: (ch: string, fn: (...args: unknown[]) => unknown) => native.ipc.set(ch, fn),
      on: (ch: string, fn: (...args: unknown[]) => unknown) => native.ipc.set(ch, fn),
    },
    app: { once: vi.fn() },
    desktopCapturer: { getSources: native.sources },
    screen: {
      getAllDisplays: () => native.displays,
      getCursorScreenPoint: () => native.cursor,
      getDisplayNearestPoint: (point: { x: number; y: number }) => native.displays.find(d =>
        point.x >= d.bounds.x && point.x < d.bounds.x + d.bounds.width
        && point.y >= d.bounds.y && point.y < d.bounds.y + d.bounds.height) ?? native.displays[0],
    },
  }
})

import { BrowserWindow } from 'electron'
import { createCaptureShotWindows } from '../src/capture-shot-window.ts'

const image = (width: number, height: number) => ({
  isEmpty: () => false,
  getSize: () => ({ width, height }),
  toDataURL: () => 'data:image/png;base64,PNG',
  crop: () => ({ getSize: () => ({ width: 1, height: 1 }), resize: () => ({ toPNG: () => Buffer.from('PNG') }) }),
})

beforeEach(() => {
  vi.useFakeTimers()
  native.windows = []
  native.ipc.clear()
  native.sources.mockReset()
  native.displays = [
    { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 },
    { id: 2, bounds: { x: 1920, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 },
  ]
  native.cursor = { x: 8, y: 8 }
  native.sources.mockResolvedValue([
    { display_id: '1', thumbnail: image(1920, 1080) },
    { display_id: '2', thumbnail: image(1920, 1080) },
  ])
  vi.stubEnv('GCJL_SHOT_DEBUG', '')
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.useRealTimers() })

function pointAt(id: number): void {
  const display = native.displays.find(d => d.id === id)
  if (!display) throw Error('no display')
  native.cursor = { x: display.bounds.x + 8, y: display.bounds.y + 8 }
}
function quiet(win: ShotWin): void { win.focusCalls = 0; win.focused = false }

async function start() {
  const complete = vi.fn(async () => ({ ok: true, json: { text: '字' }, provider: 'f', providerId: 'f', model: 'm', ms: 0 }))
  const adapter = createCaptureShotWindows({ available: () => true, contentScope: () => ({ title: false, steps: false, note: false, timeline: false }), complete }, 'http://fixture.local/')
  const owner = new BrowserWindow({ x: 0, y: 0, width: 640, height: 200 }) as unknown as ShotWin
  owner.visible = true
  adapter.registerOwner(owner as unknown as BrowserWindow)
  const event = { sender: owner.webContents, senderFrame: owner.webContents.mainFrame }
  const job = native.ipc.get('capture-shot:start')!(event, 'one')
  await vi.advanceTimersByTimeAsync(150)
  const A = native.windows[1]
  const B = native.windows[2]
  if (!A || !B) throw Error('两屏框选窗没有建起来')
  return { job, adapter, owner, A, B, event }
}
async function settle(h: Awaited<ReturnType<typeof start>>): Promise<void> {
  if (h.adapter.isSelecting()) {
    native.ipc.get('capture-shot:cancel')!(h.event, 'one')
  }
  await h.job
}

test('E-r8-R7I1 初始焦点与 refocus 共用按鼠标屏选窗', () => {
  const src = readFileSync(join(__dirname, '../src/capture-shot-window.ts'), 'utf8')
  expect(src.match(/getDisplayNearestPoint/g)?.length).toBe(1)
  expect(src.match(/pickSelectorByMouseScreen\(/g)?.length).toBe(2)
})

test('E-r8-R7I1 已有框选窗拿着焦点时一次 focus 都不调', async () => {
  pointAt(2)
  const h = await start()
  try {
    expect(h.adapter.isSelecting()).toBe(true)
    quiet(h.A); quiet(h.B)
    h.A.focused = true
    pointAt(2)
    h.adapter.refocusSelectors()
    expect(h.A.focusCalls).toBe(0)
    expect(h.B.focusCalls).toBe(0)
  } finally { await settle(h) }
})

test('E-r8-R7I1 鼠标在 A 屏时只对 A focus 一次', async () => {
  pointAt(2)
  const h = await start()
  try {
    quiet(h.A); quiet(h.B)
    pointAt(1)
    h.adapter.refocusSelectors()
    expect(h.A.focusCalls).toBe(1)
    expect(h.B.focusCalls).toBe(0)
    expect(h.A.visible).toBe(true)
  } finally { await settle(h) }
})

test('E-r8-R7I1 A 已销毁时退回会话开始的初始焦点窗', async () => {
  pointAt(2)
  const h = await start()
  try {
    expect(h.B.focusCalls).toBe(1)
    expect(h.A.focusCalls).toBe(0)
    quiet(h.A); quiet(h.B)
    h.A.destroy()
    pointAt(1)
    expect(() => h.adapter.refocusSelectors()).not.toThrow()
    expect(h.A.focusCalls).toBe(0)
    expect(h.B.focusCalls).toBe(1)
  } finally { await h.job }
})

test('E-r9-R8N1 鼠标屏框选窗存活但隐藏时 focus 可见的初始窗', async () => {
  pointAt(2)
  const h = await start()
  try {
    quiet(h.A); quiet(h.B)
    h.A.hide()
    pointAt(1)
    h.adapter.refocusSelectors()
    expect(h.A.focusCalls).toBe(0)
    expect(h.B.focusCalls).toBe(1)
  } finally { await settle(h) }
})

test('E-r9-R8N1 鼠标屏没有框选窗且初始窗隐藏时不 focus', async () => {
  pointAt(1)
  const h = await start()
  try {
    quiet(h.A); quiet(h.B)
    h.A.hide()
    native.displays.push({ id: 3, bounds: { x: 3840, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 })
    pointAt(3)
    expect(() => h.adapter.refocusSelectors()).not.toThrow()
    expect(h.A.focusCalls).toBe(0)
    expect(h.B.focusCalls).toBe(0)
  } finally { await settle(h) }
})

test('E-r8-R7I1 鼠标屏和初始焦点窗都不可用时不 focus 也不抛错', async () => {
  pointAt(1)
  const h = await start()
  try {
    quiet(h.A); quiet(h.B)
    h.A.destroyed = true
    h.A.visible = false
    h.B.visible = false
    pointAt(1)
    expect(() => h.adapter.refocusSelectors()).not.toThrow()
    expect(h.A.focusCalls).toBe(0)
    expect(h.B.focusCalls).toBe(0)
  } finally { await settle(h) }
})
