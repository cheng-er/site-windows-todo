import { act, render, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { AppClient } from '@core/client.ts'
import type { SearchHit, SearchResult } from '@core/types.ts'
import type { Item } from '../src/types'
import { FindView } from '../src/components/FindView'

const mode = vi.hoisted(() => ({ remote: false }))
vi.mock('../src/lib/http-transport', async importOriginal => ({
  ...await importOriginal<object>(), isRemotePage: () => mode.remote,
}))
const clients: QueryClient[] = []
afterEach(() => { clients.forEach(q => q.clear()); clients.length = 0; mode.remote = false })
const qcNew = () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  clients.push(qc)
  return qc
}
const item = (v: number): Item => ({ id: 'same-id', text: `回弹 版本${v}`, note: `回弹 版本${v}`,
  type: 'WORK_TASK', status: 'OPEN', domain: 'work', businessDate: '2026-09-30',
  createdBy: 'pc', createdAtMs: 1, updatedAtMs: v, statusUpdatedAtMs: 1, photos: [], tags: [] })
const out = (v: number, q = '回弹'): SearchResult => ({ hits: [{ item: item(v), field: 'note',
  snippet: `${q} 版本${v}` } as SearchHit], otherCount: 0 })
const text = () => document.querySelector('.hit')?.textContent ?? ''
/* items 缺省给版本 1 的事项本身：修复 A 起，过期结果按 items 重取事项本体——
   空池等于「事项已删」，命中会丢；池里有它才是这些用例想演的「数据变了但事项还在」。 */
function ui(qc: QueryClient, client: AppClient, stamp: number, items: Item[] = [item(1)], q = '回弹') {
  return <QueryClientProvider client={qc}><FindView client={client} items={items} stamp={stamp}
    query={q} domain="work" onDomain={() => {}} selectedId={null} pendingIds={new Set()}
    onSelect={() => {}} onNavigate={() => {}} onToggle={() => {}} onMenu={() => {}} /></QueryClientProvider>
}

describe('独立终验 · FindView 生命周期', () => {
  test('本地：卸载期间数据更新，五分钟内重挂载必须查询最新数据', async () => {
    let version = 1
    const request = vi.fn(async () => out(version))
    const client = { request } as unknown as AppClient
    const qc = qcNew()
    const first = render(ui(qc, client, 1))
    await waitFor(() => expect(text()).toContain('版本1'))
    first.unmount()
    version = 2
    const cached = qc.getQueryCache().findAll({ queryKey: ['items.search'] })[0]!
    expect(cached.gcTime).toBe(300_000)
    expect(typeof cached.options.staleTime).toBe('function')
    expect(cached.state.isInvalidated).toBe(false)
    expect(cached.getObserversCount()).toBe(0)
    render(ui(qc, client, 2))
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)) })
    console.log('[卸载本地]', JSON.stringify({ calls: request.mock.calls.length, shown: text(),
      gcTime: cached.gcTime, staleTime: String(cached.options.staleTime), invalidated: cached.state.isInvalidated }))
    await waitFor(() => expect(text()).toContain('版本2'), { timeout: 300 })
  })

  test('远程：卸载期间 items 更新，重挂载必须使用新数组', async () => {
    mode.remote = true
    const request = vi.fn(() => { throw new Error('远程禁止 items.search RPC') })
    const client = { request } as unknown as AppClient
    const qc = qcNew()
    const first = render(ui(qc, client, 1, [item(1)]))
    await waitFor(() => expect(text()).toContain('版本1'))
    first.unmount()
    render(ui(qc, client, 2, [item(2)]))
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)) })
    console.log('[卸载远程]', JSON.stringify({ rpcCalls: request.mock.calls.length, shown: text() }))
    await waitFor(() => expect(text()).toContain('版本2'), { timeout: 300 })
  })

  test('远程：持续挂载五次更新用新 items 闭包，只有一份关键词缓存', async () => {
    mode.remote = true
    const request = vi.fn(() => { throw new Error('远程禁止 items.search RPC') })
    const client = { request } as unknown as AppClient
    const qc = qcNew()
    const { rerender } = render(ui(qc, client, 1, [item(1)]))
    await waitFor(() => expect(text()).toContain('版本1'))
    for (let k = 2; k <= 6; k++) {
      rerender(ui(qc, client, k, [item(k)]))
      await waitFor(() => expect(text()).toContain(`版本${k}`))
    }
    expect(request).not.toHaveBeenCalled()
    expect(qc.getQueryCache().findAll({ queryKey: ['items.search'] })).toHaveLength(1)
  })

  test('全范围作废：非活跃词只标旧，不发请求；活跃词更新时保留旧结果', async () => {
    let version = 1
    let delay = false
    let finish: (() => void) | undefined
    const request = vi.fn(async (_method: string, p: { q: string }) => {
      const result = out(version, p.q)
      if (delay) await new Promise<void>(resolve => { finish = resolve })
      return result
    })
    const client = { request } as unknown as AppClient
    const qc = qcNew()
    const { rerender } = render(ui(qc, client, 1))
    await waitFor(() => expect(text()).toContain('回弹 版本1'))
    rerender(ui(qc, client, 1, [item(1)], '钢筋'))
    await waitFor(() => expect(text()).toContain('钢筋 版本1'))
    version = 2; delay = true
    const before = request.mock.calls.length
    rerender(ui(qc, client, 2, [item(1)], '钢筋'))
    expect(text()).toContain('钢筋 版本1')
    expect(request.mock.calls.length - before).toBe(1)
    const inactive = qc.getQueryCache().findAll({ queryKey: ['items.search', '回弹'] })[0]!
    expect((inactive.state.data as { stamp: number }).stamp).toBe(1)
    expect(inactive.state.fetchStatus).toBe('idle')
    await act(async () => { finish!() })
    await waitFor(() => expect(text()).toContain('钢筋 版本2'))
    console.log('[作废范围]', JSON.stringify({ activeRequests: request.mock.calls.length - before,
      inactiveRequests: 0, retainedDuringRefetch: true }))
  })

  test('已作废的缓存关键词与 stamp 同时切换，只应发一次新版本 RPC', async () => {
    let version = 1
    let delay = false
    const finishes: (() => void)[] = []
    const history: { q: string; version: number }[] = []
    const request = vi.fn(async (_method: string, p: { q: string }) => {
      history.push({ q: p.q, version })
      const result = out(version, p.q)
      if (delay) await new Promise<void>(resolve => { finishes.push(resolve) })
      return result
    })
    const client = { request } as unknown as AppClient
    const qc = qcNew()
    const { rerender } = render(ui(qc, client, 1))
    await waitFor(() => expect(text()).toContain('回弹 版本1'))
    rerender(ui(qc, client, 1, [item(1)], '钢筋'))
    await waitFor(() => expect(text()).toContain('钢筋 版本1'))
    version = 2
    rerender(ui(qc, client, 2, [item(1)], '钢筋'))
    await waitFor(() => expect(text()).toContain('钢筋 版本2'))
    version = 3; delay = true
    const before = request.mock.calls.length
    rerender(ui(qc, client, 3))
    await act(async () => { await Promise.resolve() })
    const extra = request.mock.calls.length - before
    console.log('[同时切换请求]', JSON.stringify({ extra, history, shownDuringRefetch: text() }))
    await act(async () => { finishes.forEach(finish => finish()) })
    await waitFor(() => expect(text()).toContain('回弹 版本3'))
    expect(extra).toBe(1)
  })
})
