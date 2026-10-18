import { afterEach, expect, test, vi } from 'vitest'
import { todayKey, businessDateTimeParts, businessReminderInstant, msToNextDay } from '../src/lib/business-date'
import { today, setToday } from '../src/lib/date'
afterEach(() => { delete window.api; delete window.widget; vi.useRealTimers(); setToday(null) })
test('浏览器在洛杉矶时仍显式按北京计算，主进程时区一改立即跟随', () => {
  vi.useFakeTimers()
  vi.setSystemTime('2026-10-17T16:00:00Z')
  let zone = 'Asia/Shanghai'
  window.api = { businessZone: () => zone, request: vi.fn(), subscribe: () => () => {} }
  expect(today()).toBe('2026-10-18')
  expect(businessReminderInstant('2026-10-18', 9, 0)).toBe('2026-10-18T01:00:00.000Z')
  expect(msToNextDay(Date.now())).toBe(86400000)
  zone = 'America/Los_Angeles'
  expect(todayKey(Date.now())).toBe('2026-10-17')
  expect(businessDateTimeParts(Date.now())).toEqual({ date: '2026-10-17', hour: 9, minute: 0 })
  expect(today()).toBe('2026-10-17')
})
test('组件独立窄桥与主窗使用相同业务时区', () => {
  window.widget = { businessZone: () => 'Asia/Shanghai', call: vi.fn(), openItem: vi.fn(), openMain: vi.fn(), onChanged: () => () => {} }
  expect(todayKey(Date.parse('2026-10-17T16:00:00Z'))).toBe('2026-10-18')
})
