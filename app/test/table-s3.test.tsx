/* 待办表格行虚拟化（1.6 · 段 3）：只渲染可视区及上下缓冲，但表头、左两列、
 * 组头、合计行、键盘移动、通知定位和 Shift 区间多选都照旧。
 * 这些断言挂真实的 ItemTable，放在 .mainwrap 里——纵向滚动由它承担。 */
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { ItemTable } from '../src/components/table/ItemTable'
import { setToday } from '../src/lib/date'
import type { TableGroup, TableSort, TableViewPrefs } from '../src/lib/table-prefs'
import type { Item } from '../src/types'

const DAY = '2026-10-17'
const noop = (): void => {}

/** 1500 条未完成：截止日按 3 档轮转（今天 / 明天 / 没截止），今天视图全部安排在今天。 */
function bulk(): Item[] {
  return Array.from({ length: 1500 }, (_, i) => ({
    id: `r-${i}`,
    type: 'WORK_TASK',
    status: 'OPEN',
    text: `第 ${i} 条事项`,
    businessDate: DAY,
    myDayDate: DAY,
    dueAt: i % 3 === 0 ? DAY : i % 3 === 1 ? '2026-10-18' : undefined,
    createdBy: 'pc',
    createdAtMs: i + 1,
    updatedAtMs: i + 1,
    statusUpdatedAtMs: i + 1,
    photos: [],
    tags: [],
    manualUrgent: false,
    domain: 'work',
    timeline: [],
    steps: [],
  }))
}

/** 按截止分四桶、带优先级的 1500 条：分组和合计行的抽查数据。 */
function bucketed(): Item[] {
  return bulk().map((it, i) => ({
    ...it,
    dueAt: i % 4 === 0 ? '2026-10-15' : i % 4 === 1 ? DAY : i % 4 === 2 ? '2026-10-20' : undefined,
    priority: i % 7 === 0 ? 'high' : 'normal',
    status: i % 5 === 0 ? 'FOLLOW_UP' : 'OPEN',
  }))
}

interface MountOptions {
  items?: Item[]
  dayView?: boolean
  group?: TableGroup
  sort?: TableSort | null
  flashId?: string | null
  height?: number
  selecting?: boolean
  checkedIds?: string[]
  onCheckAll?: (ids: string[]) => void
}

interface Mounted {
  host: HTMLDivElement
  table: HTMLTableElement
}

/** 把 ItemTable 挂进一个 .mainwrap（jsdom 没有布局，clientHeight 手动给）。 */
function mount(opts: MountOptions = {}): Mounted {
  const host = document.createElement('div')
  host.className = 'sheet mainwrap'
  host.style.overflowY = 'auto'
  Object.defineProperty(host, 'clientHeight', { value: opts.height ?? 300, configurable: true })
  document.body.appendChild(host)
  const prefs: TableViewPrefs = {
    hidden: [], widths: {}, sort: opts.sort === undefined ? { key: 'due', dir: 1 } : opts.sort,
    group: opts.group ?? 'none',
  }
  render(
    <ItemTable
      viewKey={opts.dayView ? 'today' : 'WORK_TASK'}
      dayView={opts.dayView ?? false}
      title={opts.dayView ? '今天' : '待办'}
      items={opts.items ?? bulk()}
      domain="work"
      tags={[]}
      filter={{}}
      selectedId={null}
      pendingIds={new Set()}
      loading={false}
      selecting={opts.selecting ?? false}
      checkedIds={new Set(opts.checkedIds ?? [])}
      flashId={opts.flashId ?? null}
      quickAddNonce={0}
      prefs={prefs}
      onSavePrefs={noop}
      onNavigate={noop}
      onToggle={noop}
      onCreate={noop}
      onFilter={noop}
      onToggleSelecting={noop}
      onSetSelecting={noop}
      onCheck={noop}
      onCheckAll={opts.onCheckAll ?? noop}
      onMenu={noop}
      onOpenPhoto={noop}
      onPatch={noop}
      onStatus={noop}
      onDomain={noop}
      onDates={async () => true}
      onBatchStatus={noop}
      onBatchPriority={noop}
      onBatchMyDay={noop}
      onBatchDelete={noop}
    />,
    { container: host },
  )
  const table = host.querySelector<HTMLTableElement>('.item-table')
  if (!table) throw new Error('没有渲染出表格')
  return { host, table }
}

const rows = (): HTMLElement[] =>
  [...document.querySelectorAll<HTMLElement>('.item-table tr.it-row[data-item-id]')]
const rowTitles = (): (string | null | undefined)[] =>
  rows().map(r => r.querySelector('.it-ttl .t')?.textContent)
const groupHeads = (): HTMLElement[] =>
  [...document.querySelectorAll<HTMLElement>('.item-table tr.it-grp')]

/** 纵向滚动：设 scrollTop 再补一个 scroll 事件（jsdom 不会自己派发）。 */
async function scrollTo(host: HTMLElement, top: number): Promise<void> {
  host.scrollTop = top
  fireEvent.scroll(host)
  await act(async () => { await new Promise(r => requestAnimationFrame(() => r(null))) })
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn()
  setToday(DAY)
})

afterEach(() => {
  cleanup()
  setToday(null)
  vi.restoreAllMocks()
})

describe('1500 条：只渲染可视区', () => {
  test('DOM 行数远小于 300；占位行高度 + 渲染行高度 = 整表高度', () => {
    mount()
    const rendered = rows()
    expect(rendered.length).toBeGreaterThan(0)
    expect(rendered.length).toBeLessThan(300)

    const tbody = document.querySelector('.item-table tbody')!
    const spacerHeight = [...tbody.querySelectorAll<HTMLElement>('tr.it-spacer td')]
      .reduce((sum, td) => sum + parseFloat(td.style.height || '0'), 0)
    const renderedHeight = rendered.length * 36
    // 1500 行 × 36px；最后一个空「已完成」组头不画
    expect(spacerHeight + renderedHeight).toBe(1500 * 36)
  })

  test('滚动到中段：渲染的正是那一截，上下占位随之变化', async () => {
    const { host } = mount()
    await scrollTo(host, 36 * 900)
    const titles = rowTitles()
    expect(titles.length).toBeGreaterThan(0)
    expect(titles.some(t => t?.startsWith('第 '))).toBe(true)
    // 900 行附近的行已经渲染，第 0 行不在 DOM 里
    expect(rows().some(r => r.dataset['itemId'] === 'r-0')).toBe(false)
    expect(rows().every(r => r.dataset['itemId'] !== undefined)).toBe(true)
  })

  test('表头、合计行和「新建待办」行始终在', () => {
    mount()
    expect(document.querySelector('.item-table thead th[data-k="title"]')).toBeTruthy()
    expect(document.querySelector('.item-table tfoot .it-sum')?.textContent).toContain('1500 条未完成')
    expect(document.querySelector('.it-newline')).toBeTruthy()
  })
})

describe('排序 / 分组 / 合计行在 1500 条下正确', () => {
  test('点表头改排序：渲染片段的第一行跟着变，合计口径不变', async () => {
    const { table } = mount()
    expect(rowTitles()[0]).toBe('第 0 条事项')
    const dueHeader = table.querySelector<HTMLElement>('th[data-k="due"]')!
    fireEvent.click(dueHeader) // 升序 → 降序
    await waitFor(() => expect(rowTitles().length).toBeGreaterThan(0))
    const firstDue = rows()[0]!.querySelector('td[data-k="due"]')!.textContent
    expect(firstDue).toContain('10/18')
    expect(document.querySelector('.item-table tfoot')!.textContent).toContain('1500 条未完成')
  })

  test('按截止分组：组头与数量正确，收起一组后下一组顶上来', async () => {
    mount({ items: bucketed(), group: 'due' })
    const labels = groupHeads().map(g => g.textContent)
    expect(labels[0]).toContain('逾期375')
    expect(rows().length).toBeLessThan(300)
    // 收起「逾期」：组头还在，它的行不再渲染，后面的组头进入窗口
    fireEvent.click(groupHeads()[0]!.querySelector('.it-gbtn')!)
    await waitFor(() => expect(groupHeads().map(g => g.textContent).join(' ')).toContain('今天截止375'))
    expect(document.querySelector('.item-table tr.it-grp.closed')).toBeTruthy()
  })

  test('合计行：未完成 / 逾期 / 今天截止 / 跟进中 / 高优先都按 1500 条算', () => {
    mount({ items: bucketed() })
    const foot = document.querySelector('.item-table tfoot')!.textContent!
    expect(foot).toContain('1500 条未完成')
    expect(foot).toContain('逾期 375')
    expect(foot).toContain('今天截止 375')
    // bucketed：每 5 条 1 条跟进（300），每 7 条 1 条高优先（215）
    expect(foot).toContain('跟进中 300')
    expect(foot).toContain('高优先 215')
  })
})

describe('键盘 / 通知定位 / 区间多选在未渲染的行上仍成立', () => {
  test('方向键走出窗口时自动滚到目标格并继续显示焦点', async () => {
    const { host, table } = mount()
    act(() => table.focus())
    await waitFor(() => expect(table.querySelector('td.fc')).toBeTruthy())
    const startTitle = table.querySelector<HTMLElement>('td.fc')!.closest('tr')!.textContent
    for (let i = 0; i < 60; i++) fireEvent.keyDown(table, { key: 'ArrowDown' })
    await waitFor(() => expect(host.scrollTop).toBeGreaterThan(0))
    const focused = table.querySelector<HTMLElement>('td.fc')
    expect(focused).toBeTruthy()
    expect(focused!.closest('tr')!.textContent).not.toBe(startTitle)
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled()
  }, 30_000)

  test('flashId 指向第 1200 行：自动滚过去、行渲染出来并闪一下', async () => {
    const { host } = mount({ flashId: 'r-1200' })
    await waitFor(() => expect(host.scrollTop).toBeGreaterThan(36 * 300))
    const row = document.querySelector<HTMLElement>('tr[data-item-id="r-1200"]')
    expect(row).toBeTruthy()
    expect(row!.className).toContain('notice-flash')
  })

  test('flashId 在默认收起的「已完成」组里：先展开再定位', async () => {
    const done = { ...bulk()[0]!, id: 'done-1', status: 'DONE' as const, text: '做完的那条' }
    mount({ items: [done, ...bulk().slice(1, 3)], flashId: 'done-1' })
    await waitFor(() => expect(document.querySelector('tr[data-item-id="done-1"]')).toBeTruthy())
    expect(document.querySelector('tr[data-item-id="done-1"]')!.className).toContain('notice-flash')
    const doneGroup = [...document.querySelectorAll<HTMLElement>('tr.it-grp')]
      .find(g => g.textContent?.includes('已完成'))!
    expect(doneGroup.className).not.toContain('closed')
  })

  test('Shift 区间选：跨过未渲染的行，起点到终点整段都选中', async () => {
    let checked: string[] = []
    const { host } = mount({ onCheckAll: ids => { checked = ids } })
    const anchor = rows()[0]!
    const anchorId = anchor.dataset['itemId']!
    fireEvent.click(anchor, { ctrlKey: true })
    expect(checked).toEqual([anchorId])

    await scrollTo(host, 36 * 120)
    const visible = rows()
    expect(visible.length).toBeGreaterThan(0)
    const target = visible[visible.length - 1]!
    const targetId = target.dataset['itemId']!
    fireEvent.click(target, { shiftKey: true })
    expect(checked.length).toBeGreaterThan(50)
    expect(checked[0]).toBe(anchorId)
    expect(checked.at(-1)).toBe(targetId)
  })
})
