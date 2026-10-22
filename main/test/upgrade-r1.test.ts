// @vitest-environment node
import { afterEach, expect, test, vi } from 'vitest'
import { createUpgradeExitGuard, UPGRADE_FORCE_EXIT_MS } from '../src/db-upgrade-exit-guard.ts'
import { createDatabaseUpgrade, upgradeAndRelaunch } from '../src/db-upgrade.ts'
import { finalReportFixture, inspectFinalReportDb, withFinalReportFailure } from './final-report-fixture.ts'

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })

test.each([3600000, -3600000])('r1-I1 默认单调时钟：墙钟跳变 %s 不改变强退门槛', async jump => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-07T12:00:00Z'))
  let elapsed = 0
  vi.spyOn(performance, 'now').mockImplementation(() => elapsed)
  const guard = createUpgradeExitGuard(vi.fn()), quit = vi.fn()
  let finish!: () => void
  const pending = guard.run(() => new Promise<void>(resolve => { finish = resolve }))
  try {
    elapsed = 1
    vi.setSystemTime(Date.now() + jump)
    expect(guard.forceQuit(quit)).toBe(false)
    elapsed = UPGRADE_FORCE_EXIT_MS
    expect(guard.forceQuit(quit)).toBe(false)
    elapsed++
    expect(guard.forceQuit(quit)).toBe(true)
    expect(guard.forceQuit(quit)).toBe(false)
    expect(quit).toHaveBeenCalledTimes(1)
  } finally { finish(); await pending }
})

test('r1-I2 真实 v2→v6 提交后最终报告 ENOSPC：保留 v6 和业务行，不登记重启', async () => {
  const path = finalReportFixture(), relaunch = vi.fn(), quit = vi.fn(), schedule = vi.fn()
  const result = await withFinalReportFailure(() => upgradeAndRelaunch(
    createDatabaseUpgrade(path, { canUpgrade: () => true }), { relaunch, quit, schedule })())
  expect(result).toMatchObject({ ok: false, schemaVersion: 6, completedVersion: 6, failedStep: '检查' })
  expect(inspectFinalReportDb(path)).toEqual({ version: 6, text: '保留事项' })
  expect(result.message.split('\n')[0]).toBe('数据库已升级到第 6 版，但升级报告没能写完；没有自动重启，请退出后重新打开闪记。')
  expect(result.message).not.toContain('正在重新打开')
  expect(result.message).toContain('ENOSPC')
  expect(result.blocked).toBeUndefined()
  expect(relaunch).not.toHaveBeenCalled()
  expect(quit).not.toHaveBeenCalled()
  expect(schedule).not.toHaveBeenCalled()
})

test('r1-I2 已是 v6 时最终报告 ENOSPC：说明已是本版，无自动重启承诺', async () => {
  const path = finalReportFixture()
  await createDatabaseUpgrade(path, { canUpgrade: () => true })()
  const result = await withFinalReportFailure(() => createDatabaseUpgrade(path, { canUpgrade: () => true })())
  expect(result.ok).toBe(false)
  expect(result.message.split('\n')[0]).toBe('数据库已是第 6 版，但升级报告没能写完；没有自动重启，请退出后重新打开闪记。')
  expect(result.message).not.toContain('正在重新打开')
})
