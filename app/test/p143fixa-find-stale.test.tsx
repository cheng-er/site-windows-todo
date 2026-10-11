/* 1.4.3 上屏修复 A · 搜索页不显示过期结果（上屏报告 I01）
 *
 * 「显示中的结果过期」＝缓存结果的版本与当前数据版本不一致
 * （data.stamp !== stamp），或显示的是上一个词的占位结果
 * （isPlaceholderData）。钉住的行为：
 *   · 过期期间命中行的事项本体按 props items 重取——标题、状态、
 *     meta、完成按钮一律是当前值，旧标题不再出现；
 *   · items 里已没有这个 id（已删除或已归档出列表）的命中不显示，
 *     计数与分组按处理后的命中算；
 *   · 非标题命中的片段来自命中时的旧内容：当前事项与命中时的事项
 *     （去掉时间线）逐字段不等就不显示片段行，相等照常显示。判的是
 *     内容本身，不看 updatedAtMs——乐观编辑不抬版本戳（上屏修复 r1）；
 *   · 过期期间结果容器标 aria-busy；新版本结果回来后一切照旧；
 *   · 未过期时渲染与现版本完全一致；
 *   · 本地（items.search RPC）与远程页（内存搜索）同样生效。
 *
 * 假服务端：respond 在每次调用那一刻取值——挂起中的旧请求带回来的
 * 是它发起时那版数据，正好模拟「回包晚于下一次修改」。 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { createClient, type AppClient } from '@core/client.ts'
import type { SearchHit, SearchParams, SearchResult } from '@core/types.ts'
import type { WriteResult } from '@core/service/items.ts'
import { searchItemList } from '@core/service/search.ts'
import type { Item } from '../src/types'
import { FindView } from '../src/components/FindView'
import { ITEMS_KEY, useActions, useItems } from '../src/lib/queries'
import { createMockTransport } from '../src/lib/mock-transport'
import { seed } from '../src/mock/data'
import { today } from '../src/lib/date'

const mode = vi.hoisted(() => ({ remote: false }))
vi.mock('../src/lib/http-transport', async importOriginal => ({
  ...await importOriginal<object>(), isRemotePage: () => mode.remote,
}))
afterEach(() => { mode.remote = false })

const it = (id: string, v: number, text: string, extra: Partial<Item> = {}): Item => ({
  id, text, type: 'WORK_TASK', status: 'OPEN', domain: 'work',
  businessDate: '2026-09-30', createdBy: 'pc', createdAtMs: 1,
  updatedAtMs: v, statusUpdatedAtMs: 1, photos: [], tags: [], timeline: [], ...extra,
}) as Item

function fakeServer(respond: (p: SearchParams) => SearchResult) {
  const srv = {
    hold: false,
    releases: [] as (() => void)[],
    calls: [] as { q: string }[],
  }
  const request = vi.fn(async (method: string, params: unknown): Promise<SearchResult> => {
    if (method !== 'items.search') throw new Error(`意外的接口 ${method}`)
    const p = params as SearchParams
    const r = respond(p)
    srv.calls.push({ q: p.q })
    if (srv.hold) await new Promise<void>(res => srv.releases.push(res))
    return r
  })
  return { srv, client: { request } as unknown as AppClient }
}

const qcNew = () => new QueryClient({ defaultOptions: { queries: { retry: false } } })
function ui(qc: QueryClient, client: AppClient, stamp: number, query: string, items: Item[] = []) {
  return (
    <QueryClientProvider client={qc}>
      <FindView client={client} items={items} stamp={stamp} query={query} domain="work"
        onDomain={() => {}} selectedId={null} pendingIds={new Set()}
        onSelect={() => {}} onNavigate={() => {}} onToggle={() => {}} onMenu={() => {}} />
    </QueryClientProvider>
  )
}

const hitTexts = () => [...document.querySelectorAll('.hit .t')].map(e => e.textContent)
/* 命中句是 div.s；行内 svg 图标也带 .s 类，得限定 div 才不会误中 */
const snipTexts = () => [...document.querySelectorAll('.hit div.s')].map(e => e.textContent)
const groupLabels = () => [...document.querySelectorAll('.hg')].map(e => e.textContent)
const body = () => document.body.textContent ?? ''
const rsum = () => document.querySelector('.rsum')?.textContent ?? ''
const rsumMain = () => document.querySelector('.rsum > span')?.textContent ?? ''
const busy = () => document.querySelector('.find-body')?.getAttribute('aria-busy')
const releaseAll = (srv: ReturnType<typeof fakeServer>['srv']) =>
  act(async () => { srv.releases.forEach(r => r()); srv.releases.length = 0 })

describe('1.4.3 修复 A · 搜索页不显示过期结果', () => {
  test('本地：重查在途期间 items 已换新标题——立刻显示新标题，旧标题不出现，回包后仍新标题', async () => {
    const cur = { v: 1, text: '回弹 旧标题' }
    const respond = (): SearchResult => ({
      hits: [{ item: it('i1', cur.v, cur.text), field: 'title', snippet: cur.text }],
      otherCount: 0,
    })
    const { srv, client } = fakeServer(respond)
    const qc = qcNew()
    const { rerender } = render(ui(qc, client, 1, '回弹', [it('i1', 1, '回弹 旧标题')]))
    await waitFor(() => expect(hitTexts()).toEqual(['回弹 旧标题']))

    srv.hold = true
    cur.v = 2; cur.text = '回弹 新标题'
    rerender(ui(qc, client, 2, '回弹', [it('i1', 2, '回弹 新标题')]))
    /* 重查还在路上：命中行已按当前 items 重取，旧标题不留在屏上 */
    expect(hitTexts()).toEqual(['回弹 新标题'])
    expect(body()).not.toContain('回弹 旧标题')
    expect(busy()).toBe('true')

    await releaseAll(srv)
    await waitFor(() => expect(hitTexts()).toEqual(['回弹 新标题']))
    expect(body()).not.toContain('回弹 旧标题')
    expect(busy()).toBeNull()
  })

  test('本地：切到别的词、改数据、再切回原词——重查在途显示当前标题', async () => {
    const db = {
      '回弹': { v: 1, text: '回弹 旧标题' },
      '钢筋': { v: 1, text: '钢筋 横梁' },
    }
    const respond = (p: SearchParams): SearchResult => {
      const d = db[p.q as keyof typeof db]
      return {
        hits: [{ item: it(`id-${p.q}`, d.v, d.text), field: 'title', snippet: d.text }],
        otherCount: 0,
      }
    }
    const { srv, client } = fakeServer(respond)
    const qc = qcNew()
    const pool = () => [
      it('id-回弹', db['回弹'].v, db['回弹'].text),
      it('id-钢筋', db['钢筋'].v, db['钢筋'].text),
    ]
    const { rerender } = render(ui(qc, client, 1, '回弹', pool()))
    await waitFor(() => expect(hitTexts()).toEqual(['回弹 旧标题']))
    rerender(ui(qc, client, 1, '钢筋', pool()))
    await waitFor(() => expect(hitTexts()).toEqual(['钢筋 横梁']))

    /* 「钢筋」页上数据变了：回弹标题换新，钢筋没动 */
    db['回弹'].v = 2; db['回弹'].text = '回弹 新标题'
    srv.hold = true
    rerender(ui(qc, client, 2, '钢筋', pool()))
    /* 切回「回弹」：缓存里的是版本 1，重查在途——显示按当前 items 重取的新标题 */
    rerender(ui(qc, client, 2, '回弹', pool()))
    expect(hitTexts()).toEqual(['回弹 新标题'])
    expect(body()).not.toContain('回弹 旧标题')
    expect(busy()).toBe('true')

    await releaseAll(srv)
    await waitFor(() => expect(hitTexts()).toEqual(['回弹 新标题']))
    expect(body()).not.toContain('回弹 旧标题')
  })

  test('本地：连续两次变更、旧请求先回——中间标题不出现', async () => {
    const cur = { v: 1, text: '回弹 旧标题' }
    const respond = (): SearchResult => ({
      hits: [{ item: it('i1', cur.v, cur.text), field: 'title', snippet: cur.text }],
      otherCount: 0,
    })
    const { srv, client } = fakeServer(respond)
    const qc = qcNew()
    const { rerender } = render(ui(qc, client, 1, '回弹', [it('i1', 1, '回弹 旧标题')]))
    await waitFor(() => expect(hitTexts()).toEqual(['回弹 旧标题']))

    srv.hold = true
    cur.v = 2; cur.text = '回弹 中间标题'
    rerender(ui(qc, client, 2, '回弹', [it('i1', 2, '回弹 中间标题')]))
    await waitFor(() => expect(srv.calls).toHaveLength(2))
    expect(hitTexts()).toEqual(['回弹 中间标题'])

    /* 上一版查询还在路上，数据又变了——显示始终跟着当前 items 走 */
    cur.v = 3; cur.text = '回弹 新标题'
    rerender(ui(qc, client, 3, '回弹', [it('i1', 3, '回弹 新标题')]))
    expect(hitTexts()).toEqual(['回弹 新标题'])

    /* 版本 2 的旧回包落地：缓存仍是过期版本，按当前 items 重取——中间标题不能上屏 */
    await act(async () => { srv.releases.shift()!() })
    expect(hitTexts()).toEqual(['回弹 新标题'])
    expect(body()).not.toContain('回弹 中间标题')

    await waitFor(() => expect(srv.calls).toHaveLength(3))
    await waitFor(() => expect(hitTexts()).toEqual(['回弹 新标题']))
    expect(body()).not.toContain('回弹 中间标题')
    expect(body()).not.toContain('回弹 旧标题')
  })

  test('本地：在途期间事项被删除——命中立刻消失，计数随之变化', async () => {
    const backend = [it('i1', 1, '回弹 甲'), it('i2', 1, '回弹 乙')]
    const respond = (): SearchResult => ({
      hits: backend.map(b => ({ item: { ...b, timeline: [] }, field: 'title' as const, snippet: b.text })),
      otherCount: 0,
    })
    const { srv, client } = fakeServer(respond)
    const qc = qcNew()
    const { rerender } = render(ui(qc, client, 1, '回弹', [it('i1', 1, '回弹 甲'), it('i2', 1, '回弹 乙')]))
    await waitFor(() => expect(hitTexts()).toEqual(['回弹 甲', '回弹 乙']))
    expect(rsum()).toContain('2 条')

    srv.hold = true
    backend.splice(0, 1)
    rerender(ui(qc, client, 2, '回弹', [it('i2', 1, '回弹 乙')]))
    /* 重查在途：已删事项的命中立刻不显示，计数跟着变 */
    expect(hitTexts()).toEqual(['回弹 乙'])
    expect(body()).not.toContain('回弹 甲')
    expect(rsum()).toContain('1 条')

    await releaseAll(srv)
    await waitFor(() => expect(hitTexts()).toEqual(['回弹 乙']))
    expect(rsum()).toContain('1 条')
  })

  test('本地：非标题命中且事项已变化——在途不显示旧片段，未变的命中片段照显，回包后显示新片段', async () => {
    const base = { i1v: 1, i1note: '回弹 旧备注', i2v: 1, i2note: '回弹 恒定备注' }
    const mk = () => [
      it('i1', base.i1v, '事项标题', { note: base.i1note }),
      it('i2', base.i2v, '另一件事', { note: base.i2note }),
    ]
    const respond = (): SearchResult => ({
      hits: mk().map(b => ({ item: { ...b, timeline: [] }, field: 'note' as const, snippet: b.note! })),
      otherCount: 0,
    })
    const { srv, client } = fakeServer(respond)
    const qc = qcNew()
    const { rerender } = render(ui(qc, client, 1, '回弹', mk()))
    await waitFor(() => expect(snipTexts()).toEqual(['回弹 旧备注', '回弹 恒定备注']))

    srv.hold = true
    base.i1v = 2; base.i1note = '回弹 新备注'   /* i1 的备注改了；i2 没动 */
    rerender(ui(qc, client, 2, '回弹', mk()))
    /* 在途：i1 版本变了 → 旧片段不显示（行还在）；i2 没变 → 片段照显 */
    expect(hitTexts()).toEqual(['事项标题', '另一件事'])
    expect(snipTexts()).toEqual(['回弹 恒定备注'])
    expect(body()).not.toContain('回弹 旧备注')
    expect(busy()).toBe('true')

    await releaseAll(srv)
    await waitFor(() => expect(snipTexts()).toEqual(['回弹 新备注', '回弹 恒定备注']))
  })

  test('未过期时渲染与现版本一致：分组、行结构、汇总文案、另一边提示不变', async () => {
    const item = it('i1', 1, '回弹 甲', { note: '回弹 备注句' })
    const respond = (): SearchResult => ({
      hits: [
        { item: { ...item, timeline: [] }, field: 'title', snippet: '回弹 甲' },
        { item: { ...item, timeline: [] }, field: 'note', snippet: '回弹 备注句' },
      ] as SearchHit[],
      otherCount: 3,
    })
    const { client } = fakeServer(respond)
    render(ui(qcNew(), client, 1, '回弹', [item]))
    await waitFor(() => expect(document.querySelectorAll('.hit')).toHaveLength(2))

    expect(rsumMain()).toBe('工程里 1 条 · 标题、步骤、备注、标签、时间线都搜了')
    expect(groupLabels()).toEqual(['标题里 · 1', '备注里 · 1'])
    const rows = [...document.querySelectorAll('.hit')]
    /* 标题命中行：标题带 mark、无命中句行、meta 行照旧 */
    expect(rows[0]!.querySelector('.t')!.textContent).toBe('回弹 甲')
    expect(rows[0]!.querySelectorAll('.t mark')).toHaveLength(1)
    expect(rows[0]!.querySelector('mark')!.textContent).toBe('回弹')
    expect(rows[0]!.querySelector('div.s')).toBeNull()
    expect(rows[0]!.querySelector('.m')!.textContent).toBe('待办 · 9/30')
    expect(rows[0]!.getAttribute('role')).toBe('option')
    /* 备注命中行：命中句照常 */
    expect(rows[1]!.querySelector('div.s')!.textContent).toBe('回弹 备注句')
    expect(rows[1]!.querySelector('div.s mark')!.textContent).toBe('回弹')
    /* 另一边归属提示照旧 */
    expect(screen.getByRole('button', { name: /日常里还有 3 条/ })).toBeTruthy()
    /* 未过期不打 busy 标 */
    expect(busy()).toBeNull()
  })

  test('远程：数据更新后重查在途——显示当前标题，不发 items.search', async () => {
    mode.remote = true
    const request = vi.fn(async (): Promise<SearchResult> => {
      throw new Error('远程不应发 items.search')
    })
    const client = { request } as unknown as AppClient
    const qc = qcNew()
    const { rerender } = render(ui(qc, client, 1, '回弹', [it('i1', 1, '回弹 旧标题')]))
    await waitFor(() => expect(hitTexts()).toEqual(['回弹 旧标题']))

    /* 标题换了：内存搜索同步返回，但在结果提交前的在途窗口内也要显示当前值 */
    rerender(ui(qc, client, 2, '回弹', [it('i1', 2, '回弹 新标题')]))
    expect(hitTexts()).toEqual(['回弹 新标题'])
    expect(body()).not.toContain('回弹 旧标题')

    await waitFor(() => expect(hitTexts()).toEqual(['回弹 新标题']))
    expect(request).not.toHaveBeenCalled()
  })

  test('真实 useActions.patch 乐观编辑备注（updatedAtMs 不变）：保存在途与重查在途都不显示旧备注片段，回包后显示新片段', async () => {
    const srv = {
      items: [it('a1', 1, '事项标题', { note: '回弹 旧备注' })] as Item[],
      hold: false,
      releases: [] as (() => void)[],
      saved: undefined as ((r: WriteResult) => void) | undefined,
    }
    const request = vi.fn(async (method: string, params: unknown): Promise<unknown> => {
      if (method === 'items.list') return srv.items
      if (method !== 'items.search') throw new Error(`意外的接口 ${method}`)
      const r = searchItemList(srv.items, params as SearchParams, today())
      if (srv.hold) await new Promise<void>(res => srv.releases.push(res))
      return r
    })
    const client = {
      request,
      mutate: vi.fn(() => new Promise<WriteResult>(res => { srv.saved = res })),
    } as unknown as AppClient
    const qc = qcNew()
    qc.setQueryData(ITEMS_KEY, srv.items, { updatedAt: 100 })
    function Harness() {
      const r = useItems(client)
      const actions = useActions(client, () => {})
      return (
        <>
          <button type="button" onClick={() => { void actions.patch('a1', { note: '回弹 新备注' }, '修改备注') }}>保存备注</button>
          <FindView client={client} items={r.data ?? []} stamp={r.dataUpdatedAt} query="回弹" domain="work"
            onDomain={() => {}} selectedId={null} pendingIds={new Set()}
            onSelect={() => {}} onNavigate={() => {}} onToggle={() => {}} onMenu={() => {}} />
        </>
      )
    }
    render(<QueryClientProvider client={qc}><Harness /></QueryClientProvider>)
    await waitFor(() => expect(snipTexts()).toEqual(['回弹 旧备注']))

    /* 保存在途：先挂住重查。乐观值已进缓存，但 updatedAtMs 仍是 1 */
    srv.hold = true
    fireEvent.click(screen.getByRole('button', { name: '保存备注' }))
    await waitFor(() => expect(qc.getQueryData<Item[]>(ITEMS_KEY)?.[0]?.note).toBe('回弹 新备注'))
    await waitFor(() => expect(srv.saved).toBeDefined())
    await waitFor(() => expect(busy()).toBe('true'))
    expect(hitTexts()).toEqual(['事项标题'])
    expect(snipTexts()).toEqual([])
    expect(body()).not.toContain('回弹 旧备注')

    /* 写入回包：服务端版本抬到 2。挂起的重查仍是旧数据，回来之前不得上屏旧备注 */
    const saved = { ...srv.items[0]!, note: '回弹 新备注', updatedAtMs: 2 }
    srv.items = [saved]
    await act(async () => { srv.saved!({ item: saved, revision: 2 }) })
    await waitFor(() => expect(qc.getQueryData<Item[]>(ITEMS_KEY)?.[0]?.updatedAtMs).toBe(2))
    expect(snipTexts()).toEqual([])
    expect(body()).not.toContain('回弹 旧备注')

    /* 挂起的旧查询回来；随后的追赶查询回来：片段以新备注为准 */
    srv.hold = false
    await act(async () => { srv.releases.forEach(r => r()); srv.releases.length = 0 })
    expect(body()).not.toContain('回弹 旧备注')
    await waitFor(() => expect(snipTexts()).toEqual(['回弹 新备注']))
    expect(busy()).toBeNull()
  })

  test('产品慢速 transport（createMockTransport net:slow + createClient）：保存备注在途不显示旧句，回包后显示新备注', async () => {
    const client = createClient(createMockTransport({ scenario: 'normal', net: 'slow', today }))
    const qc = qcNew()
    let saving: Promise<boolean> | undefined
    function Harness() {
      const r = useItems(client)
      const actions = useActions(client, () => {})
      const first = r.data?.[0]
      return (
        <>
          <button type="button" onClick={() => { if (first) saving = actions.patch(first.id, { note: '明日新备注' }, '修改备注') }}>保存备注</button>
          <FindView client={client} items={r.data ?? []} stamp={r.dataUpdatedAt} query="明日" domain="work"
            onDomain={() => {}} selectedId={null} pendingIds={new Set()}
            onSelect={() => {}} onNavigate={() => {}} onToggle={() => {}} onMenu={() => {}} />
        </>
      )
    }
    render(<QueryClientProvider client={qc}><Harness /></QueryClientProvider>)
    await waitFor(() => {
      expect(snipTexts()).toEqual(['已口头通知架子班，明日复查。'])
      expect(busy()).toBeNull()
    }, { timeout: 3000 })

    fireEvent.click(screen.getByRole('button', { name: '保存备注' }))
    await waitFor(() => expect(qc.getQueryData<Item[]>(ITEMS_KEY)?.[0]?.note).toBe('明日新备注'))
    /* 慢 300ms：乐观值已在缓存里，写入和重查都还没回来 */
    await waitFor(() => expect(busy()).toBe('true'))
    expect(body()).not.toContain('已口头通知架子班，明日复查。')
    expect(snipTexts()).toEqual([])

    await act(async () => { await saving })
    /* 写入回包后，内容与当前一致的新备注片段可以先于 busy 出现；busy 要等当前版本的结果回来才去掉 */
    await waitFor(() => expect(busy()).toBeNull(), { timeout: 3000 })
    expect(snipTexts()).toEqual(['明日新备注', '备注改为 明日新备注'])
    expect(body()).not.toContain('已口头通知架子班，明日复查。')
  })

  test('同 ID、版本戳相同、正文不同（mock 跨场景，R02）：过期期间不显示旧场景的备注片段', async () => {
    const a = seed('normal')[0]!
    /* 种子版本戳已不再由固定 EPOCH 对齐，这里显式对齐，钉住 R02 的条件：同 ID、同戳、正文不同 */
    const b: Item = { ...seed('longtext')[0]!, updatedAtMs: a.updatedAtMs }
    expect(b.id).toBe(a.id)
    expect(b.note).not.toBe(a.note)
    const cur = { items: [a] as Item[] }
    const { srv, client } = fakeServer(p => searchItemList(cur.items, p, today()))
    const qc = qcNew()
    const { rerender } = render(ui(qc, client, 1, '明日', cur.items))
    await waitFor(() => expect(snipTexts()).toEqual([a.note]))

    srv.hold = true
    cur.items = [b]
    rerender(ui(qc, client, 2, '明日', cur.items))
    /* 标题已是当前场景的；旧场景的备注句不得上屏 */
    expect(hitTexts()).toEqual([b.text])
    expect(snipTexts()).toEqual([])
    expect(body()).not.toContain(a.note!)
    expect(busy()).toBe('true')

    await releaseAll(srv)
    await waitFor(() => expect(busy()).toBeNull())
    expect(body()).not.toContain(a.note!)
  })

  test('内容没变（别的事项变了、戳跟着变）：过期期间未变事项的片段照常显示，全程不闪', async () => {
    const x = it('i1', 1, '事项甲', { note: '回弹 甲备注' })
    const y = it('i2', 1, '事项乙', { note: '回弹 乙备注' })
    const cur = { items: [x, y] as Item[] }
    const { srv, client } = fakeServer(p => searchItemList(cur.items, p, today()))
    const qc = qcNew()
    const { rerender } = render(ui(qc, client, 1, '回弹', cur.items))
    await waitFor(() => expect(snipTexts()).toEqual(['回弹 甲备注', '回弹 乙备注']))

    /* 只有 y 改了（戳抬到 2）。x 的内容与戳都没动，它的片段在整个过期窗口里不能消失 */
    const seen: string[][] = []
    const observer = new MutationObserver(() => seen.push(snipTexts()))
    observer.observe(document.body, { childList: true, subtree: true, characterData: true })
    srv.hold = true
    cur.items = [x, it('i2', 2, '事项乙改标题', { note: '回弹 乙备注' })]
    rerender(ui(qc, client, 2, '回弹', cur.items))
    expect(busy()).toBe('true')
    expect(hitTexts()).toEqual(['事项甲', '事项乙改标题'])
    expect(snipTexts()).toEqual(['回弹 甲备注'])

    await releaseAll(srv)
    await waitFor(() => expect(busy()).toBeNull())
    expect(snipTexts()).toEqual(['回弹 甲备注', '回弹 乙备注'])
    observer.disconnect()
    expect(seen.length).toBeGreaterThan(0)
    expect(seen.every(s => s.includes('回弹 甲备注'))).toBe(true)
  })
})
