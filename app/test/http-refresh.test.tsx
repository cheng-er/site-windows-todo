import { act, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { createClient } from '@core/client.ts'
import type { Item } from '../src/types'
import { createHttpTransport } from '../src/lib/http-transport'
import { DELAYS_KEY, ITEMS_KEY, useChangeSubscription, useItems } from '../src/lib/queries'

class EventSourceStub {
  static instances: EventSourceStub[] = []
  onmessage: ((event: MessageEvent) => void) | null = null
  onerror: (() => void) | null = null
  onopen: (() => void) | null = null
  close = vi.fn()
  constructor(readonly url: string, readonly options: EventSourceInit) {
    EventSourceStub.instances.push(this)
  }
  message(revision: number): void {
    this.onmessage?.(new MessageEvent('message', { data: JSON.stringify({ revision }) }))
  }
}

afterEach(() => { vi.unstubAllGlobals(); EventSourceStub.instances = [] })

describe('远程 SSE 恢复对账', () => {
  test('首次 open 确认订阅；每轮错误后的 open 只通知一次，沿用同一连接', () => {
    vi.stubGlobal('EventSource', EventSourceStub)
    const client = createClient(createHttpTransport()), seen = vi.fn()
    const stop = client.subscribe(seen)
    const source = EventSourceStub.instances[0]!
    expect(source.url).toBe('/api/events')
    expect(source.options).toEqual({ withCredentials: true })
    source.onopen?.()
    source.message(100)
    expect(seen.mock.calls).toEqual([['resubscribe', undefined], ['resubscribe', undefined], ['change', 100]])
    seen.mockClear()

    source.onerror?.()
    source.onerror?.()
    expect(seen).not.toHaveBeenCalled()
    source.onopen?.()
    source.onopen?.()
    expect(seen.mock.calls).toEqual([['resubscribe', undefined]])
    source.message(1)
    expect(seen).toHaveBeenLastCalledWith('change', 1)
    source.onerror?.()
    source.onopen?.()
    expect(seen.mock.calls.filter(([reason]) => reason === 'resubscribe')).toHaveLength(2)
    expect(EventSourceStub.instances).toHaveLength(1)
    expect(source.close).not.toHaveBeenCalled()
    stop()
    expect(source.close).toHaveBeenCalledTimes(1)
  })

  test('首次连接先失败再打开也会补账；退订后重新订阅建立新连接', () => {
    vi.stubGlobal('EventSource', EventSourceStub)
    const client = createClient(createHttpTransport()), seen = vi.fn()
    const stop = client.subscribe(seen)
    const first = EventSourceStub.instances[0]!
    seen.mockClear()
    first.onerror?.()
    first.onopen?.()
    expect(seen.mock.calls).toEqual([['resubscribe', undefined]])
    stop()
    const stopAgain = client.subscribe(seen)
    expect(EventSourceStub.instances).toHaveLength(2)
    expect(first.close).toHaveBeenCalledTimes(1)
    expect(seen.mock.calls).toHaveLength(2)
    stopAgain()
  })

  test.each(['首次连接', '断线重连'])('没有 offline、focus 或新广播，SSE %s 仍全量读取漏掉的数据', async phase => {
    vi.stubGlobal('EventSource', EventSourceStub)
    let rows: Item[] = []
    const fetchMock = vi.fn<typeof fetch>(async () => Response.json({ ok: true, value: rows }))
    vi.stubGlobal('fetch', fetchMock)
    const client = createClient(createHttpTransport())
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const hook = renderHook(() => {
      useChangeSubscription(client, qc)
      return useItems(client)
    }, { wrapper: ({ children }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider> })
    await waitFor(() => expect(hook.result.current.isSuccess).toBe(true))
    const source = EventSourceStub.instances[0]!
    if (phase === '断线重连') {
      await act(async () => { source.onopen?.() })
      await act(async () => { source.message(100) })
      source.onerror?.()
    }
    qc.setQueryData(DELAYS_KEY, [])
    fetchMock.mockClear()

    rows = [{ id: 'missed', type: 'WORK_TASK', status: 'OPEN', text: '断线期间的服务端值',
      businessDate: '2026-10-16', createdBy: 'pc', createdAtMs: 1, updatedAtMs: 1,
      statusUpdatedAtMs: 1, photos: [], tags: [], timeline: [] }]
    await act(async () => { source.onopen?.() })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(JSON.parse(fetchMock.mock.calls[0]![1]!.body as string)).toMatchObject({ method: 'items.list' })
    expect(qc.getQueryData(ITEMS_KEY)).toEqual(rows)
    expect(qc.getQueryState(DELAYS_KEY)?.isInvalidated).toBe(true)
    hook.unmount()
    qc.clear()
  })
})
