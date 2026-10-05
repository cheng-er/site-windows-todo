/* r3 F2：真实装配 + Electron/Win32 边界模型。
 * Electron 43 的 floating 会 SetWindowPos(hwnd, taskbar)：非置顶任务栏会撤掉置顶位。
 * 该边界来自 agent-tmp 的独立 Win32 实验；实机证据另采，不用此桩代替实机结论。 */
import { afterEach, describe, expect, test, vi } from 'vitest'
import { openDb, type Db } from '@core/db.ts'
import { startCapture } from '../src/capture-window.ts'
import { createReminderWindow } from '../src/reminder-window.ts'

const native = vi.hoisted(() => {
  class Window {
    topmost = false
    visible = false
    focused = false
    webContents = {
      id: 1, mainFrame: { url: '' },
      send: vi.fn(), isLoading: () => false,
      setWindowOpenHandler: vi.fn(), on: vi.fn(),
    }
    constructor(_options: unknown) { windows.push(this) }
    isDestroyed(): boolean { return false }
    isVisible(): boolean { return this.visible }
    isFocused(): boolean { return this.focused }
    show(): void { this.visible = true }
    showInactive(): void { this.visible = true }
    hide(): void { this.visible = false }
    focus(): void { this.focused = true }
    blur(): void { this.focused = false }
    setAlwaysOnTop(flag: boolean, level?: string): void {
      this.topmost = flag && (level === 'pop-up-menu' || shell.topmost)
    }
    setBounds = vi.fn()
    on = vi.fn()
    loadFile = vi.fn(async () => {})
    loadURL = vi.fn(async () => {})
  }
  const windows: Window[] = []
  const shell = { topmost: false }
  return { Window, windows, shell }
})

vi.mock('electron', () => ({
  BrowserWindow: native.Window,
  globalShortcut: { register: () => true, unregister: vi.fn() },
  ipcMain: { on: vi.fn(), off: vi.fn(), handle: vi.fn() },
  app: { once: vi.fn() },
  screen: {
    getCursorScreenPoint: () => ({ x: 0, y: 0 }),
    getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1440, height: 900 } }),
  },
  shell: { openExternal: vi.fn() },
}))
vi.mock('../src/ipc.ts', () => ({ trustWindow: vi.fn() }))

let db: Db | null = null
afterEach(() => {
  db?.close()
  db = null
  native.windows.length = 0
  native.shell.topmost = false
})

describe('r3 F2：窗口置顶不依赖任务栏置顶位', () => {
  test('小窗初次、快捷键切换及失焦再唤起，都保持原生置顶', () => {
    db = openDb(':memory:')
    db.exec('CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT)')
    const svc = startCapture({ db, devUrl: undefined, ownedElsewhere: () => false })
    svc.toggle()
    const win = native.windows[0]!
    expect(win.topmost).toBe(true)
    expect(win.focused).toBe(true)
    svc.toggle()
    expect(win.visible).toBe(false)
    expect(win.topmost).toBe(false)
    svc.toggle()
    expect(win.topmost).toBe(true)
    win.focused = false
    svc.hide()
    svc.toggle()
    expect(win.topmost).toBe(true)
    expect(win.focused).toBe(true)
    expect(native.windows).toHaveLength(1)
  })

  test('提醒卡片到点显示及再次置顶，保留原生置顶且不抢焦点', () => {
    const win = createReminderWindow({ devUrl: undefined, backgroundColor: '#00000000' }, {
      onLoad: vi.fn(), onHeight: vi.fn(), onClosed: vi.fn(),
    })
    win.showInactive()
    win.setAlwaysOnTop(true)
    expect(native.windows[0]!.topmost).toBe(true)
    expect(native.windows[0]!.visible).toBe(true)
    expect(native.windows[0]!.focused).toBe(false)
    win.setAlwaysOnTop(true)
    expect(native.windows[0]!.topmost).toBe(true)
  })
})
