// r3：迁入复验顺序、故障 F1–F7、同版本 H1/H2 和遗留显示 G1/G2 探针。
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, test, vi } from 'vitest'
import type { AppClient } from '@core/client.ts'
import type { SearchHit, SearchResult } from '@core/types.ts'
import type { Item } from '../src/types'
import { FindView } from '../src/components/FindView'

const mode = vi.hoisted(() => ({ remote: false }))
vi.mock('../src/lib/http-transport', async original => ({ ...await original<object>(), isRemotePage: () => mode.remote }))
const clients: QueryClient[] = []
afterEach(() => { clients.forEach(q => q.clear()); clients.length = 0; mode.remote = false })
const item = (v: number, q = '回弹'): Item => ({ id: 'same', text: `${q} 版本${v}`, type: 'WORK_TASK', status: 'OPEN', domain: 'work', businessDate: '2026-09-30', createdBy: 'pc', createdAtMs: 1, updatedAtMs: v, statusUpdatedAtMs: 1, photos: [], tags: [] } as Item)
const out = (v: number, q: string): SearchResult => ({ hits: [{ item: item(v, q), field: 'title', snippet: `${q} 版本${v}` } as SearchHit], otherCount: 0 })
const shown = () => document.querySelector('.hit')?.textContent ?? ''
const settle = () => act(async () => { await new Promise(r => setTimeout(r, 50)) })
function setup() {
  const state = { version: 1, held: false, fail: false, empty: false, calls: [] as { q: string; v: number }[], releases: [] as (() => void)[] }
  const request = vi.fn(async (_method: string, p: { q: string }) => {
    const v = state.version; const fail = state.fail
    state.calls.push({ q: p.q, v })
    if (state.held) await new Promise<void>(r => state.releases.push(r))
    if (fail) throw new Error('一次性搜索故障')
    return state.empty ? { hits: [], otherCount: 0 } : out(v, p.q)
  })
  const client = { request } as unknown as AppClient
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } }); clients.push(qc)
  /* items 缺省给版本 1 的事项本身：修复 A 起，过期结果按 items 重取事项本体——
     空池等于「事项已删」，命中会丢；池里有它才是这些用例想演的「数据变了但事项还在」。 */
  const ui = (stamp: number, q = '回弹', items: Item[] = [item(1)]) => <QueryClientProvider client={qc}><FindView client={client} items={items} stamp={stamp} query={q} domain="work" onDomain={() => {}} selectedId={null} pendingIds={new Set()} onSelect={() => {}} onNavigate={() => {}} onToggle={() => {}} onMenu={() => {}} /></QueryClientProvider>
  return { state, qc, ui, request }
}

const entries = (qc: QueryClient) => qc.getQueryCache().findAll({ queryKey: ['items.search'] })
const record = (name: string, state: ReturnType<typeof setup>['state'], qc: QueryClient) => console.log('[失败界面]', JSON.stringify({ name, calls: state.calls, shown: shown(), body: document.body.textContent, queries: entries(qc).map(e => ({key:e.queryKey,status:e.state.status,fetchStatus:e.state.fetchStatus,data:e.state.data})) }))

test('在途期间连续版本2→3→4→5：保留旧结果，最终追到5，只查已发出的2和最新5', async () => {
  const { state, ui, qc } = setup(); const view = render(ui(1))
  await waitFor(() => expect(shown()).toContain('版本1'))
  state.version = 2; state.held = true; view.rerender(ui(2))
  await waitFor(() => expect(state.calls).toHaveLength(2))
  for (const v of [3, 4, 5]) { state.version = v; view.rerender(ui(v)); expect(shown()).toContain('版本1') }
  state.held = false; await act(async () => { state.releases.shift()!() })
  await waitFor(() => expect(shown()).toContain('版本5')); await settle()
  expect(state.calls).toEqual([{ q: '回弹', v: 1 }, { q: '回弹', v: 2 }, { q: '回弹', v: 5 }])
  expect((qc.getQueryCache().findAll({ queryKey: ['items.search'] })[0]!.state.data as { stamp: number }).stamp).toBe(5)
})

test('换词占位期间连续版本变化：占位不闪空，完成后追到最新版本4', async () => {
  const { state, ui } = setup(); const view = render(ui(1))
  await waitFor(() => expect(shown()).toContain('回弹 版本1'))
  state.held = true; view.rerender(ui(1, '钢筋'))
  await waitFor(() => expect(state.calls).toHaveLength(2))
  for (const v of [2, 3, 4]) { state.version = v; view.rerender(ui(v, '钢筋')); expect(shown()).toContain('回弹 版本1') }
  state.held = false; await act(async () => { state.releases.shift()!() })
  await waitFor(() => expect(shown()).toContain('钢筋 版本4')); await settle()
  expect(state.calls).toEqual([{ q: '回弹', v: 1 }, { q: '钢筋', v: 1 }, { q: '钢筋', v: 4 }])
})

test('切回仍在途的旧词并同次换版本：不重启旧请求，完成后追最新', async () => {
  const { state, ui } = setup(); const view = render(ui(1))
  await waitFor(() => expect(shown()).toContain('版本1'))
  state.version = 2; state.held = true; view.rerender(ui(2))
  await waitFor(() => expect(state.calls).toHaveLength(2))
  state.held = false; view.rerender(ui(2, '钢筋'))
  await waitFor(() => expect(shown()).toContain('钢筋 版本2'))
  state.version = 3; view.rerender(ui(3))
  await act(async () => { state.releases.shift()!() })
  await waitFor(() => expect(shown()).toContain('回弹 版本3')); await settle()
  console.log('[切回在途旧词]', JSON.stringify(state.calls))
  expect(state.calls.filter(x => x.q === '回弹' && x.v === 3)).toHaveLength(1)
})

test('远程快速连续变化和切词：refetch 使用最新 items，最终缓存版本一致，无RPC', async () => {
  mode.remote = true
  const { ui, qc, request } = setup(); const view = render(ui(1, '回弹', [item(1)]))
  await waitFor(() => expect(shown()).toContain('版本1'))
  for (const v of [2, 3, 4, 5]) view.rerender(ui(v, '回弹', [item(v)]))
  await waitFor(() => expect(shown()).toContain('版本5')); await settle()
  expect(request).not.toHaveBeenCalled()
  const data = qc.getQueryCache().findAll({ queryKey: ['items.search'] })[0]!.state.data as { stamp: number; result: SearchResult }
  expect(data.stamp).toBe(5); expect(data.result.hits[0]!.item.text).toContain('版本5')
})

test('E1 · 故障后新版本已可成功：同词必须恢复到版本3（正确性要求）', async () => {
  const { state, ui, qc } = setup(); const view = render(ui(1))
  await waitFor(() => expect(shown()).toContain('版本1'))
  state.version = 2; state.fail = true; view.rerender(ui(2))
  await waitFor(() => expect(qc.getQueryCache().findAll({ queryKey: ['items.search'] }).at(-1)!.state.status).toBe('error'))
  state.version = 3; state.fail = false; view.rerender(ui(3)); await settle()
  console.log('[故障后版本变化]', JSON.stringify({ calls: state.calls, shown: shown(), cache: qc.getQueryCache().findAll({ queryKey: ['items.search'] }).at(-1)!.state.status, errorVisible: document.body.textContent?.includes('一次性搜索故障') }))
  await waitFor(() => expect(shown()).toContain('版本3'), { timeout: 350 })
})

test('E2 · 在途期间新版本变化、旧请求失败：必须查询可用的新版本3', async () => {
  const { state, ui, qc } = setup(); const view = render(ui(1))
  await waitFor(() => expect(shown()).toContain('版本1'))
  state.version = 2; state.fail = true; state.held = true; view.rerender(ui(2))
  await waitFor(() => expect(state.calls).toHaveLength(2))
  const failingQuery = qc.getQueryCache().findAll({ queryKey: ['items.search'] }).at(-1)!
  state.version = 3; state.fail = false; state.held = false; view.rerender(ui(3))
  await act(async () => { state.releases.shift()!() })
  await waitFor(() => expect(failingQuery.state.errorUpdateCount).toBeGreaterThan(0)); await settle()
  console.log('[在途失败且新版本可用]', JSON.stringify({ calls: state.calls, shown: shown() }))
  await waitFor(() => expect(shown()).toContain('版本3'), { timeout: 350 })
})

test('E3 · 占位数据期间版本变化、旧请求失败：必须查询可用的新词版本3', async () => {
  const { state, ui, qc } = setup(); const view = render(ui(1))
  await waitFor(() => expect(shown()).toContain('版本1'))
  state.version = 2; state.fail = true; state.held = true; view.rerender(ui(2, '钢筋'))
  await waitFor(() => expect(state.calls).toHaveLength(2))
  const failingQuery = qc.getQueryCache().findAll({ queryKey: ['items.search', '钢筋'] }).at(-1)!
  state.version = 3; state.fail = false; state.held = false; view.rerender(ui(3, '钢筋'))
  await act(async () => { state.releases.shift()!() })
  await waitFor(() => expect(failingQuery.state.errorUpdateCount).toBeGreaterThan(0)); await settle()
  console.log('[占位失败且新版本可用]', JSON.stringify({ calls: state.calls, shown: shown(), body: document.body.textContent }))
  await waitFor(() => expect(shown()).toContain('钢筋 版本3'), { timeout: 350 })
})

test('F1 初次失败且无缓存：同版本不重试；连续版本1、2、3均失败后版本4恢复', async () => {
  const {state,ui,qc}=setup();state.fail=true;const view=render(ui(1))
  await waitFor(()=>expect(entries(qc)[0]!.state.status).toBe('error'))
  for(let i=0;i<4;i++){view.rerender(ui(1));await settle()}
  expect(state.calls).toEqual([{q:'回弹',v:1}]);expect(shown()).toBe('')
  expect(document.body.textContent).toContain('搜索没有完成');expect(document.body.textContent).not.toContain('没有找到');record('初次失败',state,qc)
  for(const v of [2,3]){
    state.version=v;view.rerender(ui(v))
    await waitFor(()=>expect(entries(qc)[0]!.state.errorUpdateCount).toBe(v))
    await settle();expect(state.calls.filter(x=>x.v===v)).toHaveLength(1)
  }
  state.version=4;state.fail=false;view.rerender(ui(4))
  await waitFor(()=>expect(shown()).toContain('版本4'));await settle()
  expect(state.calls).toEqual([1,2,3,4].map(v=>({q:'回弹',v})))
})

test('F2 已有结果：版本2、3、4依次失败，各一次；保留旧结果无报错提示；版本5恢复',async()=>{
  const {state,ui,qc}=setup();const view=render(ui(1));await waitFor(()=>expect(shown()).toContain('版本1'))
  state.fail=true
  for(const v of [2,3,4]){
    state.version=v;view.rerender(ui(v))
    await waitFor(()=>expect(entries(qc)[0]!.state.errorUpdateCount).toBe(v-1));await settle()
    expect(shown()).toContain('版本1');expect(state.calls.filter(x=>x.v===v)).toHaveLength(1)
  }
  record('已有缓存刷新失败',state,qc)
  state.version=5;state.fail=false;view.rerender(ui(5));await waitFor(()=>expect(shown()).toContain('版本5'));await settle()
  expect(state.calls).toEqual([1,2,3,4,5].map(v=>({q:'回弹',v})))
})

test('F3 初始在途失败期间1→2→3→4→5：失败后只补最新5并成功',async()=>{
  const {state,ui}=setup();state.fail=true;state.held=true;const view=render(ui(1))
  await waitFor(()=>expect(state.calls).toHaveLength(1))
  for(const v of [2,3,4,5]){state.version=v;view.rerender(ui(v))}
  state.fail=false;state.held=false;await act(async()=>{state.releases.shift()!()})
  await waitFor(()=>expect(shown()).toContain('版本5'));await settle()
  expect(state.calls).toEqual([{q:'回弹',v:1},{q:'回弹',v:5}])
})

test('F4 占位后失败且同版本不再变：旧占位消失，显示没有命中；下一版本恢复',async()=>{
  const {state,ui,qc}=setup();const view=render(ui(1));await waitFor(()=>expect(shown()).toContain('回弹 版本1'))
  state.version=2;state.fail=true;state.held=true;view.rerender(ui(2,'钢筋'))
  await waitFor(()=>expect(state.calls).toHaveLength(2));expect(shown()).toContain('回弹 版本1')
  state.held=false;await act(async()=>{state.releases.shift()!()})
  await waitFor(()=>expect(entries(qc).find(e=>e.queryKey[1]==='钢筋')!.state.status).toBe('error'));await settle()
  expect(shown()).toBe('');expect(document.body.textContent).toContain('搜索没有完成');expect(document.body.textContent).not.toContain('没有找到');record('换词占位失败',state,qc)
  expect(state.calls).toHaveLength(2)
  state.version=3;state.fail=false;view.rerender(ui(3,'钢筋'));await waitFor(()=>expect(shown()).toContain('钢筋 版本3'))
})

test('F5 用户切走再切回同一失败词同版本：重查一次，随后保持一次',async()=>{
  const {state,ui,qc}=setup();state.fail=true;const view=render(ui(1))
  await waitFor(()=>expect(entries(qc)[0]!.state.status).toBe('error'));await settle()
  state.fail=false;view.rerender(ui(1,'钢筋'));await waitFor(()=>expect(shown()).toContain('钢筋 版本1'))
  state.fail=true;view.rerender(ui(1));await waitFor(()=>expect(entries(qc)[0]!.state.errorUpdateCount).toBe(2));await settle()
  expect(state.calls).toEqual([{q:'回弹',v:1},{q:'钢筋',v:1},{q:'回弹',v:1}])
})

test('F6 旧词A2在途，先查B3，再切回A3：A2成功结束后必须补A3',async()=>{
  const {state,ui,qc}=setup();const view=render(ui(1));await waitFor(()=>expect(shown()).toContain('回弹 版本1'))
  state.version=2;state.held=true;view.rerender(ui(2));await waitFor(()=>expect(state.calls).toHaveLength(2))
  state.version=3;state.held=false;view.rerender(ui(3,'钢筋'));await waitFor(()=>expect(shown()).toContain('钢筋 版本3'))
  view.rerender(ui(3));await act(async()=>{state.releases.shift()!()});await settle()
  console.log('[跨词在途成功]',JSON.stringify({calls:state.calls,shown:shown(),data:entries(qc)[0]!.state.data}))
  await waitFor(()=>expect(shown()).toContain('回弹 版本3'),{timeout:500})
  expect(state.calls.filter(x=>x.q==='回弹'&&x.v===3)).toHaveLength(1)
})

test('F7 旧词A2在途将失败，先查B3，再切回A3：A2失败结束后必须补A3',async()=>{
  const {state,ui,qc}=setup();const view=render(ui(1));await waitFor(()=>expect(shown()).toContain('回弹 版本1'))
  state.version=2;state.fail=true;state.held=true;view.rerender(ui(2));await waitFor(()=>expect(state.calls).toHaveLength(2))
  state.version=3;state.fail=false;state.held=false;view.rerender(ui(3,'钢筋'));await waitFor(()=>expect(shown()).toContain('钢筋 版本3'))
  view.rerender(ui(3));await act(async()=>{state.releases.shift()!()});await settle()
  console.log('[跨词在途失败]',JSON.stringify({calls:state.calls,shown:shown(),data:entries(qc)[0]!.state.data}))
  await waitFor(()=>expect(shown()).toContain('回弹 版本3'),{timeout:500})
  expect(state.calls.filter(x=>x.q==='回弹'&&x.v===3)).toHaveLength(1)
})

test('H1 本地成功同版本：重复渲染、卸载重开、切词后切回均只查一次',async()=>{
  const {state,ui}=setup();const first=render(ui(1));await waitFor(()=>expect(shown()).toContain('回弹 版本1'))
  for(let i=0;i<4;i++){first.rerender(ui(1));await settle()}
  first.unmount();const second=render(ui(1));await waitFor(()=>expect(shown()).toContain('回弹 版本1'));await settle()
  expect(state.calls).toEqual([{q:'回弹',v:1}])
  second.rerender(ui(1,'钢筋'));await waitFor(()=>expect(shown()).toContain('钢筋 版本1'))
  second.rerender(ui(1));await waitFor(()=>expect(shown()).toContain('回弹 版本1'));await settle()
  expect(state.calls).toEqual([{q:'回弹',v:1},{q:'钢筋',v:1}])
})
test('H2 远程成功同版本：重复渲染、卸载重开、切词后切回均只计算一次，无RPC',async()=>{
  mode.remote=true;const {request,ui,qc}=setup();const first=render(ui(1,'回弹',[item(1)]));await waitFor(()=>expect(shown()).toContain('回弹 版本1'))
  for(let i=0;i<4;i++){first.rerender(ui(1,'回弹',[item(1)]));await settle()}
  first.unmount();const second=render(ui(1,'回弹',[item(1)]));await waitFor(()=>expect(shown()).toContain('回弹 版本1'));await settle()
  expect(qc.getQueryCache().findAll({queryKey:['items.search','回弹']})[0]!.state.dataUpdateCount).toBe(1)
  second.rerender(ui(1,'钢筋',[item(1,'钢筋')]))
  await waitFor(()=>expect(shown()).toContain('钢筋 版本1'))
  second.rerender(ui(1,'回弹',[item(1)]));await waitFor(()=>expect(shown()).toContain('回弹 版本1'));await settle()
  expect(qc.getQueryCache().findAll({queryKey:['items.search','回弹']})[0]!.state.dataUpdateCount).toBe(1)
  expect(request).not.toHaveBeenCalled()
})

test('G1 初次查询失败：无命中行，显示「搜索没有完成」和重试，不显示没有找到，不露出故障原文',async()=>{
  const {state,ui,qc}=setup();state.fail=true;render(ui(1))
  await waitFor(()=>expect(qc.getQueryCache().findAll({queryKey:['items.search']}).at(-1)!.state.status).toBe('error'));await settle()
  expect(shown()).toBe('');expect(document.body.textContent).toContain('搜索没有完成');expect(document.body.textContent).not.toContain('没有找到')
  expect(screen.getByRole('button',{name:'重试'})).toBeTruthy()
  expect(document.body.textContent).not.toContain('一次性搜索故障')
  console.log('[G1]',JSON.stringify({calls:state.calls,body:document.body.textContent}))
})
test('G2 换词请求失败：旧占位消失，显示「搜索没有完成」和重试，不显示没有找到，不露出故障原文',async()=>{
  const {state,ui,qc}=setup();const view=render(ui(1));await waitFor(()=>expect(shown()).toContain('回弹 版本1'))
  state.fail=true;state.held=true;view.rerender(ui(1,'钢筋'));await waitFor(()=>expect(state.calls).toHaveLength(2))
  expect(shown()).toContain('回弹 版本1');state.held=false;await act(async()=>{state.releases.shift()!()})
  await waitFor(()=>expect(qc.getQueryCache().findAll({queryKey:['items.search','钢筋']}).at(-1)!.state.status).toBe('error'));await settle()
  expect(shown()).toBe('');expect(document.body.textContent).toContain('搜索没有完成');expect(document.body.textContent).not.toContain('没有找到')
  expect(screen.getByRole('button',{name:'重试'})).toBeTruthy()
  expect(document.body.textContent).not.toContain('一次性搜索故障')
  console.log('[G2]',JSON.stringify({calls:state.calls,body:document.body.textContent}))
})

test('G3 正常无结果：仍是「没有找到」和完整提示，不出现出错文案和重试',async()=>{
  const {state,ui,qc}=setup();state.empty=true;render(ui(1))
  await waitFor(()=>expect(entries(qc)[0]!.state.status).toBe('success'));await settle()
  expect(document.body.textContent).toContain('没有找到「回弹」')
  expect(document.body.textContent).toContain('试试其他关键字，或打开「包括已完成」。')
  expect(document.body.textContent).not.toContain('搜索没有完成')
  expect(screen.queryByRole('button',{name:'重试'})).toBeNull()
})
test('G4 出错后点「重试」：只发 1 次请求，成功后显示命中，出错空态消失',async()=>{
  const {state,ui,qc}=setup();state.fail=true;render(ui(1))
  await waitFor(()=>expect(entries(qc)[0]!.state.status).toBe('error'));await settle()
  expect(state.calls).toHaveLength(1)
  state.fail=false;fireEvent.click(screen.getByRole('button',{name:'重试'}))
  await waitFor(()=>expect(shown()).toContain('回弹 版本1'));await settle()
  expect(state.calls).toEqual([{q:'回弹',v:1},{q:'回弹',v:1}])
  expect(document.body.textContent).not.toContain('搜索没有完成')
  expect(screen.queryByRole('button',{name:'重试'})).toBeNull()
})
test('G5 「重试」在途时禁用、不重复发请求；重试再失败仍是「搜索没有完成」',async()=>{
  const {state,ui,qc}=setup();state.fail=true;render(ui(1))
  await waitFor(()=>expect(entries(qc)[0]!.state.status).toBe('error'));await settle()
  state.held=true;fireEvent.click(screen.getByRole('button',{name:'重试'}))
  await waitFor(()=>expect(state.calls).toHaveLength(2))
  expect((screen.getByRole('button',{name:'重试'}) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(screen.getByRole('button',{name:'重试'}));await settle()
  expect(state.calls).toHaveLength(2)
  state.held=false;await act(async()=>{state.releases.shift()!()})
  await waitFor(()=>expect(entries(qc)[0]!.state.fetchStatus).toBe('idle'));await settle()
  expect(state.calls).toHaveLength(2)
  expect(document.body.textContent).toContain('搜索没有完成');expect(document.body.textContent).not.toContain('没有找到')
  expect((screen.getByRole('button',{name:'重试'}) as HTMLButtonElement).disabled).toBe(false)
})
test.each([false, true])('卸载并重开同版本在途词，旧请求失败=%s：不重复查询失败版本，下一版本仍可恢复', async fail => {
  const { state, ui, qc } = setup()
  state.held = true
  state.fail = fail
  const first = render(ui(1))
  await waitFor(() => expect(state.calls).toHaveLength(1))
  first.unmount()
  const second = render(ui(1))
  expect(state.calls).toHaveLength(1)
  state.held = false
  await act(async () => { state.releases.shift()!() })
  await waitFor(() => expect(entries(qc)[0]!.state.fetchStatus).toBe('idle'))
  await settle()
  expect(state.calls).toEqual([{ q: '回弹', v: 1 }])
  if (!fail) expect(shown()).toContain('回弹 版本1')
  state.fail = false
  state.version = 2
  second.rerender(ui(2))
  await waitFor(() => expect(shown()).toContain('回弹 版本2'))
  await settle()
  expect(state.calls).toEqual([{ q: '回弹', v: 1 }, { q: '回弹', v: 2 }])
})

test.each([false, true])('卸载期间在途词版本连续变化，重开后旧请求失败=%s：只补最新版本', async fail => {
  const { state, ui } = setup()
  const first = render(ui(1))
  await waitFor(() => expect(shown()).toContain('回弹 版本1'))
  state.version = 2
  state.held = true
  state.fail = fail
  first.rerender(ui(2))
  await waitFor(() => expect(state.calls).toHaveLength(2))
  first.unmount()
  state.version = 5
  state.held = false
  state.fail = false
  render(ui(5))
  expect(shown()).toContain('回弹 版本1')
  expect(state.calls).toHaveLength(2)
  await act(async () => { state.releases.shift()!() })
  await waitFor(() => expect(shown()).toContain('回弹 版本5'))
  await settle()
  expect(state.calls).toEqual([{ q: '回弹', v: 1 }, { q: '回弹', v: 2 }, { q: '回弹', v: 5 }])
})
