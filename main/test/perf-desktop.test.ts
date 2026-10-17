// @vitest-environment node
import { expect, test, vi } from 'vitest'
import { createRequire } from 'node:module'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const require = createRequire(import.meta.url)

test('desktop stubs require a marked isolated benchmark and never reach native APIs', () => {
  const { guardDesktop } = require('../../build/perf-desktop.cjs')
  const native = vi.fn(() => { throw new Error('Native desktop reached') })
  const electron = { Notification: native, Tray: native, globalShortcut: { register: native } }
  const root = mkdtempSync(join(tmpdir(), 'perf-desktop-test-'))
  const userData = join(root, 'appData', '工程记录-dev')
  try {
    expect(() => guardDesktop(electron, userData, {})).toThrow(/isolated/)
    expect(() => guardDesktop(electron, userData, { PERF_BENCH_ROOT: root })).toThrow(/isolated/)
    mkdirSync(userData, { recursive: true })
    writeFileSync(join(root, '.perf-isolated'), 'invalid marker')
    expect(() => guardDesktop(electron, userData, { PERF_BENCH_ROOT: root })).toThrow(/isolated/)
    writeFileSync(join(root, '.perf-isolated'), 'perf benchmark only')
    expect(() => guardDesktop(electron, join(root, 'wrong'), { PERF_BENCH_ROOT: root })).toThrow(/isolated/)
    const { api, stats, assertQuiet } = guardDesktop(electron, userData, { PERF_BENCH_ROOT: root })
    expect(api.Notification.isSupported()).toBe(true)
    const notification = new api.Notification({ title: '早上汇总' })
    notification.on('click', native); notification.show(); notification.close()
    const tray = new api.Tray({})
    tray.setToolTip('test'); tray.setImage({}); tray.on('click', native); tray.destroy()
    expect(api.globalShortcut.register('Control+Alt+N', native)).toBe(true)
    expect(api.globalShortcut.isRegistered('Control+Alt+N')).toBe(true)
    api.globalShortcut.unregister('Control+Alt+N')
    expect(api.globalShortcut.isRegistered('Control+Alt+N')).toBe(false)
    api.globalShortcut.register('Control+Alt+X', native); api.globalShortcut.unregisterAll()
    expect(native).not.toHaveBeenCalled()
    expect(stats.real).toEqual({ notification: 0, tray: 0, shortcut: 0 })
    expect(stats.stub['notification.show']).toBe(1)
    expect(stats.stub['tray.create']).toBe(1)
    expect(stats.stub['shortcut.register']).toBe(2)
    // Product startup keeps its native namespace; only the benchmark sees the substituted API.
    expect(electron.Notification).toBe(native)
    expect(electron.Tray).toBe(native)
    expect(electron.globalShortcut.register).toBe(native)
    expect(assertQuiet).not.toThrow()
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test.each(['notification', 'tray', 'shortcut'])('bypassing a stub counts and blocks the native %s route', kind => {
  const { guardDesktop } = require('../../build/perf-desktop.cjs')
  const native = vi.fn(function () {})
  const electron = { Notification: native, Tray: native, globalShortcut: { register: native } }
  const root = mkdtempSync(join(tmpdir(), 'perf-desktop-bypass-'))
  try {
    writeFileSync(join(root, '.perf-isolated'), 'perf benchmark only')
    const { api, stats, assertQuiet } = guardDesktop(electron, join(root, 'appData', '工程记录-dev'), { PERF_BENCH_ROOT: root })
    // This was the raw Electron namespace before the guard: deliberately skip the stubs.
    const nativeRoute = Object.getPrototypeOf(api)
    expect(() => {
      if (kind === 'notification') return new nativeRoute.Notification({ title: 'must not show' })
      if (kind === 'tray') return new nativeRoute.Tray({})
      return nativeRoute.globalShortcut.register('Control+Alt+N', () => {})
    }).toThrow(/Native desktop/)
    expect(stats.real[kind]).toBe(1)
    expect(Object.values(stats.real).reduce((sum: number, n) => sum + Number(n), 0)).toBe(1)
    expect(native).not.toHaveBeenCalled()
    expect(assertQuiet).toThrow(/desktop/)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
