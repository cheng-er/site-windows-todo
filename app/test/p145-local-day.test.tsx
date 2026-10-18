import { act, cleanup, render, screen } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import App from '../src/App'
import WidgetApp from '../src/widget/WidgetApp'
import { installFakeBridge } from '../src/widget/bridge'
import { msToNextBusinessDay } from '../src/widget/logic'
import { DatePanel } from '../src/components/DatePanel'
import { businessReminderInstant } from '@core/domain/date.ts'
import { setToday, today } from '../src/lib/date'
import { createMockTransport } from '../src/lib/mock-transport'
import type { Item } from '../src/types'

const priorTZ = process.env.TZ ?? 'Asia/Shanghai'
beforeAll(() => { process.env.TZ = 'America/Los_Angeles' })
afterAll(() => { process.env.TZ = priorTZ })
beforeEach(() => {
  vi.useFakeTimers()
  setToday(null)
  window.widget = { businessZone: () => process.env.TZ!, call: vi.fn(), openItem: vi.fn(), openMain: vi.fn(), onChanged: () => () => {} }
  Element.prototype.scrollIntoView = function () {}
})
afterEach(() => {
  cleanup()
  delete window.api
  delete window.widget
  setToday(null)
  vi.useRealTimers()
  vi.restoreAllMocks()
  process.env.TZ = 'America/Los_Angeles'
})

const flush = async (ms = 1): Promise<void> => {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms) })
}

async function mountApp(items: Item[] = [], changes?: Set<(revision: number) => void>): Promise<void> {
  const transport = createMockTransport({ scenario: 'empty', net: 'instant', today })
  window.api = {
    businessZone: () => process.env.TZ!,
    request: async (method, params) => {
      switch (method) {
        case 'items.list': return { ok: true, value: items }
        case 'app.startupStatus': return { ok: true, value: { ok: true, code: 'READY', summary: '', dbPath: '', reportPath: '' } }
        case 'app.getUiState': return { ok: true, value: { prefs: { page: 'all', view: 'all' }, warning: null } }
        case 'app.setUiState': return { ok: true, value: {} }
        case 'sync.settings': return { ok: true, value: { enabled: false } }
        case 'sync.status':
        case 'remote.status': return { ok: true, value: { running: false } }
        case 'assist.available': return { ok: true, value: { fast: false, deep: false } }
        case 'reminders.unanswered': return { ok: true, value: [] }

        case 'widget.settings': return { ok: true, value: { accelerator: 'Ctrl+Alt+D', status: 'ok' } }
        default: return { ok: true, value: await transport.send(method, params) }
      }
    },
    subscribe: cb => {
      if (!changes) return transport.onChange(cb)
      changes.add(cb)
      return () => { changes.delete(cb) }
    },
    onFocusItem: () => () => {}, onQuickAdd: () => () => {},
    onUiWarning: () => () => {}, onOpenAll: () => () => {},
  }
  render(<App />)
  for (let i = 0; i < 40 && !document.querySelector('.listpane-rows'); i++) await flush()
  expect(document.querySelector('.listpane-rows')).not.toBeNull()
}

async function mountWidget(changes?: Set<(revision: number) => void>): Promise<void> {
  installFakeBridge({
    businessZone: () => process.env.TZ!,
    call: async method => {
      switch (method) {
        case 'items.list': return { ok: true, value: [] }
        case 'widget.settings': return { ok: true, value: {
          accelerator: 'Ctrl+Alt+D', status: 'ok', view: 'month', domain: 'work', pinned: false, open: true,
        } }
        default: return { ok: true, value: {} }
      }
    },
    openItem: () => {}, openMain: () => {}, onChanged: cb => {
      changes?.add(cb)
      return () => { changes?.delete(cb) }
    },
  })
  render(<WidgetApp />)
  await flush()
}
const widgetToday = (): string | null => document.querySelector('[aria-label*=" 今天"]')?.getAttribute('aria-label') ?? null

test('隐藏的主窗口和组件收到换日广播立即校准，正反向切时区均不推进定时器', async () => {
  vi.setSystemTime('2026-10-12T11:00:00Z')
  const changes = new Set<(revision: number) => void>()
  await mountApp([], changes)
  await mountWidget(changes)
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  for (const [revision, zone, day, _greeting] of [
    [1, 'Pacific/Kiritimati', '2026-10-13', '10月13日'],
    [2, 'America/Los_Angeles', '2026-10-12', '10月12日'],
  ] as const) {
    process.env.TZ = zone
    await act(async () => { for (const cb of changes) cb(revision) })
    expect(today()).toBe(day)
    expect(widgetToday()).toContain(day)
  }
  cleanup()
  expect(changes.size).toBe(0)
})

test('换日广播仍尊重主窗口手动钉住的今天', async () => {
  vi.setSystemTime('2026-10-12T11:00:00Z')
  setToday('2026-10-11')
  const changes = new Set<(revision: number) => void>()
  await mountApp([], changes)
  vi.setSystemTime('2026-10-13T11:00:00Z')
  await act(async () => { for (const cb of changes) cb(1) })
  expect(today()).toBe('2026-10-11')
})

test.each(['2026-10-11T23:59:59-07:00', '2026-11-01T23:59:59-08:00'])('主窗口和桌面组件在本机零点换日：%s', async start => {
  vi.setSystemTime(start)
  await mountApp()
  await mountWidget()
  const before = start.slice(0, 10)
  expect(today()).toBe(before)
  expect(widgetToday()).toContain(before)
  await flush(1100) // 在 30 秒兜底轮询之前，必须由本机午夜定时器换日。
  const next = before === '2026-10-11' ? '2026-10-12' : '2026-11-02'
  expect(today()).toBe(next)
  expect(widgetToday()).toContain(next)
})

test('太平洋 09:00（北京零点）主窗口和组件均不换日', async () => {
  vi.setSystemTime('2026-10-11T08:59:30-07:00')
  await mountApp()
  await mountWidget()
  await flush(31_000)
  expect(today()).toBe('2026-10-11')
  expect(widgetToday()).toContain('2026-10-11')
})

test.each([
  ['2026-03-08T00:00:00-08:00', 23], ['2026-11-01T00:00:00-07:00', 25],
])('组件定时器按夏令时日的本机午夜计算：%s', (start, hours) => {
  expect(msToNextBusinessDay(Date.parse(start))).toBe(hours * 3600_000)
})

test('组件午夜回调早到、日期未变时仍重新挂定时器', async () => {
  vi.setSystemTime('2026-11-01T23:59:30-08:00')
  await mountWidget()
  // 墙钟向后校准两分钟，但已排定的定时器仍在 30 秒后触发。
  vi.setSystemTime('2026-11-01T23:57:30-08:00')
  await flush(31_000)
  expect(widgetToday()).toContain('2026-11-01')
  await flush(120_000)
  expect(widgetToday()).toContain('2026-11-02')
})

test('DatePanel 已过钟点按本机判断，边界到点置灰，键盘停点同步', async () => {
  vi.setSystemTime('2026-10-11T08:59:59-07:00')
  render(<DatePanel item={{ myDayDate: '2026-10-11', remindAt: businessReminderInstant('2026-10-11', 9, 0) }} onCommit={() => {}} onCancel={() => {}} />)
  const nine = screen.getByRole('radio', { name: '9:00' })
  expect(nine).toBeEnabled()
  expect(nine.tabIndex).toBe(0)
  expect(screen.getByRole('radio', { name: /14:00/ })).toBeEnabled()
  await flush(1000)
  expect(nine).toBeDisabled()
  expect(nine).toHaveAttribute('title', '已经过了')
  expect(screen.getByRole('radio', { name: '不提醒' }).tabIndex).toBe(0)
  expect(screen.getByRole('radio', { name: /14:00/ })).toBeEnabled()
})
