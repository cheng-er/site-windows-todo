// @vitest-environment node
import { expect, test, vi } from 'vitest'
import { makeHarness } from '../../core/test/helpers.ts'
vi.mock('electron', () => ({ Notification: { isSupported: () => false } }))
vi.mock('../src/reminder-window.ts', () => ({ createReminderWindow: () => { throw new Error('禁止建窗') } }))
import { startReminders } from '../src/reminder-scheduler.ts'

test('stop 撤销装配层的小时账本清理和换日订阅，关库后不再访问句柄', async () => {
  vi.useFakeTimers()
  const h = makeHarness(), unsubscribe = vi.fn()
  let onDay!: () => void
  try {
    const svc = startReminders({ db: h.db, items: {} as never, devUrl: undefined, mainWindow: () => undefined,
      showMainWindow: vi.fn(), trayDot: vi.fn(), broadcast: vi.fn(),
      subscribeDay: callback => { onDay = callback; return unsubscribe } })
    svc.stop()
    h.db.close()
    expect(unsubscribe).toHaveBeenCalledOnce()
    expect(() => onDay()).not.toThrow()
    await vi.advanceTimersByTimeAsync(3600_001)
    expect(vi.getTimerCount()).toBe(0)
  } finally { vi.useRealTimers() }
})
