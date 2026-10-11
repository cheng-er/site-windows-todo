import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { AppTray } from '../src/tray.ts'
import type { Db } from '@core/db.ts'
import {
  bindMainRaise, handleActivate, handleOpenUnanswered, handleQuickAdd,
  interceptMainRaise, presentUnprotected, showMainWindow,
} from '../src/main-raise.ts'

const h = vi.hoisted(() => {
  class Image { addRepresentation(): void {} isEmpty(): boolean { return false } getScaleFactors(): number[] { return [1, 2] } setTemplateImage(): void {} }
  const trays: FakeTray[] = []
  class FakeTray {
    listeners = new Map<string, Array<() => void>>()
    menu: Array<{ label?: string; click?: () => void }> = []
    constructor() { trays.push(this) }
    setImage(): void {}
    setToolTip(): void {}
    on(ev: string, fn: () => void): void {
      const list = this.listeners.get(ev) ?? []
      list.push(fn)
      this.listeners.set(ev, list)
    }
    emit(ev: string): void { for (const fn of this.listeners.get(ev) ?? []) fn() }
    setContextMenu(menu: FakeTray['menu']): void { this.menu = menu }
    destroy(): void {}
  }
  return { Image, Tray: FakeTray, trays }
})
vi.mock('electron', () => ({
  app: { isPackaged: false },
  Tray: h.Tray,
  Menu: { buildFromTemplate: (items: Array<{ label?: string; click?: () => void }>) => {
    const latestTray = h.trays.at(-1)
    if (latestTray) latestTray.menu = items
    return items
  } },
  nativeTheme: { on(): void {}, off(): void {} },
  nativeImage: { createEmpty: () => new h.Image() },
}))

interface FakeWin {
  visible: boolean
  minimized: boolean
  destroyed: boolean
  loading: boolean
  calls: string[]
  isDestroyed: () => boolean
  isVisible: () => boolean
  isMinimized: () => boolean
  hide: () => void
  show: () => void
  focus: () => void
  restore: () => void
  webContents: { isLoading: () => boolean; once: (ev: string, cb: () => void) => void; send: (ch: string, payload?: unknown) => void }
}

let selecting = false
let refocus = 0
let present = 0
let win: FakeWin

function makeWin(visible: boolean): FakeWin {
  const row: FakeWin = {
    visible, minimized: false, destroyed: false, loading: false, calls: [],
    isDestroyed: () => row.destroyed,
    isVisible: () => row.visible,
    isMinimized: () => row.minimized,
    hide: () => { row.visible = false; row.calls.push('hide') },
    show: () => { row.visible = true; row.calls.push('show') },
    focus: () => { row.calls.push('focus') },
    restore: () => { row.minimized = false; row.calls.push('restore') },
    webContents: {
      isLoading: () => row.loading,
      once: (_ev, cb) => { row.calls.push('once'); cb() },
      send: (ch) => { row.calls.push(`send:${ch}`) },
    },
  }
  return row
}
function bind(target = win): void {
  bindMainRaise({
    isSelecting: () => selecting,
    refocusSelectors: () => { refocus += 1 },
    present: () => { present += 1; target.show(); target.focus() },
  })
}
function resetCounts(): void { refocus = 0; present = 0; win.calls.length = 0 }
function item(label: string): () => void {
  const found = h.trays[0]?.menu.find(row => row.label?.includes(label))
  if (!found?.click) throw Error(`菜单没有${label}`)
  return found.click
}

beforeEach(() => {
  selecting = false
  refocus = 0
  present = 0
  h.trays.length = 0
  win = makeWin(false)
  bind()
})
afterEach(() => { bindMainRaise(null) })

function tray(getWindow: () => FakeWin | undefined = () => win) {
  let quit = 0
  let cleared = 0
  const row = new AppTray({
    db: { all: () => [] } as unknown as Db,
    getWindow: () => getWindow() as unknown as Electron.BrowserWindow,
    showWindow: () => { showMainWindow() },
    interceptRaise: interceptMainRaise,
    syncNow: () => {},
    quit: () => { quit += 1 },
    openUnanswered: () => {
      handleOpenUnanswered({
        showMainWindow,
        unansweredIds: () => ['item-1'],
        window: () => getWindow(),
        focusItem: (target) => { target.show(); target.focus(); target.webContents.send('app:focus-item', 'item-1') },
        clearUnanswered: () => { cleared += 1 },
      })
    },
    taskbarTone: { readSync: () => 'dark', read: async () => 'dark', debounceMs: 300 },
  })
  row.create()
  row.setReminderDot(1)
  return { tray: row, emit: (ev: string) => h.trays[0]!.emit(ev), quit: () => quit, cleared: () => cleared }
}

test('E-r8-R7I2 showMainWindow 会话中只 refocus，读取阶段和结束后照常唤起', () => {
  selecting = true
  expect(showMainWindow()).toBe(false)
  expect(present).toBe(0)
  expect(refocus).toBe(1)
  expect(win.calls).not.toContain('show')
  expect(win.calls).not.toContain('focus')
  selecting = false
  resetCounts()
  expect(showMainWindow()).toBe(true)
  expect(present).toBe(1)
  expect(refocus).toBe(0)
  expect(win.calls).toContain('show')
  expect(win.calls).toContain('focus')
})

test('E-r8-R7I2 托盘单击：会话中不 show/hide/focus，结束后恢复开合', () => {
  const hidden = tray()
  selecting = true
  resetCounts()
  hidden.emit('click')
  expect(win.calls).not.toContain('show')
  expect(win.calls).not.toContain('focus')
  expect(win.calls).not.toContain('hide')
  expect(refocus).toBe(1)
  expect(present).toBe(0)
  selecting = false
  resetCounts()
  hidden.emit('click')
  expect(present).toBe(1)
  expect(win.calls).toContain('show')
  expect(win.calls).toContain('focus')
  expect(refocus).toBe(0)
  hidden.tray.destroy()

  win = makeWin(true)
  bind()
  const shown = tray()
  selecting = true
  resetCounts()
  shown.emit('click')
  expect(win.calls).not.toContain('hide')
  expect(win.calls).not.toContain('show')
  expect(refocus).toBe(1)
  selecting = false
  resetCounts()
  shown.emit('click')
  expect(win.calls).toContain('hide')
  expect(win.calls).not.toContain('show')
  expect(present).toBe(0)
  shown.tray.destroy()
})

test('E-r8-R7I2 托盘双击：会话中只 refocus，结束后不额外开合', () => {
  const row = tray()
  selecting = true
  resetCounts()
  row.emit('double-click')
  expect(refocus).toBe(1)
  expect(present).toBe(0)
  expect(win.calls).not.toContain('show')
  expect(win.calls).not.toContain('focus')
  selecting = false
  resetCounts()
  row.emit('double-click')
  expect(refocus).toBe(0)
  expect(present).toBe(0)
  expect(win.calls).not.toContain('show')
  expect(win.calls).not.toContain('hide')
  row.tray.destroy()
})

test('E-r8-R7I2 托盘「显示主窗口」会话中只 refocus，结束后唤起', () => {
  const row = tray()
  selecting = true
  resetCounts()
  item('显示主窗口')()
  expect(present).toBe(0)
  expect(refocus).toBe(1)
  expect(win.calls).not.toContain('show')
  expect(win.calls).not.toContain('focus')
  selecting = false
  resetCounts()
  item('显示主窗口')()
  expect(present).toBe(1)
  expect(win.calls).toContain('show')
  expect(win.calls).toContain('focus')
  expect(refocus).toBe(0)
  row.tray.destroy()
})

test('E-r8-R7I2 托盘「看没回应的提醒」会话中不打开主窗也不清标记，结束后恢复', () => {
  const row = tray()
  selecting = true
  resetCounts()
  item('看没回应的提醒')()
  expect(present).toBe(0)
  expect(refocus).toBe(1)
  expect(row.cleared()).toBe(0)
  expect(win.calls).not.toContain('show')
  expect(win.calls).not.toContain('focus')
  selecting = false
  resetCounts()
  item('看没回应的提醒')()
  expect(present).toBe(1)
  expect(row.cleared()).toBe(1)
  expect(win.calls).toContain('show')
  expect(win.calls).toContain('focus')
  expect(win.calls).toContain('send:app:focus-item')
  row.tray.destroy()
})

test('E-r8-R7I2 托盘「退出」在会话中照常执行', () => {
  const row = tray()
  selecting = true
  resetCounts()
  item('退出')()
  expect(row.quit()).toBe(1)
  expect(present).toBe(0)
  expect(refocus).toBe(0)
  expect(win.calls).not.toContain('show')
  row.tray.destroy()
})

test('E-r8-R7I2 second-instance 走 showMainWindow；绕过守卫时会唤起主窗', () => {
  const src = readFileSync(join(__dirname, '../src/main.ts'), 'utf8').replace(/\r\n/g, '\n')
  const body = src.match(/app\.on\('second-instance', \(\) => \{([\s\S]*?)\}\)/)?.[1]
  if (!body) throw Error('找不到 second-instance')
  const run = new Function('showMainWindow', 'presentUnprotected', body) as (show: () => boolean, present: () => void) => void
  selecting = true
  resetCounts()
  run(showMainWindow, presentUnprotected)
  expect(present).toBe(0)
  expect(refocus).toBe(1)
  expect(win.calls).not.toContain('show')
  expect(win.calls).not.toContain('focus')
  selecting = false
  resetCounts()
  run(showMainWindow, presentUnprotected)
  expect(present).toBe(1)
  expect(win.calls).toContain('show')
  expect(win.calls).toContain('focus')
  expect(refocus).toBe(0)
})

test('E-r8-R7I2 快速添加 Ctrl+Alt+N 会话中不发 quick-add，结束后唤起并发送', () => {
  const src = readFileSync(join(__dirname, '../src/main.ts'), 'utf8').replace(/\r\n/g, '\n')
  const registers = src.match(/globalShortcut\.register\(/g) ?? []
  expect(registers).toHaveLength(1)
  expect(src).toContain("globalShortcut.register('CommandOrControl+Alt+N'")
  const body = src.match(/globalShortcut\.register\('CommandOrControl\+Alt\+N', \(\) => \{([\s\S]*?)\n      \}\)/)?.[1]
  if (!body) throw Error('找不到快速添加回调')
  const send = vi.fn()
  const run = new Function('handleQuickAdd', 'mainWindow', body) as (
    add: (send: () => void) => void,
    window: () => { webContents: { send: (ch: string) => void } } | undefined,
  ) => void
  selecting = true
  resetCounts()
  run(handleQuickAdd, () => ({ webContents: { send } }))
  expect(present).toBe(0)
  expect(refocus).toBe(1)
  expect(send).not.toHaveBeenCalled()
  expect(win.calls).not.toContain('show')
  selecting = false
  resetCounts()
  run(handleQuickAdd, () => ({ webContents: { send } }))
  expect(present).toBe(1)
  expect(send).toHaveBeenCalledWith('app:quick-add')
  expect(win.calls).toContain('show')
  expect(win.calls).toContain('focus')
})

test('E-r8-R7I2 应用菜单：打包态无菜单；activate 会话中不建窗', () => {
  const src = readFileSync(join(__dirname, '../src/main.ts'), 'utf8')
  expect(src).toContain('Menu.setApplicationMenu(null)')
  expect(src).not.toContain('Menu.buildFromTemplate')
  expect(src).toContain('handleActivate(')
  const create = vi.fn()
  selecting = true
  resetCounts()
  handleActivate(false, create)
  expect(create).not.toHaveBeenCalled()
  expect(present).toBe(0)
  expect(refocus).toBe(1)
  selecting = false
  resetCounts()
  handleActivate(false, create)
  expect(create).toHaveBeenCalledTimes(1)
  expect(refocus).toBe(0)
  create.mockClear()
  handleActivate(true, create)
  expect(create).not.toHaveBeenCalled()
  expect(present).toBe(0)
})

test('E-r8-R7I2 提醒自动弹卡不主动 focus；层级名称不证明谁盖住谁', () => {
  const reminder = readFileSync(join(__dirname, '../src/reminder-service.ts'), 'utf8')
  const beforeBring = reminder.split('bringToFront')[0] ?? ''
  expect(beforeBring).toContain('showInactive()')
  expect(beforeBring).not.toContain('win.focus()')
  expect(reminder).toContain('win.focus()')
  const top = readFileSync(join(__dirname, '../src/capture-topmost.ts'), 'utf8')
  const layout = readFileSync(join(__dirname, '../src/capture-shot-layout.ts'), 'utf8')
  expect(top).toContain("setAlwaysOnTop(true, 'pop-up-menu')")
  expect(layout).toContain("setAlwaysOnTop(true,'screen-saver')")
  const main = readFileSync(join(__dirname, '../src/main.ts'), 'utf8')
  expect(main).toContain('showMainWindow: presentMainWindow')
})
