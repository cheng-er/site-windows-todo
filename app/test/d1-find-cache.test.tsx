/* 1.4.3 D1 · 找回搜索缓存（审计报告 I5；r1 返工 I-1、S-1）
 *
 * 钉住的行为：
 *   · 缓存键只由查询条件组成，不带数据版本（stamp）；同一个关键词只有一份缓存；
 *   · 数据版本变了，当前词与切回的旧词都显示最新结果，且同一版本只查一次；
 *   · 离开搜索页期间数据变了，重开同一关键词也拿到最新结果（本地、远程两种模式）；
 *   · 切换关键词与数据版本变化在同一次渲染里发生，同一版本不查两次（S-1）；
 *   · 数据变化时上一版查询还没回来，结束后仍显示最新版本；
 *   · 失败后数据版本变了，必须给一次刷新机会；同一失败版本只查一次（E1–E3，r2 返工 R-I-1）。
 *
 * 修复前：r0 实现里，卸载用例与 S-1 的次数断言是红的；缓存键断言只在 HEAD 实现（键带 stamp）上红；
 * r1 实现里，E1–E3 红（失败后数据版本变了不再刷新）。 */
import { act, render, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { AppClient } from '@core/client.ts'
import type { SearchHit, SearchParams, SearchResult } from '@core/types.ts'
import type { Item } from '../src/types'
import { FindView } from '../src/components/FindView'

const mode = vi.hoisted(() => ({ remote: false }))
vi.mock('../src/lib/http-transport', async importOriginal => ({
  ...await importOriginal<object>(), isRemotePage: () => mode.remote,
}))
afterEach(() => { mode.remote = false })

/* 一条事项。远程模式下按标题命中，界面上第一条命中行的标题就是「回弹 版本N」。 */
const item = (text: string): Item => ({
  id: 'same-id', text, type: 'WORK_TASK', status: 'OPEN', domain: 'work',
  businessDate: '2026-09-30', createdBy: 'pc', createdAtMs: 1, updatedAtMs: 1, statusUpdatedAtMs: 1,
  photos: [], tags: [],
} as unknown as Item)
const remoteItem = (v: number): Item => item(`回弹 版本${v}`)
/* 本地假服务端的一条命中：备注句 `${q} 版本${v}`，界面上是 .hit 里的命中句。 */
const out = (v: number, q: string): SearchResult => ({
  hits: [{ item: item(q), field: 'note', snippet: `${q} 版本${v}` } as unknown as SearchHit], otherCount: 0,
})

/* 假服务端：每次搜索把「发起查询时的数据版本」写进命中句；calls 记下每次真正发出的查询（词 + 版本）。
   srv.hold 为真时，查询挂起到 srv.release() 才返回，用来模拟「上一版查询还在路上、数据又变了」。
   srv.fail 为真时，查询报错返回（与版本、挂起一样，按发起查询那一刻的值算）。 */
function fakeServer() {
  const srv = {
    version: 1, hold: false, fail: false, release: (): void => {},
    calls: [] as { q: string; version: number }[],
  }
  const request = vi.fn(async (method: string, params: unknown): Promise<SearchResult> => {
    if (method !== 'items.search') throw new Error(`意外的接口 ${method}`)
    const p = params as SearchParams
    const version = srv.version
    const fail = srv.fail
    srv.calls.push({ q: p.q, version })
    if (srv.hold) await new Promise<void>(resolve => { srv.release = resolve })
    if (fail) throw new Error('一次性搜索故障')
    return out(version, p.q)
  })
  return { srv, request, client: { request } as unknown as AppClient }
}

const qcNew = () => new QueryClient({ defaultOptions: { queries: { retry: false } } })
/* 第一条命中行的文字（标题 + 命中句）。 */
const shown = () => document.querySelector('.hit')?.textContent ?? ''
const searchEntries = (qc: QueryClient) => qc.getQueryCache().findAll({ queryKey: ['items.search'] })
/* 搜索缓存里查询成功的次数之和：每成功一次，结果就落进缓存一次。 */
const landed = (qc: QueryClient) => searchEntries(qc).reduce((n, e) => n + e.state.dataUpdateCount, 0)
/* 让迟到的多余查询有机会发出来，再数次数。 */
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 30)) })

/* items 缺省给「回弹」事项本身：修复 A 起，过期结果按 items 重取事项本体——
   空池等于「事项已删」，命中会丢；池里有它才是这些用例想演的「数据变了但事项还在」。 */
function ui(qc: QueryClient, client: AppClient, stamp: number, query: string, items: Item[] = [item('回弹')]) {
  return (
    <QueryClientProvider client={qc}>
      <FindView client={client} items={items} stamp={stamp} query={query} domain="work"
        onDomain={() => {}} selectedId={null} pendingIds={new Set()}
        onSelect={() => {}} onNavigate={() => {}} onToggle={() => {}} onMenu={() => {}} />
    </QueryClientProvider>
  )
}

describe('D1 · 找回搜索缓存（I5）', () => {
  test('同一关键词连续 5 次数据变化：缓存里只有 1 条、键不带版本，每次都显示最新结果，每个版本只查一次', async () => {
    const { srv, client } = fakeServer()
    const qc = qcNew()
    const { rerender } = render(ui(qc, client, 1, '回弹'))
    await waitFor(() => expect(shown()).toContain('回弹 版本1'))
    for (let k = 2; k <= 6; k++) {
      srv.version = k
      rerender(ui(qc, client, k, '回弹'))
      await waitFor(() => expect(shown()).toContain(`回弹 版本${k}`))
    }
    await settle()
    expect(searchEntries(qc).map(e => e.queryKey)).toEqual([['items.search', '回弹', 'work', 'all', 'all', false]])
    expect(srv.calls).toEqual([1, 2, 3, 4, 5, 6].map(version => ({ q: '回弹', version })))
  })

  test('换关键词：显示新关键词的结果；切换中仍显示上一份结果，不闪空', async () => {
    const { srv, client } = fakeServer()
    const qc = qcNew()
    const { rerender } = render(ui(qc, client, 1, '回弹'))
    await waitFor(() => expect(shown()).toContain('回弹 版本1'))
    rerender(ui(qc, client, 1, '钢筋'))
    /* 新关键词的结果还没回来：上一份仍在，界面不空 */
    expect(shown()).toContain('回弹 版本1')
    await waitFor(() => expect(shown()).toContain('钢筋 版本1'))
    await settle()
    expect(srv.calls).toEqual([{ q: '回弹', version: 1 }, { q: '钢筋', version: 1 }])
  })

  test('数据变化后切回缓存里的旧关键词：不拿旧结果顶上，显示最新版本，且只查这一次', async () => {
    const { srv, client } = fakeServer()
    const qc = qcNew()
    const { rerender } = render(ui(qc, client, 1, '回弹'))
    await waitFor(() => expect(shown()).toContain('回弹 版本1'))
    /* 切到另一个关键词，「回弹」留在缓存里（非活跃） */
    rerender(ui(qc, client, 1, '钢筋'))
    await waitFor(() => expect(shown()).toContain('钢筋 版本1'))
    /* 数据变了（版本 2），当前看的是「钢筋」 */
    srv.version = 2
    rerender(ui(qc, client, 2, '钢筋'))
    await waitFor(() => expect(shown()).toContain('钢筋 版本2'))
    /* 切回「回弹」：缓存里的是版本 1，必须重查到版本 2 */
    const before = srv.calls.length
    rerender(ui(qc, client, 2, '回弹'))
    await waitFor(() => expect(shown()).toContain('回弹 版本2'))
    await settle()
    expect(srv.calls.slice(before)).toEqual([{ q: '回弹', version: 2 }])
  })

  test('S-1：同一次渲染里切回旧关键词、数据版本也变了，同一版本只查一次', async () => {
    const { srv, client } = fakeServer()
    const qc = qcNew()
    const { rerender } = render(ui(qc, client, 1, '回弹'))
    await waitFor(() => expect(shown()).toContain('回弹 版本1'))
    rerender(ui(qc, client, 1, '钢筋'))
    await waitFor(() => expect(shown()).toContain('钢筋 版本1'))
    srv.version = 2
    rerender(ui(qc, client, 2, '钢筋'))
    await waitFor(() => expect(shown()).toContain('钢筋 版本2'))
    /* 同一次渲染：换回「回弹」，数据版本 2 → 3 */
    srv.version = 3
    const before = srv.calls.length
    rerender(ui(qc, client, 3, '回弹'))
    await waitFor(() => expect(shown()).toContain('回弹 版本3'))
    await settle()
    expect(srv.calls.slice(before)).toEqual([{ q: '回弹', version: 3 }])
  })

  test('本地：离开搜索页期间数据变了，重开同一关键词显示最新结果，且只查一次', async () => {
    const { srv, client } = fakeServer()
    const qc = qcNew()
    const first = render(ui(qc, client, 1, '回弹'))
    await waitFor(() => expect(shown()).toContain('回弹 版本1'))
    first.unmount()
    srv.version = 2                                   // 卸载期间数据变了
    render(ui(qc, client, 2, '回弹'))
    await waitFor(() => expect(shown()).toContain('回弹 版本2'))
    await settle()
    expect(srv.calls).toEqual([{ q: '回弹', version: 1 }, { q: '回弹', version: 2 }])
  })

  test('远程：离开搜索页期间 items 变了，重开同一关键词显示最新结果，且只按新数据算一次', async () => {
    mode.remote = true
    const request = vi.fn(async (): Promise<SearchResult> => { throw new Error('远程不应发 items.search') })
    const client = { request } as unknown as AppClient
    const qc = qcNew()
    const first = render(ui(qc, client, 1, '回弹', [remoteItem(1)]))
    await waitFor(() => expect(shown()).toContain('回弹 版本1'))
    first.unmount()
    render(ui(qc, client, 2, '回弹', [remoteItem(2)]))
    await waitFor(() => expect(shown()).toContain('回弹 版本2'))
    await settle()
    expect(request).not.toHaveBeenCalled()
    expect(landed(qc)).toBe(2)                        // 版本 1 一次、版本 2 一次
  })

  test('远程：挂载中 items 连续 5 次变化，每次都是新版，且只有一份关键词缓存、没有 RPC', async () => {
    mode.remote = true
    const request = vi.fn(async (): Promise<SearchResult> => { throw new Error('远程不应发 items.search') })
    const client = { request } as unknown as AppClient
    const qc = qcNew()
    const { rerender } = render(ui(qc, client, 1, '回弹', [remoteItem(1)]))
    await waitFor(() => expect(shown()).toContain('回弹 版本1'))
    for (let k = 2; k <= 6; k++) {
      rerender(ui(qc, client, k, '回弹', [remoteItem(k)]))
      await waitFor(() => expect(shown()).toContain(`回弹 版本${k}`))
    }
    await settle()
    expect(request).not.toHaveBeenCalled()
    expect(searchEntries(qc)).toHaveLength(1)
    expect(landed(qc)).toBe(6)
  })

  test('数据连续变化、上一版查询还没回来：结束后显示最新版本，每个版本各查一次', async () => {
    const { srv, client } = fakeServer()
    const qc = qcNew()
    const { rerender } = render(ui(qc, client, 1, '回弹'))
    await waitFor(() => expect(shown()).toContain('回弹 版本1'))
    srv.version = 2
    srv.hold = true                                   // 版本 2 的查询挂起
    rerender(ui(qc, client, 2, '回弹'))
    await waitFor(() => expect(srv.calls).toHaveLength(2))
    srv.version = 3
    srv.hold = false
    rerender(ui(qc, client, 3, '回弹'))               // 版本 2 还在路上，版本又变成 3
    srv.release()                                     // 版本 2 的结果这才回来
    await waitFor(() => expect(shown()).toContain('回弹 版本3'))
    await settle()
    expect(srv.calls).toEqual([{ q: '回弹', version: 1 }, { q: '回弹', version: 2 }, { q: '回弹', version: 3 }])
  })

  test('E1 · 失败后数据版本变了：必须再查一次并显示新版本3；失败的版本2只查这一次，不循环重试', async () => {
    const { srv, client } = fakeServer()
    const qc = qcNew()
    const { rerender } = render(ui(qc, client, 1, '回弹'))
    await waitFor(() => expect(shown()).toContain('回弹 版本1'))
    srv.version = 2
    srv.fail = true
    rerender(ui(qc, client, 2, '回弹'))
    await waitFor(() => expect(searchEntries(qc).map(e => e.state.status)).toEqual(['error']))
    await settle()
    expect(srv.calls).toEqual([{ q: '回弹', version: 1 }, { q: '回弹', version: 2 }])
    srv.version = 3
    srv.fail = false
    rerender(ui(qc, client, 3, '回弹'))
    await waitFor(() => expect(shown()).toContain('回弹 版本3'))
    await settle()
    expect(srv.calls).toEqual([{ q: '回弹', version: 1 }, { q: '回弹', version: 2 }, { q: '回弹', version: 3 }])
  })

  test('E2 · 在途期间数据版本又变了、旧查询随后报错：必须查到并显示新版本3', async () => {
    const { srv, client } = fakeServer()
    const qc = qcNew()
    const { rerender } = render(ui(qc, client, 1, '回弹'))
    await waitFor(() => expect(shown()).toContain('回弹 版本1'))
    srv.version = 2
    srv.fail = true
    srv.hold = true                                   // 版本 2 的查询挂起，且注定报错
    rerender(ui(qc, client, 2, '回弹'))
    await waitFor(() => expect(srv.calls).toHaveLength(2))
    srv.version = 3
    srv.fail = false
    srv.hold = false
    rerender(ui(qc, client, 3, '回弹'))               // 版本 2 还在路上，版本又变成 3
    srv.release()                                     // 版本 2 这才报错返回
    await waitFor(() => expect(shown()).toContain('回弹 版本3'))
    await settle()
    expect(srv.calls).toEqual([{ q: '回弹', version: 1 }, { q: '回弹', version: 2 }, { q: '回弹', version: 3 }])
  })

  test('E3 · 占位数据期间数据版本变了、随后查询报错：必须追查新版本，不停在「没有命中」', async () => {
    const { srv, client } = fakeServer()
    const qc = qcNew()
    const { rerender } = render(ui(qc, client, 1, '回弹'))
    await waitFor(() => expect(shown()).toContain('回弹 版本1'))
    srv.version = 2
    srv.fail = true
    srv.hold = true                                   // 「钢筋」的查询挂起，且注定报错
    rerender(ui(qc, client, 2, '钢筋'))
    await waitFor(() => expect(srv.calls).toHaveLength(2))
    expect(shown()).toContain('回弹 版本1')           // 占位期间不闪空
    srv.version = 3
    srv.fail = false
    srv.hold = false
    rerender(ui(qc, client, 3, '钢筋'))
    expect(shown()).toContain('回弹 版本1')
    srv.release()                                     // 「钢筋」版本 2 这才报错返回
    await waitFor(() => expect(shown()).toContain('钢筋 版本3'))
    await settle()
    expect(srv.calls).toEqual([{ q: '回弹', version: 1 }, { q: '钢筋', version: 2 }, { q: '钢筋', version: 3 }])
  })
})
