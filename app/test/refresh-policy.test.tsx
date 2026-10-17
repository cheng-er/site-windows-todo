import { act, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { createClient, ClientError, type Transport } from '@core/client.ts'
import type { Item } from '../src/types'
import { ITEMS_KEY, useActions, useChangeSubscription, useItemMutation, useItems } from '../src/lib/queries'
import * as httpTransport from '../src/lib/http-transport'

const item: Item = {
  id: 'a', type: 'WORK_TASK', status: 'OPEN', text: '对账', businessDate: '2026-10-16',
  createdBy: 'pc', createdAtMs: 1, updatedAtMs: 1, statusUpdatedAtMs: 1,
  photos: [], tags: [], timeline: [],
}
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (reason: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
async function rig() {
  let push: (revision: number) => void = () => {}
  let rows = [item], revision = 0
  const list = vi.fn(async (): Promise<Item[]> => [...rows])
  const write = vi.fn(async (method: string) => {
    revision++
    rows = [{ ...rows[0]!, status: method === 'items.undoDone' ? 'OPEN' : 'DONE', updatedAtMs: revision + 1 }]
    push(revision)
    return { item: rows[0]!, revision, undoToken: { localEditId: revision, itemVersion: 'v' }, outcome: 'restored' }
  })
  const transport: Transport = {
    send: (method) => method === 'items.list' ? list() : write(method),
    onChange: cb => { push = cb; return () => { push = () => {} } },
  }
  const client = createClient(transport)
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  const toast = vi.fn()
  const hook = renderHook(() => {
    useChangeSubscription(client, qc)
    const query = useItems(client)
    const mutation = useItemMutation(client, toast)
    const actions = useActions(client, toast)
    return { query, mutation, actions }
  }, { wrapper: ({ children }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider> })
  await waitFor(() => expect(hook.result.current.query.isSuccess).toBe(true))
  list.mockClear()
  const mutate = () => hook.result.current.mutation.mutateAsync({
    method: 'items.toggleDone', ids: ['a'], optimistic: it => ({ ...it, status: 'DONE' }), label: '完成',
  })
  return { ...hook, client, qc, list, write, toast, mutate,
    emit: (rev: number) => push(rev), setRows: (next: Item[]) => { rows = next } }
}
afterEach(() => vi.restoreAllMocks())

describe('刷新对账与写后去重', () => {
  test.each([false, true])('慢对账不阻塞写入结果、pending 状态和错误反馈（失败=%s）', async failed => {
    const r = await rig(), read = deferred<Item[]>()
    r.list.mockImplementationOnce(() => read.promise)
    if (failed) r.write.mockRejectedValueOnce(new ClientError('INTERNAL', 'failed'))
    let result: boolean | undefined
    try {
      await act(async () => {
        void r.result.current.actions.patch('a', { text: '已保存' }, '保存').then(ok => { result = ok })
      })
      await waitFor(() => expect(result).toBe(!failed))
      expect(r.list).toHaveBeenCalledTimes(1)
      expect(r.qc.getQueryState(ITEMS_KEY)?.fetchStatus).toBe('fetching')
      expect(r.result.current.actions.pendingIds.size).toBe(0)
      if (failed) expect(r.toast).toHaveBeenCalledWith(expect.any(String), { tone: 'error' })
    } finally {
      await act(async () => { read.resolve([{ ...item, text: '最终服务端值' }]) })
    }
    await waitFor(() => expect(r.qc.getQueryData<Item[]>(ITEMS_KEY)?.[0]?.text).toBe('最终服务端值'))
  })

  test('慢对账不阻塞原始批量写返回；最终仍采用服务端数据', async () => {
    const r = await rig(), read = deferred<Item[]>()
    r.list.mockImplementationOnce(() => read.promise)
    r.write.mockResolvedValueOnce({ done: ['a'], failed: [], revision: 1 } as never)
    let result: number | null | undefined
    try {
      await act(async () => { void r.result.current.actions.batch(['a'], 'delete').then(n => { result = n }) })
      await waitFor(() => expect(result).toBe(1))
      expect(r.qc.getQueryState(ITEMS_KEY)?.fetchStatus).toBe('fetching')
      expect(r.list).toHaveBeenCalledTimes(1)
    } finally {
      await act(async () => { read.resolve([]) })
    }
    await waitFor(() => expect(r.qc.getQueryData(ITEMS_KEY)).toEqual([]))
  })

  test('慢对账不阻塞撤销结果与恢复行反馈，迟到读取仍完成对账', async () => {
    const r = await rig(), read = deferred<Item[]>()
    await act(async () => { r.result.current.actions.toggleDone(['a']) })
    await waitFor(() => expect(r.result.current.actions.pendingIds.size).toBe(0))
    const undo = r.toast.mock.calls.find(call => call[1]?.undo)?.[1].undo
    r.list.mockClear()
    r.list.mockImplementationOnce(() => read.promise)
    let returned = false
    try {
      await act(async () => { void undo().then(() => { returned = true }) })
      await waitFor(() => expect(returned).toBe(true))
      expect(r.qc.getQueryState(ITEMS_KEY)?.fetchStatus).toBe('fetching')
      expect(r.qc.getQueryData<Item[]>(ITEMS_KEY)?.[0]?.status).toBe('OPEN')
      expect(r.list).toHaveBeenCalledTimes(1)
    } finally {
      await act(async () => { read.resolve([{ ...item, text: '撤销已对账' }]) })
    }
    await waitFor(() => expect(r.qc.getQueryData<Item[]>(ITEMS_KEY)?.[0]?.text).toBe('撤销已对账'))
  })

  test('模拟托盘聚焦不重拉；隐藏期间广播照常刷新', async () => {
    vi.spyOn(httpTransport, 'isRemotePage').mockReturnValue(false)
    const r = await rig()
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(r.list).toHaveBeenCalledTimes(0)
    await act(async () => { r.emit(1) })
    expect(r.list).toHaveBeenCalledTimes(1)
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(r.list).toHaveBeenCalledTimes(1)
  })

  test('远程页每次聚焦都对账，补回未广播的变更', async () => {
    vi.spyOn(httpTransport, 'isRemotePage').mockReturnValue(true)
    const r = await rig()
    r.setRows([{ ...item, text: '断线期间已改' }])
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(r.list).toHaveBeenCalledTimes(1)
    expect(r.qc.getQueryData<Item[]>(ITEMS_KEY)?.[0]?.text).toBe('断线期间已改')
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(r.list).toHaveBeenCalledTimes(2)
  })

  test('远程聚焦时旧读取尚未完成，仍重拉并拒绝迟到的旧快照', async () => {
    vi.spyOn(httpTransport, 'isRemotePage').mockReturnValue(true)
    const r = await rig(), oldRead = deferred<Item[]>()
    r.list.mockImplementationOnce(() => oldRead.promise)
    await act(async () => { r.emit(1) })
    r.setRows([{ ...item, text: '聚焦后的最新值' }])
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(r.list).toHaveBeenCalledTimes(2)
    await act(async () => { oldRead.resolve([item]) })
    expect(r.qc.getQueryData<Item[]>(ITEMS_KEY)?.[0]?.text).toBe('聚焦后的最新值')
  })

  test('渲染订阅卸载后重新挂载，即使有未过期缓存也会重新对账', async () => {
    const r = await rig()
    r.unmount()
    r.setRows([{ ...item, text: '订阅空窗期间已改' }])
    const next = renderHook(() => {
      useChangeSubscription(r.client, r.qc)
      return useItems(r.client)
    }, { wrapper: ({ children }) => <QueryClientProvider client={r.qc}>{children}</QueryClientProvider> })
    await waitFor(() => expect(next.result.current.data?.[0]?.text).toBe('订阅空窗期间已改'))
    expect(r.list).toHaveBeenCalledTimes(1)
  })

  test('广播先于写响应：完成只读一次，随后撤销也只读一次', async () => {
    const r = await rig()
    await act(async () => { r.result.current.actions.toggleDone(['a']) })
    await waitFor(() => expect(r.result.current.actions.pendingIds.size).toBe(0))
    expect(r.list).toHaveBeenCalledTimes(1)
    const undo = r.toast.mock.calls.find(call => call[1]?.undo)?.[1].undo
    expect(undo).toBeTypeOf('function')
    r.list.mockClear()
    await act(async () => { await undo() })
    expect(r.list).toHaveBeenCalledTimes(1)
    expect(r.qc.getQueryData<Item[]>(ITEMS_KEY)?.[0]?.status).toBe('OPEN')
  })

  test('广播读取已经完成、写响应才回来：不重复读取', async () => {
    const r = await rig(), response = deferred<Awaited<ReturnType<typeof r.write>>>()
    r.write.mockImplementationOnce(async () => { r.emit(1); return response.promise })
    let pending!: Promise<unknown>
    await act(async () => { pending = r.mutate() })
    await waitFor(() => expect(r.result.current.query.isFetching).toBe(false))
    await act(async () => { response.resolve({ item, revision: 1, undoToken: { localEditId: 1, itemVersion: 'v' }, outcome: 'restored' }); await pending })
    expect(r.list).toHaveBeenCalledTimes(1)
  })

  test('写响应先于广播：补偿读取覆盖迟到广播，不重复读取', async () => {
    const r = await rig()
    r.write.mockImplementationOnce(async () => ({ item, revision: 1, undoToken: { localEditId: 1, itemVersion: 'v' }, outcome: 'restored' }))
    await act(async () => { await r.mutate() })
    await act(async () => { r.emit(1) })
    expect(r.list).toHaveBeenCalledTimes(1)
  })

  test('无广播或缺 revision 时仍对账', async () => {
    const r = await rig()
    r.write.mockResolvedValueOnce({ item, revision: 2, undoToken: { localEditId: 1, itemVersion: 'v' }, outcome: 'restored' })
    await act(async () => { await r.mutate() })
    expect(r.list).toHaveBeenCalledTimes(1)
    r.write.mockResolvedValueOnce({ item } as never)
    await act(async () => { await r.mutate() })
    expect(r.list).toHaveBeenCalledTimes(2)
  })

  test('写失败回滚后重拉服务端状态，保证最终一致', async () => {
    const r = await rig()
    r.setRows([{ ...item, text: '其他窗口已改' }])
    r.write.mockRejectedValueOnce(new ClientError('INTERNAL', 'failed'))
    await act(async () => { await expect(r.mutate()).rejects.toThrow() })
    await waitFor(() => expect(r.qc.getQueryData<Item[]>(ITEMS_KEY)?.[0]?.text).toBe('其他窗口已改'))
    expect(r.list).toHaveBeenCalledTimes(1)
  })

  test('广播读取失败时写结算补偿，保证最终一致', async () => {
    const r = await rig()
    r.list.mockRejectedValueOnce(new Error('read failed'))
    await act(async () => { await r.mutate() })
    await waitFor(() => expect(r.result.current.query.isSuccess).toBe(true))
    expect(r.list).toHaveBeenCalledTimes(2)
    expect(r.qc.getQueryData<Item[]>(ITEMS_KEY)?.[0]?.status).toBe('DONE')
  })

  test('gap、重订阅与断线恢复各自强制对账', async () => {
    const r = await rig()
    await act(async () => { r.emit(1) })
    await act(async () => { r.emit(4) })
    await act(async () => { r.client.invalidate('resubscribe') })
    await act(async () => { window.dispatchEvent(new Event('offline')); window.dispatchEvent(new Event('online')) })
    expect(r.list).toHaveBeenCalledTimes(4)
  })

  test('超过五分钟才在聚焦对账；乐观缓存更新时间不推迟对账', async () => {
    let now = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    const r = await rig()
    now += 5 * 60_000 - 1
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(r.list).toHaveBeenCalledTimes(0)
    r.qc.setQueryData(ITEMS_KEY, [item])
    now += 2
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(r.list).toHaveBeenCalledTimes(1)
  })

  test('gap 读取失败，下一次聚焦立即重试', async () => {
    const r = await rig()
    r.list.mockRejectedValueOnce(new Error('offline'))
    await act(async () => { r.emit(5) })
    await waitFor(() => expect(r.result.current.query.isError).toBe(true))
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(r.list).toHaveBeenCalledTimes(2)
    await waitFor(() => expect(r.result.current.query.isError).toBe(false))
  })

  test('并发写取消旧广播读取，旧写响应和旧读都不能覆盖新状态', async () => {
    const r = await rig(), oldRead = deferred<Item[]>(), oldWrite = deferred<Awaited<ReturnType<typeof r.write>>>()
    r.list.mockImplementationOnce(() => oldRead.promise)
    r.write.mockImplementationOnce(async () => { r.emit(1); return oldWrite.promise })
    let first!: Promise<unknown>
    await act(async () => { first = r.mutate() })
    await waitFor(() => expect(r.list).toHaveBeenCalledTimes(1))
    const latest = { ...item, text: '更新版本', status: 'DONE' as const, updatedAtMs: 3 }
    r.write.mockImplementationOnce(async () => {
      r.setRows([latest]); r.emit(2)
      return { item: latest, revision: 2, undoToken: { localEditId: 2, itemVersion: 'v2' }, outcome: 'restored' }
    })
    await act(async () => { await r.mutate() })
    await act(async () => {
      oldWrite.resolve({ item, revision: 1, undoToken: { localEditId: 1, itemVersion: 'v' }, outcome: 'restored' })
      await first
      oldRead.resolve([item])
    })
    expect(r.list).toHaveBeenCalledTimes(2)
    expect(r.qc.getQueryData<Item[]>(ITEMS_KEY)?.[0]?.text).toBe('更新版本')
  })

  test('正在等待的广播读取被取消后立即补偿，不等待旧网络请求', async () => {
    const r = await rig(), oldRead = deferred<Item[]>()
    r.list.mockImplementationOnce(() => oldRead.promise)
    let pending!: Promise<unknown>
    await act(async () => { pending = r.mutate() })
    await waitFor(() => expect(r.list).toHaveBeenCalledTimes(1))
    await act(async () => { await r.qc.cancelQueries({ queryKey: ITEMS_KEY }); await pending })
    expect(r.list).toHaveBeenCalledTimes(2)
    await act(async () => { oldRead.resolve([item]) })
    expect(r.qc.getQueryData<Item[]>(ITEMS_KEY)?.[0]?.status).toBe('DONE')
  })

  test('主进程版本回退后清除旧覆盖版本，低版本写仍会对账', async () => {
    const r = await rig()
    await act(async () => { r.emit(100) })
    await act(async () => { r.emit(1) })
    r.list.mockClear()
    r.write.mockResolvedValueOnce({ item, revision: 2, undoToken: { localEditId: 2, itemVersion: 'v2' }, outcome: 'restored' })
    await act(async () => { await r.mutate() })
    expect(r.list).toHaveBeenCalledTimes(1)
  })
})
