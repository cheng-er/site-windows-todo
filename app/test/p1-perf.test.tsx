import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { QuadView } from '../src/components/QuadView'
import { ListPane } from '../src/components/ListPane'
import { RowMeta } from '../src/components/RowMeta'
import App from '../src/App'
import { createMockTransport } from '../src/lib/mock-transport'
import { setToday, today } from '../src/lib/date'
import type { Item } from '../src/types'

const h = vi.hoisted(() => ({ metaRender: vi.fn() }))
vi.mock('../src/components/RowMeta', async importOriginal => {
  const original = await importOriginal<typeof import('../src/components/RowMeta')>()
  return { ...original, RowMeta: (props: Parameters<typeof original.RowMeta>[0]) => {
    h.metaRender(props.rowContent)
    return <original.RowMeta {...props} />
  } }
})
const noop = () => {}
const base: Item = {
  id: 'a', type: 'WORK_TASK', status: 'OPEN', text: '事项 A', domain: 'work', businessDate: '2026-09-30',
  myDayDate: '2026-09-30', dueAt: '2026-09-30', createdBy: 'pc', createdAtMs: 1, updatedAtMs: 1,
  statusUpdatedAtMs: 1, photos: [], tags: [], timeline: [],
}
const items = [base, { ...base, id: 'b', text: '事项 B' }, { ...base, id: 'c', text: '事项 C' }]
const listProps = {
  view: 'all' as const, title: '全部事项', query: '', filter: {}, tags: [], selectedId: 'a',
  pendingIds: new Set<string>(), loading: false, selecting: false, checkedIds: new Set<string>(), quickAddNonce: 0,
  onSelect: noop, onNavigate: noop, onToggle: noop, onCreate: noop, onFilter: noop, onSaveFilter: noop,
  onToggleSelecting: noop, onSetSelecting: noop, onCheck: noop, onCheckAll: noop, onOpenPhoto: noop, onMenu: noop,
  onBatchStatus: noop, onBatchPriority: noop, onBatchMyDay: noop, onBatchDelete: noop, onBatchSaveTemplate: noop,
}
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-09-30T08:00:00+08:00'))
  setToday('2026-09-30')
  Element.prototype.scrollIntoView = vi.fn()
  h.metaRender.mockClear()
})
afterEach(() => {
  cleanup()
  delete window.api
  setToday(null)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})
const countC = () => h.metaRender.mock.calls.filter(([sig]) => String(sig).includes('事项 C')).length

describe('G-3 大列表约束', () => {
  test.each(['all', 'quad'] as const)('App 的 %s 内容切换选中项，未变化的第三行不重新渲染', async content => {
    const transport = createMockTransport({ scenario: 'normal', net: 'instant', today })
    const seeded: Item[] = []
    for (const row of items) {
      const result = await transport.send('items.create', { type: row.type, text: row.text, myDayDate: today() }) as { item: Item }
      seeded.push(result.item)
    }
    window.api = {
      request: async (method, params) => {
        if (method === 'app.startupStatus') return { ok: true, value: { ok: true, code: 'READY', summary: '', dbPath: '', reportPath: '' } }
        if (method === 'app.getUiState') return { ok: true, value: { prefs: { page: content === 'quad' ? 'myday' : 'all', mydayView: content === 'quad' ? 'quad' : 'list', view: 'all', domain: 'all' }, warning: null } }
        if (method === 'app.setUiState') return { ok: true, value: {} }
        try { return { ok: true, value: await transport.send(method, params) } }
        catch (e) { return { ok: false, code: 'ERR', message: String(e) } }
      },
      subscribe: cb => transport.onChange(cb),
    }
    let view: ReturnType<typeof render>
    await act(async () => { view = render(<App />) })
    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    const row = (i: number) => view!.container.querySelector<HTMLElement>(`[data-item-id="${seeded[i]!.id}"]`)!
    await act(async () => { fireEvent.click(row(0)) })
    const before = countC()
    await act(async () => { fireEvent.click(row(1)) })
    expect(row(1)).toHaveAttribute('aria-selected', 'true')
    expect(countC()).toBe(before)
  })

  test('四象限切换选中项，未变化的第三行不重新渲染', () => {
    const props = { items, domain: 'all' as const, selectedId: 'a', pendingIds: new Set<string>(),
      onSelect: noop, onNavigate: noop, onToggle: noop, onMenu: noop, onPriority: noop, onPlan: noop, toast: noop }
    const view = render(<QuadView {...props} />)
    const before = countC()
    view.rerender(<QuadView {...props} selectedId="b" />)
    expect(countC()).toBe(before)
    expect(view.container.querySelector('[data-item-id="b"]')).toHaveAttribute('aria-selected', 'true')
  })

  test('列表切换选中项，未变化的第三行不重新渲染', () => {
    const view = render(<ListPane {...listProps} items={items} />)
    const before = countC()
    view.rerender(<ListPane {...listProps} items={items} selectedId="b" />)
    expect(countC()).toBe(before)
  })

  test('1000 行仍保留完整 DOM 与游走 tabindex，End/Home 选中并滚动末行/首行', () => {
    const many = Array.from({ length: 1000 }, (_, i) => ({ ...base, id: `row-${i}`, createdAtMs: i }))
    const navigate = vi.fn()
    const view = render(<ListPane {...listProps} selectedId={null} items={many} onNavigate={navigate} />)
    const rows = [...view.container.querySelectorAll<HTMLElement>('[data-item-id]')]
    expect(rows).toHaveLength(1000)
    expect(rows.filter(row => row.tabIndex === 0)).toHaveLength(1)
    act(() => { rows[0]!.focus() })
    fireEvent.keyDown(rows[0]!, { key: 'End' })
    expect(document.activeElement).toBe(rows[999])
    expect(navigate).toHaveBeenLastCalledWith(rows[999]!.dataset.itemId)
    expect(Element.prototype.scrollIntoView).toHaveBeenLastCalledWith({ block: 'nearest' })
    expect(rows.filter(row => row.tabIndex === 0)).toHaveLength(1)
    fireEvent.keyDown(rows[999]!, { key: 'Home' })
    expect(document.activeElement).toBe(rows[0])
    expect(navigate).toHaveBeenLastCalledWith(rows[0]!.dataset.itemId)
  })

  test('屏外行不强制量宽；进入可见区才折叠小标，滚出后缩放不量，回来用新宽度展开', () => {
    let callback: IntersectionObserverCallback | undefined
    const targets = new Set<Element>()
    const io = { observe: (el: Element) => targets.add(el), unobserve: (el: Element) => targets.delete(el), disconnect: () => targets.clear() }
    vi.stubGlobal('IntersectionObserver', class { constructor(cb: IntersectionObserverCallback) { callback = cb } observe = io.observe; unobserve = io.unobserve; disconnect = io.disconnect })
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    let width = 260
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width)
    const widths = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(50)
    const view = render(<div className="row-line"><span className="row-title">长标题</span>
      <RowMeta segs={[{ key: 'due', label: '今天截止' }, { key: 'rm', label: '09:00' }, { key: 'dom', label: '工程' }]} rowContent="屏外行" />
    </div>)
    const row = view.container.querySelector('.row-line')!
    expect(widths).not.toHaveBeenCalled()
    expect(targets.has(row)).toBe(true)
    const intersect = (isIntersecting: boolean) => act(() => {
      callback!([{ target: row, isIntersecting } as IntersectionObserverEntry], io as unknown as IntersectionObserver)
    })
    intersect(true)
    expect(widths).toHaveBeenCalled()
    /* 1.4.4 B3：不再出「+N」——260 宽预算 260−117−12=131，露两段，被丢的「工程」进行尾 title */
    expect(view.container.querySelectorAll('.ms')).toHaveLength(2)
    expect(view.container.querySelector('.row-meta')).toHaveAttribute('title', '今天截止 · 09:00 · 工程')
    intersect(false)
    widths.mockClear()
    width = 800
    fireEvent(window, new Event('resize'))
    expect(widths).not.toHaveBeenCalled()
    intersect(true)
    expect(view.container.querySelector('.row-meta')).not.toHaveAttribute('title')
    expect(view.container.querySelectorAll('.ms')).toHaveLength(3)
    view.unmount()
    expect(targets.size).toBe(0)
  })
})
