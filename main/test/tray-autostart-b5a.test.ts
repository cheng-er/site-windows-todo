// @vitest-environment node
import { afterEach, expect, test, vi } from 'vitest'
import { AppTray } from '../src/tray.ts'
import type { AutostartView } from '@core/types.ts'
import { AutostartService } from '../src/autostart-service.ts'
import type { SyncStatus } from '../src/sync-scheduler.ts'

const h = vi.hoisted(() => {
  const listeners = new Map<string, () => void>()
  let menu: { label?: string; type?: string; enabled?: boolean; checked?: boolean; click?: () => Promise<void> }[] = []
  const pop = vi.fn()
  class Tray {
    on(name: string, fn: () => void) { listeners.set(name, fn) }
    setContextMenu(items: typeof menu) { menu = items }
    popUpContextMenu() { pop() }
    setImage() {}
    setToolTip() {}
    destroy() {}
  }
  return { Tray, listeners, pop, build: (items: typeof menu) => { menu = items; return items },
    labels: () => menu.map(i => i.label), item: () => menu.find(i => i.label === '开机自动启动')! }
})
vi.mock('electron', () => ({
  app: { isPackaged: false }, Tray: h.Tray,
  Menu: { buildFromTemplate: h.build }, nativeTheme: { on() {}, off() {} },
  nativeImage: { createEmpty: () => ({ addRepresentation() {}, isEmpty: () => false, getScaleFactors: () => [1, 2], setTemplateImage() {} }) },
}))
afterEach(() => { vi.clearAllMocks(); vi.useRealTimers() })
const makeTray = (service: Pick<AutostartService, 'get' | 'set' | 'getCached'>) => new AppTray({
  db: { get: () => ({ n: 0 }) } as never, getWindow: () => undefined,
  showWindow() {}, syncNow() {}, quit() {}, autostart: service,
  taskbarTone: { readSync: () => 'light', read: async () => 'light' },
})
const openMenu = async () => {
  h.listeners.get('right-click')!()
  // 正常读与 Promise.race 的 continuation，不推进 300 ms 超时。
  for (let i = 0; i < 6; i++) await Promise.resolve()
}

test('右键打开菜单现查，外部系统改动即时更新；点击只写入并回读重建', async () => {
  let state: AutostartView = { supported: true, on: false, state: 'off', portable: false }
  let cached = state
  const get = vi.fn(async () => { cached = state; return state })
  const set = vi.fn(async ({ on }: { on: boolean }) => { state = { ...state, on, state: on ? 'on' : 'off' }; cached = state; return state })
  const tray = makeTray({ get, set, getCached: () => cached })
  try {
    tray.create()
    expect(get).not.toHaveBeenCalled()
    expect(h.item()).toMatchObject({ type: 'checkbox', checked: false, enabled: true })
    state = { ...state, on: true, state: 'on' }
    const reads = get.mock.calls.length
    await openMenu()
    expect(get).toHaveBeenCalledTimes(reads + 1)
    expect(h.pop).toHaveBeenCalledTimes(1)
    expect(h.item().checked).toBe(true)
    state = { ...state, on: false, state: 'disabledBySystem' }
    await openMenu()
    const beforeClick = get.mock.calls.length
    await h.item().click!()
    expect(set).toHaveBeenCalledExactlyOnceWith({ on: true })
    expect(get).toHaveBeenCalledTimes(beforeClick)
    expect(h.item().checked).toBe(true)
    state = { ...state, supported: false, on: false, state: 'off' }
    await openMenu()
    expect(h.item()).toMatchObject({ checked: false, enabled: false })
    get.mockRejectedValueOnce(new Error('读取失败'))
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    await openMenu()
    expect(h.labels()).toContain('开机自启状态读取失败')
    expect(h.labels()).toContain('退出')
    expect(h.item().enabled).toBe(false)
    expect(error).toHaveBeenCalled()
    error.mockRestore()
  } finally { tray.destroy() }
})

test('连续 30 轮计数和同步刷新只用缓存，系统读取为 0；RPC get/set 更新后刷新共享缓存', async () => {
  vi.useFakeTimers()
  const readRegisteredPath = vi.fn(async () => null)
  const getLoginItemSettings = vi.fn(() => ({ openAtLogin: false, executableWillLaunchAtLogin: false, launchItems: [] }))
  const svc = new AutostartService({
    fileExists: () => true,
    app: { isPackaged: true, getLoginItemSettings, setLoginItemSettings: vi.fn() },
    platform: 'win32', execPath: 'C:\\test\\test.exe', env: {}, name: 'test', readRegisteredPath,
  })
  const tray = makeTray(svc)
  try {
    tray.create()
    expect(svc.getCached()).toBeNull()
    for (let i = 0; i < 30; i++) {
      tray.scheduleCountsRefresh()
      await vi.advanceTimersByTimeAsync(300)
      tray.updateSync({ running: false } as SyncStatus)
    }
    expect(readRegisteredPath).not.toHaveBeenCalled()
    expect(getLoginItemSettings).not.toHaveBeenCalled()
    await svc.get()
    tray.refresh()
    expect(h.item()).toMatchObject({ enabled: true, checked: false })
    getLoginItemSettings.mockReturnValue({ openAtLogin: true, executableWillLaunchAtLogin: true, launchItems: [] })
    await svc.set({ on: true })
    tray.refresh()
    expect(h.item().checked).toBe(true)
    expect(readRegisteredPath).toHaveBeenCalledTimes(1)
    expect(getLoginItemSettings).toHaveBeenCalledTimes(2)
  } finally { tray.destroy() }
})

test.each([true, false])('右键现查超过 300ms 用缓存，照常弹菜单；迟到结果更新缓存（已有缓存=%s）', async hasCache => {
  vi.useFakeTimers()
  let finish!: (value: AutostartView) => void
  let cached: AutostartView | null = hasCache ? { supported: true, on: true, state: 'on', portable: false } : null
  const get = vi.fn(() => new Promise<AutostartView>(resolve => { finish = resolve }).then(view => { cached = view; return view }))
  const tray = makeTray({ get, set: vi.fn(), getCached: () => cached })
  try {
    tray.create()
    h.listeners.get('right-click')!()
    expect(get).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(299)
    expect(h.pop).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(h.pop).toHaveBeenCalledTimes(1)
    expect(h.item().checked).toBe(hasCache)
    expect(h.labels()).toContain('退出')
    expect(h.labels()).not.toContain('开机自启状态读取失败')
    finish({ supported: true, on: false, state: 'off', portable: false })
    await vi.advanceTimersByTimeAsync(0)
    tray.refresh()
    expect(h.item()).toMatchObject({ checked: false, enabled: true })
    expect(get).toHaveBeenCalledTimes(1)
  } finally { tray.destroy() }
})

test('等待现查期间托盘销毁，完成后不得弹菜单', async () => {
  vi.useFakeTimers()
  const tray = makeTray({ get: () => new Promise(() => {}), set: vi.fn(), getCached: () => null })
  tray.create()
  h.listeners.get('right-click')!()
  tray.destroy()
  await vi.advanceTimersByTimeAsync(300)
  expect(h.pop).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
})
