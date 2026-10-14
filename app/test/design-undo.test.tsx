import React from 'react'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createClient } from '../../core/src/client.ts'
import { createMockTransport } from '../src/lib/mock-transport.ts'
import { ITEMS_KEY, useActions } from '../src/lib/queries.ts'
import type { Item } from '../../core/src/types.ts'

const clients: QueryClient[] = []
afterEach(() => { cleanup(); clients.splice(0).forEach(q => q.clear()); vi.restoreAllMocks() })
async function harness() {
 const transport = createMockTransport({ scenario: 'empty', net: 'instant', today: () => '2026-10-12' })
 const client = createClient(transport)
 const a = (await client.mutate<{ item: Item }>('items.create', { type: 'SITE_ISSUE', text: 'audit A' })).item
 const b = (await client.mutate<{ item: Item }>('items.create', { type: 'WORK_TASK', text: 'audit B' })).item
 const q = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } }); clients.push(q)
 q.setQueryData(ITEMS_KEY, [a, b])
 const toasts = vi.fn()
 const h = renderHook(() => useActions(client, toasts), { wrapper: ({children}) => <QueryClientProvider client={q}>{children}</QueryClientProvider> })
 const get = async (id: string) => (await client.request<Item[]>('items.list', {})).find(i => i.id === id)!
 return { client, q, a, b, toasts, h, get }
}
test('CONTROL: ordinary completion Undo restores OPEN', async () => {
 const x = await harness()
 act(() => x.h.result.current.toggleDone([x.a.id]))
 await waitFor(() => expect(x.toasts).toHaveBeenCalledTimes(1))
 expect((await x.get(x.a.id)).status).toBe('DONE')
 await act(async () => { await x.toasts.mock.calls[0][1].undo() })
 await waitFor(async () => expect((await x.get(x.a.id)).status).toBe('OPEN'))
})
test('CONTROL: completion Undo preserves original FOLLOW_UP', async () => {
 const x = await harness()
 await x.client.mutate('items.setStatus', { id: x.a.id, status: 'FOLLOW_UP' })
 x.q.setQueryData(ITEMS_KEY, [await x.get(x.a.id), x.b])
 act(() => x.h.result.current.toggleDone([x.a.id]))
 await waitFor(() => expect(x.toasts).toHaveBeenCalledTimes(1))
 await act(async () => { await x.toasts.mock.calls[0][1].undo() })
 await waitFor(async () => expect((await x.get(x.a.id)).status).toBe('FOLLOW_UP'))
})
test('REQUIREMENT: old Undo must not overwrite a later FOLLOW_UP edit', async () => {
 const x = await harness()
 act(() => x.h.result.current.toggleDone([x.a.id]))
 await waitFor(() => expect(x.toasts).toHaveBeenCalledTimes(1))
 const undo = x.toasts.mock.calls[0][1].undo
 await act(async () => {
   await x.client.mutate('items.setStatus', { id: x.a.id, status: 'FOLLOW_UP' })
   x.q.setQueryData(ITEMS_KEY, [await x.get(x.a.id), x.b])
 })
 expect((await x.get(x.a.id)).status).toBe('FOLLOW_UP')
 await act(async () => { await undo() })
 expect(x.toasts).toHaveBeenLastCalledWith('状态已变化，未撤销', { tone: 'error' })
 expect(x.q.getQueryState(ITEMS_KEY)?.isInvalidated).toBe(true)
 const state = await x.get(x.a.id)
 expect(state.status).toBe('FOLLOW_UP')
})
test('REQUIREMENT: two pending completions must both provide Undo', async () => {
 const x = await harness()
 const mutate = x.client.mutate.bind(x.client)
 const release: (() => void)[] = []
 vi.spyOn(x.client, 'mutate').mockImplementation(async (method, params) => {
   if (method === 'items.toggleDone') await new Promise<void>(resolve => release.push(resolve))
   return await mutate(method, params)
 })
 act(() => x.h.result.current.toggleDone([x.a.id]))
 await waitFor(() => expect(release).toHaveLength(1))
 act(() => x.h.result.current.toggleDone([x.b.id]))
 await waitFor(() => expect(release).toHaveLength(2))
 act(() => release[0]())
 await waitFor(async () => expect((await x.get(x.a.id)).status).toBe('DONE'))
 act(() => release[1]())
 await waitFor(() => expect(x.q.isMutating()).toBe(0))
 expect((await x.get(x.a.id)).status).toBe('DONE')
 expect((await x.get(x.b.id)).status).toBe('DONE')
 expect(x.toasts.mock.calls.filter(c => c[1]?.undo)).toHaveLength(2)
 const entries = x.toasts.mock.calls.filter(c => c[1]?.undo)
 await act(async () => { await entries[0][1].undo() })
 expect((await x.get(x.a.id)).status).toBe('OPEN')
 expect((await x.get(x.b.id)).status).toBe('DONE')
 await act(async () => { await entries[1][1].undo() })
 expect((await x.get(x.b.id)).status).toBe('OPEN')
})

test('R1: FOLLOW_UP 从权威完成前状态恢复，即使缓存仍是 OPEN', async () => {
 const x = await harness()
 await x.client.mutate('items.setStatus', { id: x.a.id, status: 'FOLLOW_UP' })
 expect(x.q.getQueryData<Item[]>(ITEMS_KEY)![0].status).toBe('OPEN')
 act(() => x.h.result.current.toggleDone([x.a.id]))
 await waitFor(() => expect(x.toasts).toHaveBeenCalledTimes(1))
 await act(async () => { await x.toasts.mock.calls[0][1].undo() })
 expect((await x.get(x.a.id)).status).toBe('FOLLOW_UP')
})

test('R1: 撤销失败提示「没能撤销」，保留 DONE 并刷新', async () => {
 const x = await harness()
 act(() => x.h.result.current.toggleDone([x.a.id]))
 await waitFor(() => expect(x.toasts).toHaveBeenCalledTimes(1))
 const undo = x.toasts.mock.calls[0][1].undo
 vi.spyOn(x.client, 'mutate').mockRejectedValue(new Error('injected undo failure'))
 await act(async () => { await undo() })
 expect(x.toasts).toHaveBeenLastCalledWith('没能撤销', { tone: 'error' })
 expect((await x.get(x.a.id)).status).toBe('DONE')
 expect(x.q.getQueryState(ITEMS_KEY)?.isInvalidated).toBe(true)
})

test('R1: 再次完成后旧撤销冲突，新的撤销仍可恢复', async () => {
 const x = await harness()
 act(() => x.h.result.current.toggleDone([x.a.id]))
 await waitFor(() => expect(x.toasts).toHaveBeenCalledTimes(1))
 const oldUndo = x.toasts.mock.calls[0][1].undo
 await x.client.mutate('items.toggleDone', { id: x.a.id })
 act(() => x.h.result.current.toggleDone([x.a.id]))
 await waitFor(() => expect(x.toasts).toHaveBeenCalledTimes(2))
 const newUndo = x.toasts.mock.calls[1][1].undo
 await act(async () => { await oldUndo() })
 expect((await x.get(x.a.id)).status).toBe('DONE')
 expect(x.toasts).toHaveBeenLastCalledWith('状态已变化，未撤销', { tone: 'error' })
 await act(async () => { await newUndo() })
 expect((await x.get(x.a.id)).status).toBe('OPEN')
})

test('R3: 完成与其他编辑并发，完成仍有独立撤销且保护后续改动', async () => {
 const x = await harness()
 const mutate = x.client.mutate.bind(x.client)
 let release!: () => void
 vi.spyOn(x.client, 'mutate').mockImplementation(async (method, params) => {
   const result = await mutate(method, params)
   if (method === 'items.toggleDone') await new Promise<void>(r => { release = r })
   return result
 })
 act(() => x.h.result.current.toggleDone([x.a.id]))
 await waitFor(() => expect(release).toBeTypeOf('function'))
 act(() => x.h.result.current.setStatus([x.a.id], 'FOLLOW_UP'))
 await waitFor(async () => expect((await x.get(x.a.id)).status).toBe('FOLLOW_UP'))
 act(() => release())
 await waitFor(() => expect(x.toasts.mock.calls.filter(c => c[1]?.undo)).toHaveLength(1))
 await act(async () => { await x.toasts.mock.calls[0][1].undo() })
 expect((await x.get(x.a.id)).status).toBe('FOLLOW_UP')
 expect(x.toasts).toHaveBeenLastCalledWith('状态已变化，未撤销', { tone: 'error' })
})

test('R3: 一次完成多条各有撤销，部分失败仍保留成功条的撤销', async () => {
 const x = await harness()
 act(() => x.h.result.current.toggleDone([x.a.id, x.b.id, 'missing']))
 await waitFor(() => expect(x.q.isMutating()).toBe(0))
 const entries = x.toasts.mock.calls.filter(c => c[1]?.undo)
 expect(entries).toHaveLength(2)
 await act(async () => { await Promise.all(entries.map(c => c[1].undo())) })
 expect((await x.get(x.a.id)).status).toBe('OPEN')
 expect((await x.get(x.b.id)).status).toBe('OPEN')
})
test('CONTROL: failed completion must not offer Undo', async () => {
 const x = await harness()
 vi.spyOn(x.client, 'mutate').mockRejectedValue(new Error('audit injected failure'))
 act(() => x.h.result.current.toggleDone([x.a.id]))
 await waitFor(() => expect(x.toasts).toHaveBeenCalledTimes(1))
 expect(x.toasts.mock.calls.filter(c => c[1]?.undo)).toHaveLength(0)
 expect((await x.get(x.a.id)).status).toBe('OPEN')
})
