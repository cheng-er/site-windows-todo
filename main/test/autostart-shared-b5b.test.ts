// @vitest-environment node
/* 1.4.4 B5b：托盘「开机自动启动」勾选项和设置页（app.autostart.get/set）共用同一套状态。
 * 同一个 AutostartService 同时接托盘和 Rpc；系统登录项是有状态的替身——
 * 不写真实注册表，也不真的调用 setLoginItemSettings（替身 vi.fn 只改内存里的布尔）。 */
import { afterEach, expect, test, vi } from 'vitest'
import type { AutostartView } from '@core/types.ts'
import { Rpc } from '@core/rpc.ts'
import { makeHarness } from '../../core/test/helpers.ts'
import { AppTray } from '../src/tray.ts'
import { AutostartService, type LoginItem } from '../src/autostart-service.ts'

const h = vi.hoisted(() => {
  const listeners = new Map<string, () => void>()
  let menu: { label?: string; type?: string; enabled?: boolean; checked?: boolean; click?: () => Promise<void> }[] = []
  class Tray {
    on(name: string, fn: () => void) { listeners.set(name, fn) }
    setContextMenu(items: typeof menu) { menu = items }
    popUpContextMenu() {}
    setImage() {}
    setToolTip() {}
    destroy() {}
  }
  return { Tray, listeners, build: (items: typeof menu) => { menu = items; return items },
    item: () => menu.find(i => i.label === '开机自动启动')! }
})
vi.mock('electron', () => ({
  app: { isPackaged: false }, Tray: h.Tray,
  Menu: { buildFromTemplate: h.build }, nativeTheme: { on() {}, off() {} },
  nativeImage: { createEmpty: () => ({ addRepresentation() {}, isEmpty: () => false, getScaleFactors: () => [1, 2], setTemplateImage() {} }) },
}))
afterEach(() => { vi.clearAllMocks() })

const EXE = 'C:\\测试\\闪记.exe'
const NAME = '闪记测试'

/** 有状态的「系统登录项」替身：set 只改内存里的 registered。 */
function fakeSystem() {
  let registered = false
  const getLoginItemSettings = vi.fn(() => ({
    openAtLogin: registered, executableWillLaunchAtLogin: registered,
    launchItems: registered ? [{ name: NAME, path: EXE, args: ['--hidden'], scope: 'user', enabled: true } satisfies LoginItem] : [],
  }))
  const setLoginItemSettings = vi.fn((s: { openAtLogin: boolean }) => { registered = s.openAtLogin })
  const svc = new AutostartService({
    fileExists: () => true,
    app: { isPackaged: true, getLoginItemSettings, setLoginItemSettings },
    platform: 'win32', execPath: EXE, env: {}, name: NAME, readRegisteredPath: vi.fn(async () => null),
  })
  return { svc, setLoginItemSettings, isRegistered: () => registered }
}

const openMenu = async () => {
  h.listeners.get('right-click')!()
  for (let i = 0; i < 6; i++) await Promise.resolve()
}

test('托盘勾选 → 设置页打开时现查（app.autostart.get）就是新状态；设置页写入 → 托盘右键菜单显示新勾选', async () => {
  const harness = makeHarness()
  const sys = fakeSystem()
  const rpc = new Rpc({ items: harness.svc, filters: {} as never, templates: {} as never, sync: null, remote: null, saveFile: null,
    autostart: sys.svc })
  const tray = new AppTray({
    db: { get: () => ({ n: 0 }) } as never, getWindow: () => undefined,
    showWindow() {}, syncNow() {}, quit() {}, autostart: sys.svc,
    taskbarTone: { readSync: () => 'light', read: async () => 'light' },
  })
  try {
    tray.create()
    await openMenu()
    expect(h.item()).toMatchObject({ checked: false, enabled: true })

    /* 一、托盘里勾上 → 设置页（每次打开都调 app.autostart.get）读到 on */
    await h.item().click!()
    expect(sys.setLoginItemSettings).toHaveBeenCalledTimes(1)
    expect(sys.setLoginItemSettings.mock.calls[0]![0]).toMatchObject({ openAtLogin: true, enabled: true, args: ['--hidden'] })
    expect(h.item().checked).toBe(true)
    const afterTray = await rpc.dispatch('app.autostart.get', {}) as AutostartView
    expect(afterTray).toEqual({ supported: true, on: true, state: 'on', portable: false })

    /* 二、设置页关掉（app.autostart.set 回读）→ 托盘右键现查显示未勾 */
    const afterSettings = await rpc.dispatch('app.autostart.set', { on: false }) as AutostartView
    expect(afterSettings).toMatchObject({ on: false, state: 'off' })
    expect(sys.isRegistered()).toBe(false)
    /* 不右键也已同步到共享缓存（托盘的计数刷新只用缓存） */
    tray.refresh()
    expect(h.item().checked).toBe(false)
    await openMenu()
    expect(h.item().checked).toBe(false)

    /* 三、设置页再打开 → 托盘下一次点击按共享缓存取反，写成关 */
    await rpc.dispatch('app.autostart.set', { on: true })
    await openMenu()
    expect(h.item().checked).toBe(true)
    await h.item().click!()
    expect(sys.isRegistered()).toBe(false)
    expect(await rpc.dispatch('app.autostart.get', {})).toMatchObject({ on: false })
    expect(sys.setLoginItemSettings).toHaveBeenCalledTimes(4)
  } finally { tray.destroy(); harness.db.close() }
})
