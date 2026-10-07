// @vitest-environment node
import { afterEach, expect, test, vi } from 'vitest'
import { makeHarness } from '../../core/test/helpers.ts'
import { adoptMydayOrder, resetAssistMemory, restoreAssistPrefs } from '../src/lib/assist'
import { today } from '../src/lib/date'

afterEach(() => { vi.unstubAllGlobals(); resetAssistMemory(); vi.useRealTimers() })

test('E2 采纳/取消顺序真正执行：只写 ui-prefs.myday 槽，事项 RPC 为零，事项和出箱不变', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-06T10:00:00+08:00'))
  const h = makeHarness(), day = today(), key = `${day}|work`
  const id = h.seed({ myDayDate: day })
  const before = h.db.all('SELECT * FROM items')
  const cache = { day, domain: 'work' as const, dismissed: false, sig: { n: 1, h: 'test' }, provider: '测试', model: '测试',
    first: [{ id, reason: '先做' }], addToday: [], order: [] }
  const quad = { day, domain: 'work' as const, sig: { n: 1, h: 'test' }, provider: '测试', model: '测试',
    suggestions: [] }
  const requests = vi.fn(async (method: string, params: unknown) => {
    if (method === 'app.setUiState') return { ok: true as const, value: null }
    return { ok: true as const, value: h.rpc.dispatch(method, params) }
  })
  vi.stubGlobal('window', {})
  window.api = { request: requests, subscribe: () => () => {}, onFocusItem: () => () => {}, onQuickAdd: () => () => {} }
  restoreAssistPrefs({ myday: { [key]: cache }, quad: { [key]: quad } })
  try {
    adoptMydayOrder(day, 'work', [id])
    await Promise.resolve()
    expect(requests).toHaveBeenCalledTimes(1)
    expect(requests.mock.calls[0]).toEqual(['app.setUiState', {
      assist: { myday: { [key]: { ...cache, order: [id] } }, quad: { [key]: quad } },
    }])
    expect(h.db.all('SELECT * FROM items')).toEqual(before)
    expect(h.db.all('SELECT * FROM sync_outbox')).toEqual([])
    adoptMydayOrder(day, 'work', null)
    await Promise.resolve()
    expect(requests).toHaveBeenCalledTimes(2)
    expect(requests.mock.calls.every(([method]) => method === 'app.setUiState')).toBe(true)
    expect(requests.mock.calls[1]?.[0]).toBe('app.setUiState')
    expect(requests.mock.calls[1]?.[1]).toEqual({ assist: { myday: { [key]: cache }, quad: { [key]: quad } } })
    expect(h.db.all('SELECT * FROM sync_outbox')).toEqual([])
    expect(h.db.all('SELECT * FROM items')).toEqual(before)
  } finally { h.db.close() }
})
