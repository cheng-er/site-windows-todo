// @vitest-environment node
import { EventEmitter } from 'node:events'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, test, vi } from 'vitest'
import { handleMainClose } from '../src/main-close.ts'
import { UiStateStore, defaultUiState, parsePrefsPatch, sanitizeState } from '../src/ui-state.ts'
import { testTempDir } from './temp-dir.ts'
import { createUpgradeExitGuard } from '../src/db-upgrade-exit-guard.ts'
import { installUpgradeCloseGuard } from '../src/db-upgrade-wiring.ts'

test.each(['tray', undefined] as const)('closeAction=%s 收进托盘，旧偏好兼容', closeAction => {
  const hide = vi.fn(), quit = vi.fn(), event = { preventDefault: vi.fn() }
  handleMainClose(event, { closeAction, quitting: false, canHideToTray: true, hide, quit })
  expect(hide).toHaveBeenCalledTimes(1)
  expect(quit).not.toHaveBeenCalled()
  expect(event.preventDefault).toHaveBeenCalledTimes(1)
  expect(defaultUiState().prefs.closeAction ?? 'tray').toBe('tray')
})
test('quit 请求正常退出，不隐藏；已退出或无托盘时不再阻止原生关闭', () => {
  const hide = vi.fn(), quit = vi.fn(), event = { preventDefault: vi.fn() }
  handleMainClose(event, { closeAction: 'quit', quitting: false, canHideToTray: true, hide, quit })
  expect(quit).toHaveBeenCalledTimes(1)
  expect(hide).not.toHaveBeenCalled()
  expect(event.preventDefault).toHaveBeenCalledTimes(1)
  event.preventDefault.mockClear()
  handleMainClose(event, { closeAction: 'quit', quitting: true, canHideToTray: true, hide, quit })
  handleMainClose(event, { closeAction: 'tray', quitting: false, canHideToTray: false, hide, quit })
  expect(event.preventDefault).not.toHaveBeenCalled()
})
test.each(['invalid', '', null, 1, true])('非法关闭值 %j 被拒，旧文件逐字段恢复不连坐', value => {
  expect(() => parsePrefsPatch({ closeAction: value })).toThrow(expect.objectContaining({ code: 'BAD_PARAMS' }))
  const state = sanitizeState({ version: 1, prefs: { closeAction: value, page: 'all' } })
  expect(state.prefs).toEqual({ page: 'all' })
  expect(state.prefs.closeAction ?? 'tray').toBe('tray')
})
test('合法关闭补丁和旧文件无字段时仍保留其他偏好', () => {
  expect(parsePrefsPatch({ closeAction: 'quit' })).toEqual({ closeAction: 'quit' })
  expect(sanitizeState({ version: 1, prefs: { closeAction: 'quit', page: 'all' } }).prefs).toEqual({ closeAction: 'quit', page: 'all' })
  expect(sanitizeState({ version: 1, prefs: { page: 'all' } }).prefs).toEqual({ page: 'all' })
})
test('关闭行为同步落盘，重建存储恢复；旧偏好保留 page 并使用 tray 默认', () => {
  const dir = testTempDir(join(tmpdir(), 'b5a-close-'))
  writeFileSync(join(dir, 'ui-state.json'), JSON.stringify({ version: 1, prefs: { page: 'all' } }))
  const store = new UiStateStore(dir)
  expect(store.view().prefs.closeAction ?? 'tray').toBe('tray')
  store.savePrefs({ closeAction: 'quit' })
  expect(new UiStateStore(dir).view().prefs).toEqual({ page: 'all', closeAction: 'quit' })
  expect(() => store.savePrefs({ closeAction: 'wrong' })).toThrow()
  expect(new UiStateStore(dir).view().prefs.closeAction).toBe('quit')
})
test('升级进行中 close 被原守卫截住；升级结束后 quit，before-quit 仍能再次拦截', async () => {
  const guard = createUpgradeExitGuard(vi.fn()), window = new EventEmitter()
  const event = { preventDefault: vi.fn() }, quit = vi.fn(), hide = vi.fn()
  installUpgradeCloseGuard(window, guard, e => handleMainClose(e, {
    closeAction: 'quit', quitting: false, canHideToTray: true, hide, quit,
  }))
  let finish!: () => void
  const pending = guard.run(() => new Promise<void>(resolve => { finish = resolve }))
  window.emit('close', event)
  expect(quit).not.toHaveBeenCalled()
  expect(event.preventDefault).toHaveBeenCalledTimes(1)
  finish(); await pending
  window.emit('close', event)
  expect(quit).toHaveBeenCalledTimes(1)
  expect(hide).not.toHaveBeenCalled()
  const beforeQuit = vi.fn(() => { if (!guard.intercept(event)) quit() })
  const next = guard.run(() => new Promise<void>(resolve => { finish = resolve }))
  beforeQuit()
  expect(quit).toHaveBeenCalledTimes(1)
  finish(); await next
})
test('main 关闭与托盘共用 requestQuit，before-quit 原守卫保留', () => {
  const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8')
  expect(main).toContain('quit: requestQuit,')
  expect(main).toContain('hide: () => win.hide(), quit: requestQuit,')
  expect(main).toContain('function requestQuit(): void { quitting = true; app.quit() }')
  expect(main).toContain('if (upgradeExitGuard.intercept(event)) { quitting = false; return }')
})
