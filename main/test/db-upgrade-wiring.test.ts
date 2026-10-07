// @vitest-environment node
import { afterEach, expect, test, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { createUpgradeExitGuard, UPGRADE_FORCE_EXIT_MS } from '../src/db-upgrade-exit-guard.ts'
import { installUpgradeCloseGuard, openWithUpgradeBlock, wireDatabaseUpgrade } from '../src/db-upgrade-wiring.ts'
import type { DatabaseUpgradeResult } from '../../core/src/db-upgrade-result.ts'

const result: DatabaseUpgradeResult = { ok: true, schemaVersion: 3, completedVersion: 3, failedStep: null,
  message: '完成', backupPaths: [], reportPath: null }
afterEach(() => vi.useRealTimers())

test('N1/V9/V11 真实接线：升级同步占闸，窗口 close 不执行后续收尾，结束后可关闭', async () => {
  const guard = createUpgradeExitGuard(vi.fn()), window = new EventEmitter(), close = vi.fn()
  installUpgradeCloseGuard(window, guard, close)
  let finish!: (value: DatabaseUpgradeResult) => void
  const relaunch = vi.fn(), schedule = vi.fn()
  const run = wireDatabaseUpgrade(() => new Promise(resolve => { finish = resolve }), guard,
    { relaunch, quit: vi.fn(), schedule }, vi.fn())
  const pending = run(), event = { preventDefault: vi.fn() }
  window.emit('close', event)
  expect(event.preventDefault).toHaveBeenCalledTimes(1)
  expect(close).not.toHaveBeenCalled()
  finish(result)
  await pending
  window.emit('close', event)
  expect(close).toHaveBeenCalledTimes(1)
  expect(relaunch).toHaveBeenCalledTimes(1)
})

test('N1/V10 阻止态在开库之前抛错；正常态打开，失败结果不重启并传递会话阻止信息', async () => {
  const block = { message: '恢复后再试', schemaVersion: 2, backupPaths: [], reportPath: null }, open = vi.fn(() => '库')
  expect(() => openWithUpgradeBlock(block, open)).toThrow(block.message)
  expect(open).not.toHaveBeenCalled()
  expect(openWithUpgradeBlock(undefined, open)).toBe('库')
  const blocked = vi.fn(), relaunch = vi.fn(), guard = createUpgradeExitGuard(vi.fn())
  await wireDatabaseUpgrade(async () => ({ ...result, ok: false, blocked: block }), guard,
    { relaunch, quit: vi.fn(), schedule: vi.fn() }, blocked)()
  expect(blocked).toHaveBeenCalledWith(block)
  expect(relaunch).not.toHaveBeenCalled()
})

test('N1 main 调用三处已测接线，防止调用点被删除', () => {
  const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8')
  expect(main).toContain('wireDatabaseUpgrade(runUpgrade, upgradeExitGuard,')
  expect(main).toContain('installUpgradeCloseGuard(win, upgradeExitGuard,')
  expect(main).toContain('openWithUpgradeBlock(upgradeBlocked, () => openAppDb(dbPath))')
})

test('B2 假时钟：10 分钟内关窗/强退仍拦截，超过后只显式强退放行，重复退出无效', async () => {
  let elapsed = 0
  const guard = createUpgradeExitGuard(vi.fn(), () => elapsed), quit = vi.fn()
  let finish!: () => void
  const pending = guard.run(() => new Promise<void>(resolve => { finish = resolve }))
  const event = { preventDefault: vi.fn() }
  elapsed += UPGRADE_FORCE_EXIT_MS
  expect(guard.forceQuit(quit)).toBe(false)
  expect(guard.intercept(event)).toBe(true)
  elapsed++
  expect(guard.intercept(event)).toBe(true) // 超时本身不会放行普通关闭。
  expect(guard.forceQuit(() => {
    expect(guard.intercept(event)).toBe(false)
    quit()
  })).toBe(true)
  expect(guard.intercept(event)).toBe(false)
  expect(guard.forceQuit(quit)).toBe(false)
  expect(quit).toHaveBeenCalledTimes(1)
  finish(); await pending
})

test('B2 已结束和下一次运行不继承上次计时，不允许强退', async () => {
  let elapsed = 0
  const guard = createUpgradeExitGuard(vi.fn(), () => elapsed), quit = vi.fn()
  await guard.run(async () => result)
  elapsed += UPGRADE_FORCE_EXIT_MS + 1
  expect(guard.forceQuit(quit)).toBe(false)
  let finish!: () => void
  const pending = guard.run(() => new Promise<void>(resolve => { finish = resolve }))
  expect(guard.forceQuit(quit)).toBe(false)
  finish(); await pending
})
