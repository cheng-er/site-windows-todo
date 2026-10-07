// @vitest-environment node
import { expect, test, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { createUpgradeExitGuard } from '../src/db-upgrade-exit-guard.ts'
import { upgradeAndRelaunch } from '../src/db-upgrade.ts'
import type { DatabaseUpgradeResult } from '../../core/src/db-upgrade-result.ts'

test.each(['resolve', 'reject'])('S1 升级中拦 close 和 before-quit，提示稍候；%s 后放行', async ending => {
  const notify = vi.fn(), guard = createUpgradeExitGuard(notify)
  const window = new EventEmitter(), app = new EventEmitter()
  window.on('close', event => guard.intercept(event))
  app.on('before-quit', event => guard.intercept(event))
  const initial = { preventDefault: vi.fn() }
  window.emit('close', initial)
  app.emit('before-quit', initial)
  expect(initial.preventDefault).not.toHaveBeenCalled()
  let resolve!: () => void, reject!: (e: Error) => void
  const pending = guard.run(() => new Promise<void>((yes, no) => { resolve = yes; reject = no }))
  const during = { preventDefault: vi.fn() }
  window.emit('close', during)
  app.emit('before-quit', during)
  expect(during.preventDefault).toHaveBeenCalledTimes(2)
  expect(notify.mock.calls).toEqual([['正在升级，请稍候'], ['正在升级，请稍候']])
  if (ending === 'reject') {
    reject(new Error('升级失败'))
    await expect(pending).rejects.toThrow('升级失败')
  } else { resolve(); await pending }
  const after = { preventDefault: vi.fn() }
  window.emit('close', after)
  app.emit('before-quit', after)
  expect(after.preventDefault).not.toHaveBeenCalled()
})

test('S1 升级自己安排的 relaunch→quit 在完成后放行', async () => {
  const guard = createUpgradeExitGuard(vi.fn()), callbacks: (() => void)[] = [], order: string[] = []
  const value: DatabaseUpgradeResult = { ok: true, schemaVersion: 3, completedVersion: 3, failedStep: null,
    message: '升级完成，正在重新打开…', backupPaths: [], reportPath: null }
  const quitEvent = { preventDefault: vi.fn() }
  const run = upgradeAndRelaunch(() => guard.run(async () => value), {
    relaunch: () => { order.push('relaunch') },
    quit: () => { guard.intercept(quitEvent); order.push('quit') },
    schedule: cb => { callbacks.push(cb) },
  })
  expect(await run()).toBe(value)
  expect(order).toEqual(['relaunch'])
  callbacks[0]!()
  expect(order).toEqual(['relaunch', 'quit'])
  expect(quitEvent.preventDefault).not.toHaveBeenCalled()
})
