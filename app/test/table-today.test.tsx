/* 「今天」视图（1.6 · 段 2）：默认页、侧栏计数、四个池子、快捷筛选、组头动作、
 * 完成进度、问题行列、新建自动安排今天、table.today 偏好回落。 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { setToday } from '../src/lib/date'
import type { Item } from '../src/types'
import {
  DAY, cellOf, headerTexts, mountTable, openToolMenu, persisted, rowByTitle, rowTitles, tableRows,
  type TableHarness,
} from './table-harness'

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn()
})
afterEach(() => {
  setToday(null)
  delete window.api
})

const TODAY_PREFS = { page: 'all' as const, view: 'today' as const, domain: 'work' as const }

/** 主测试数据：四组各有内容，快捷筛选的五个数字都非零。 */
const SEEDS = [
  { text: '旧安排一条', plan: '2026-10-16' },
  { text: '今天安排一条', plan: DAY },
  { text: '今天截止一条', due: DAY },
  { text: '逾期一条', due: '2026-10-16' },
  { text: '今天新记一条' },
  { text: '做完了一条', status: 'DONE' as const, plan: DAY },
  { text: '高优先新记', priority: 'high' as const },
  { text: '问题一条', type: 'SITE_ISSUE' as const, severity: 'high' as const, category: '安全' as const },
  { text: '跟进中一条', status: 'FOLLOW_UP' as const },
]

const groups = () => [...document.querySelectorAll<HTMLElement>('.item-table tr.it-grp')]
const groupLabels = () => groups().map(g => g.querySelector('.it-gbtn')?.textContent?.trim())
const groupByLabel = (text: string): HTMLElement =>
  groups().find(g => g.textContent?.includes(text))!
const itemsNow = async (h: TableHarness): Promise<Item[]> => await h.transport.send('items.list', {}) as Item[]
const byText = async (h: TableHarness, text: string): Promise<Item> =>
  (await itemsNow(h)).find(i => i.text === text)!

function allCellRows(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('.item-table td[data-k="type"]')]
}

describe('默认页与侧栏（规格 1）', () => {
  test('打开闪记默认进「今天」；侧栏第一项带今天要做加逾期的数字', async () => {
    await mountTable({ prefs: {}, seeds: SEEDS })
    expect(document.querySelector('.tb .tb-title')).toHaveTextContent('今天')
    const ctx = within(document.querySelector<HTMLElement>('.side-ctx')!)
    const todayBtn = ctx.getByRole('button', { name: /^今天/ })
    expect(todayBtn).toHaveAttribute('aria-current', 'true')
    // 3 条「今天要做加逾期」：今天安排 1 + 今天截止 1 + 逾期 1；今天新记和已完成不在这里
    expect(todayBtn.querySelector('.n')?.textContent).toBe('3')
    expect(document.querySelector('.item-table')).toHaveAttribute('role', 'grid')
  })

  test('旧偏好 myday / 不认识的视图都落到「今天」', async () => {
    await mountTable({ prefs: { page: 'all', view: 'myday', domain: 'work' }, seeds: [{ text: '甲' }] })
    expect(document.querySelector('.tb .tb-title')).toHaveTextContent('今天')

    document.body.innerHTML = ''
    await mountTable({ prefs: { page: 'all', view: 'nope' as never, domain: 'work' }, seeds: [{ text: '甲' }] })
    expect(document.querySelector('.tb .tb-title')).toHaveTextContent('今天')
  })
})

describe('四组与列（规格 2、4）', () => {
  test('组序：之前安排 → 今天 → 今天新记 → 今天做完的；组内按截止升序、空值最后', async () => {
    await mountTable({ prefs: TODAY_PREFS, seeds: SEEDS })
    expect(groupLabels()).toEqual(['之前安排、还没做完1', '今天3', '今天新记4', '今天做完的1'])
    // 今天做完的默认收起
    expect(rowTitles()).not.toContain('做完了一条')
    expect(rowTitles()).toEqual([
      '旧安排一条',
      '逾期一条', '今天截止一条', '今天安排一条',
      '今天新记一条', '高优先新记', '问题一条', '跟进中一条',
    ])
  })

  test('默认列：类型、级别在列；标签默认隐藏；问题标题带三角', async () => {
    await mountTable({ prefs: TODAY_PREFS, seeds: SEEDS })
    expect(headerTexts()).toEqual(['', '标题', '类型', '状态', '工程', '截止', '级别', '步骤', '提醒', '备注'])
    expect(allCellRows().map(td => td.textContent)).toEqual([
      '待办', '待办', '待办', '待办', '待办', '待办', '问题 · 安全', '待办',
    ])
    expect(rowByTitle('问题一条').querySelector('.it-wi')).toHaveClass('hi')
    expect(rowByTitle('今天新记一条').querySelector('.it-wi')).toBeNull()
  })

  test('完成进度：已完成 1/9 + 细进度条', async () => {
    await mountTable({ prefs: TODAY_PREFS, seeds: SEEDS })
    const prog = document.querySelector<HTMLElement>('.it-prog')!
    expect(prog.textContent).toContain('已完成 1/9')
    const bar = prog.querySelector<HTMLElement>('.it-bar i')!
    expect(parseFloat(bar.style.width)).toBeCloseTo(100 / 9, 3)
  })
})

describe('快捷筛选（规格 3）', () => {
  test('五个筛选各带数字；逾期数字赭红；点选只留对应行', async () => {
    await mountTable({ prefs: TODAY_PREFS, seeds: SEEDS })
    const chip = (label: string) =>
      [...document.querySelectorAll<HTMLButtonElement>('.it-qf button')]
        .find(b => b.textContent?.startsWith(label))!
    expect(chip('全部').textContent).toContain('8')
    expect(chip('逾期').textContent).toContain('1')
    expect(chip('今天截止').textContent).toContain('1')
    expect(chip('跟进中').textContent).toContain('1')
    expect(chip('高优先·严重').textContent).toContain('2')
    expect(chip('逾期').querySelector('b.over')).toBeTruthy()
    expect(chip('全部').querySelector('b.over')).toBeNull()

    fireEvent.click(chip('逾期'))
    await waitFor(() => expect(rowTitles()).toEqual(['逾期一条']))
    // 计数不随筛选变化
    expect(chip('全部').textContent).toContain('8')

    fireEvent.click(chip('今天截止'))
    await waitFor(() => expect(rowTitles()).toEqual(['今天截止一条']))

    fireEvent.click(chip('跟进中'))
    await waitFor(() => expect(rowTitles()).toEqual(['跟进中一条']))

    fireEvent.click(chip('高优先·严重'))
    await waitFor(() => expect(rowTitles()).toEqual(['高优先新记', '问题一条']))

    fireEvent.click(chip('全部'))
    await waitFor(() => expect(rowTitles()).toContain('旧安排一条'))
  })
})

describe('组头动作（规格 4）', () => {
  test('「全部挪到今天」走 setPlanDate 把旧安排挪过来', async () => {
    const h = await mountTable({ prefs: TODAY_PREFS, seeds: [
      { text: '旧安排一条', plan: '2026-10-16' },
      { text: '今天一条', plan: DAY },
    ] })
    fireEvent.click(within(groupByLabel('之前安排')).getByRole('button', { name: '全部挪到今天' }))
    await waitFor(async () => expect((await byText(h, '旧安排一条')).myDayDate).toBe(DAY))
    await waitFor(() => expect(groupLabels()).toEqual(['今天2']))
  })

  test('「全部加到今天」把今天新记的安排日设为今天', async () => {
    const h = await mountTable({ prefs: TODAY_PREFS, seeds: [
      { text: '新记甲' },
      { text: '新记乙' },
    ] })
    expect(groupLabels()).toEqual(['今天0', '今天新记2'])
    fireEvent.click(within(groupByLabel('今天新记')).getByRole('button', { name: '全部加到今天' }))
    await waitFor(async () => expect((await byText(h, '新记甲')).myDayDate).toBe(DAY))
    await waitFor(async () => expect((await byText(h, '新记乙')).myDayDate).toBe(DAY))
    await waitFor(() => expect(groupLabels()).toEqual(['今天2']))
  })
})

describe('问题行（规格 5）', () => {
  test('类型、级别、已完成文案与严重度下拉；详情浮窗照常打开', async () => {
    const h = await mountTable({ prefs: TODAY_PREFS, seeds: [
      { text: '问题甲', type: 'SITE_ISSUE', severity: 'high', category: '质量', plan: DAY },
      { text: '待办乙', plan: DAY, priority: 'high' },
      { text: '闭环问题', type: 'SITE_ISSUE', status: 'DONE', plan: DAY },
    ] })
    expect(cellOf(rowByTitle('问题甲'), 'type').textContent).toBe('问题 · 质量')
    expect(cellOf(rowByTitle('问题甲'), 'level').textContent).toBe('严重度高')
    expect(cellOf(rowByTitle('问题甲'), 'level').querySelector('.it-sev')).toHaveClass('hi')
    expect(cellOf(rowByTitle('待办乙'), 'type').textContent).toBe('待办')
    expect(cellOf(rowByTitle('待办乙'), 'level').textContent).toContain('高')

    // 严重度下拉：选中即写回
    fireEvent.click(cellOf(rowByTitle('问题甲'), 'level'))
    const pop = await waitFor(() => document.querySelector<HTMLElement>('.popover.it-cell-pop')!)
    fireEvent.click(within(pop).getByRole('button', { name: /严重度低/ }))
    await waitFor(async () => expect((await byText(h, '问题甲')).severity).toBe('low'))
    await waitFor(() => expect(cellOf(rowByTitle('问题甲'), 'level').textContent).toBe('严重度低'))

    // 待办的级别格点一下就是优先级开关
    fireEvent.click(cellOf(rowByTitle('待办乙'), 'level'))
    await waitFor(async () => expect((await byText(h, '待办乙')).priority).toBe('normal'))

    // 详情浮窗：问题与待办同一份
    fireEvent.click(cellOf(rowByTitle('问题甲'), 'title').querySelector<HTMLElement>('.it-open')!)
    await waitFor(() => expect(document.querySelector('.detailpane')).toHaveTextContent('问题甲'))

    // 已完成问题的状态文案叫「已闭环」
    const doneGroup = groupByLabel('今天做完的')
    fireEvent.click(within(doneGroup).getByRole('button', { expanded: false }))
    await waitFor(() => expect(rowTitles()).toContain('闭环问题'))
    expect(cellOf(rowByTitle('闭环问题'), 'status').textContent).toBe('已闭环')
    void h
  })
})

describe('新建（规格 3）', () => {
  test('表格最后一行新建，安排日自动设为今天', async () => {
    const h = await mountTable({ prefs: TODAY_PREFS, seeds: [] })
    fireEvent.click(document.querySelector<HTMLElement>('.it-newline')!)
    const input = await screen.findByRole('textbox', { name: '新建待办' })
    fireEvent.change(input, { target: { value: '今天新建的' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(rowTitles()).toContain('今天新建的'))
    const created = await byText(h, '今天新建的')
    expect(created.myDayDate).toBe(DAY)
    // 有安排日 → 落在「今天」组，不是「今天新记」
    await waitFor(() => expect(groupLabels()).toEqual(['今天1']))
  })
})

describe('本机偏好 table.today（规格 6）', () => {
  test('列显示写进 table.today，不影响 table.WORK_TASK，重开后恢复', async () => {
    const h = await mountTable({ prefs: TODAY_PREFS, seeds: [{ text: '甲', plan: DAY }] })
    expect(headerTexts()).not.toContain('标签')
    const menu = await openToolMenu('列')
    fireEvent.click(within(menu).getByRole('button', { name: /标签/ }))
    await waitFor(() => expect(headerTexts()).toContain('标签'))
    await waitFor(() => expect(h.saves.some(s => s.table?.today?.hidden !== undefined
      && !s.table.today.hidden.includes('tags'))).toBe(true))
    expect(h.saves.some(s => s.table?.WORK_TASK !== undefined)).toBe(false)

    const prefs = persisted(h.saves)
    h.unmount()
    document.body.innerHTML = ''
    await mountTable({ prefs, seeds: [{ text: '甲', plan: DAY }] })
    expect(headerTexts()).toContain('标签')
  })

  test('prefs 桶只认 WORK_TASK / today：table.myday 被丢掉', async () => {
    const h = await mountTable({ prefs: { ...TODAY_PREFS, table: { myday: { hidden: [] } } as never }, seeds: [] })
    expect(document.querySelector('.item-table')).toBeTruthy()
    expect(tableRows()).toHaveLength(0)
    expect(h.saves.some(s => s.table?.myday !== undefined)).toBe(false)
  })
})
