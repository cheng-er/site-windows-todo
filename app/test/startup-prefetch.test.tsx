import { afterEach, expect, test, vi } from 'vitest'
import { QueryClient } from '@tanstack/react-query'

afterEach(() => { delete window.api; vi.restoreAllMocks(); vi.resetModules() })

test.each([true, false])('脚本启动并行预取；数据库就绪=%s 时缓存接受/丢弃', async ok => {
  let resolveStatus!: (value: unknown) => void
  const status = new Promise(resolve => { resolveStatus = resolve })
  const request = vi.fn(async (method: string) => {
    if (method === 'app.startupStatus') return status
    if (method === 'app.getUiState') return { ok: true, value: { prefs: {}, warning: null } }
    return { ok: true, value: [{ id: method }] }
  })
  window.api = { request, subscribe: vi.fn(() => () => {}) } as never
  const fetches = vi.spyOn(QueryClient.prototype, 'fetchQuery')
  await import('../src/App')
  await import('../src/App')
  expect(request.mock.calls.map(c => c[0])).toEqual([
    'app.startupStatus', 'app.getUiState', 'items.list', 'items.delays', 'filters.list', 'templates.list', 'reminders.unanswered',
  ])
  const cache = fetches.mock.instances[0]!
  expect(cache.getQueryData(['items'])).toBeUndefined()
  resolveStatus({ ok: true, value: { ok, code: ok ? 'READY' : 'DB_OPEN_FAILED' } })
  await Promise.allSettled(fetches.mock.results.map(r => r.value))
  await Promise.resolve()
  expect(cache.getQueryData(['items'])).toEqual(ok ? [{ id: 'items.list' }] : undefined)
  expect(cache.getQueryState(['items'])?.status).toBe(ok ? 'success' : undefined)
})
