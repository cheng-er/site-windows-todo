import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { setPlanDate } from '@core/domain/item.ts'
import App from '../src/App'
import { CalendarView } from '../src/components/CalendarView'
import { setToday, today } from '../src/lib/date'
import { createMockTransport } from '../src/lib/mock-transport'
import type { Item } from '../src/types'

const DAY = '2026-10-02'
const NOON = Date.parse(DAY + 'T12:00:00+08:00')
const item = (id: string, patch: Partial<Item> = {}): Item => ({
  id, type: 'WORK_TASK', status: 'OPEN', text: id, businessDate: DAY, createdBy: 'sj',
  createdAtMs: NOON, updatedAtMs: NOON, statusUpdatedAtMs: NOON,
  domain: 'work', photos: [], tags: [], steps: [], timeline: [], ...patch,
})
let stored: Item[]
let planWrites: { id: string; date: string }[]
let failPlan: boolean

beforeEach(() => {
  setToday(DAY)
  Element.prototype.scrollIntoView = () => {}
  stored = []
  planWrites = []
  failPlan = false
})
afterEach(() => { delete window.api; setToday(null) })

async function mount(data: Item[]) {
  stored = data
  const other = createMockTransport({ scenario: 'empty', net: 'instant', today })
  window.api = {
    request: async (method, params) => {
      if (method === 'app.startupStatus') return { ok: true, value: { ok: true, code: 'READY', summary: '', dbPath: '', reportPath: '' } }
      if (method === 'app.getUiState') return { ok: true, value: { prefs: { page: 'myday', domain: 'work' }, warning: null } }
      if (method === 'app.setUiState') return { ok: true, value: {} }
      if (method === 'items.list') return { ok: true, value: [...stored] }
      if (method === 'items.setPlanDate') {
        const args = params as { id: string; date: string }
        planWrites.push(args)
        if (failPlan) return { ok: false, code: 'INTERNAL', message: '测试安排日写入失败' }
        const before = stored.find(entry => entry.id === args.id)!
        const change = setPlanDate(before, args.date, { nowMs: NOON + 1, today: DAY })
        const next = { ...before, ...change.patch }
        stored = stored.map(entry => entry.id === args.id ? next : entry)
        return { ok: true, value: { item: next, revision: planWrites.length } }
      }
      try { return { ok: true, value: await other.send(method, params) } }
      catch (error) { return { ok: false, code: 'ERR', message: String(error) } }
    },
    subscribe: cb => other.onChange(cb),
    onFocusItem: () => () => {}, onQuickAdd: () => () => {},
  }
  render(<App />)
  await waitFor(() => expect(document.querySelector('.app-shell')).toBeTruthy())
  await waitFor(() => expect(document.querySelector('.skeleton')).toBeNull())
}

const newSection = (label = '今天新记') => screen.queryByRole('listbox', { name: label })
const todo = () => screen.getByRole('listbox', { name: '我的一天' })
const ids = (root: Element) => [...root.querySelectorAll<HTMLElement>('.row')].map(row => row.dataset.itemId)
const row = (id: string) => document.querySelector<HTMLElement>(`.row[data-item-id="${id}"]`)!
/* 1.4.4 B3：侧栏月历撤掉，换日改走日历页——点 10 月 n 日的日期数字回到我的一天并切到那天 */
const goDay = async (number: number) => {
  fireEvent.click(within(screen.getByRole('navigation', { name: '页面' })).getByRole('button', { name: '日历' }))
  fireEvent.click(await screen.findByRole('button', { name: `在我的一天查看 10 月 ${number} 日` }))
  await waitFor(() => expect(document.querySelector('.greet')).toHaveTextContent(`10月${number}日`))
}

test('新记逐项筛选：问题/待办、冻结业务日、未闭环、无安排日；截止日与来源不限', async () => {
  const nullPlan = item('null-plan')
  Object.assign(nullPlan, { myDayDate: null })
  await mount([
    item('task'), item('issue', { type: 'SITE_ISSUE' }), item('follow', { status: 'FOLLOW_UP' }),
    item('due', { dueAt: '2026-10-10' }), item('overdue', { dueAt: '2026-10-01' }),
    item('pc', { createdBy: 'pc' }), nullPlan, item('empty-plan', { myDayDate: '' }),
    item('note', { type: 'WORK_NOTE' }), item('done', { status: 'DONE' }),
    item('yesterday', { businessDate: '2026-10-01', createdAtMs: Date.parse('2026-10-01T12:00:00+08:00') }),
    item('tomorrow', { businessDate: '2026-10-03', createdAtMs: Date.parse('2026-10-03T12:00:00+08:00') }),
    item('planned-today', { myDayDate: DAY }), item('planned-other', { myDayDate: '2026-10-05' }),
  ])
  /* 1.4.4 B3：默认露 4 条，其余在「展开其余」后面 */
  expect(ids(newSection()!)).toEqual(['task', 'issue', 'follow', 'due'])
  fireEvent.click(screen.getByRole('button', { name: '展开其余 3 条' }))
  expect(ids(newSection()!)).toEqual(['task', 'issue', 'follow', 'due', 'pc', 'null-plan', 'empty-plan'])
  expect(ids(todo())).toEqual(['overdue', 'planned-today'])
  expect(document.querySelector('.logs')).toHaveTextContent('note')
  expect(screen.getByRole('heading', { name: /^今天新记\s*· 7/ })).toBeInTheDocument()
})

test('新记遵守工程、日常、全部归属；缺省归工程', async () => {
  await mount([item('work'), item('daily', { domain: 'daily' }), item('default', { domain: undefined })])
  expect(ids(newSection()!)).toEqual(['work', 'default'])
  const domains = within(screen.getByRole('group', { name: '归属' }))
  fireEvent.click(domains.getByRole('button', { name: /^日常/ }))
  await waitFor(() => expect(ids(newSection()!)).toEqual(['daily']))
  fireEvent.click(domains.getByRole('button', { name: '全部' }))
  await waitFor(() => expect(ids(newSection()!)).toEqual(['work', 'daily', 'default']))
})

test('加到今天复用安排日写入，即时从新记进入要做；不改截止日', async () => {
  await mount([item('mobile-task', { dueAt: '2026-10-10' })])
  expect(screen.queryByText('这一天没有安排')).toBeNull()
  fireEvent.click(within(row('mobile-task')).getByRole('button', { name: '加到今天' }))
  await waitFor(() => expect(ids(todo())).toEqual(['mobile-task']))
  expect(newSection()).toBeNull()
  await waitFor(() => expect(planWrites).toEqual([{ id: 'mobile-task', date: DAY }]))
  expect(stored[0].myDayDate).toBe(DAY)
  expect(stored[0].dueAt).toBe('2026-10-10')
})

test('都加到今天只写当前归属的新记条目，排除已有安排/闭环/记录', async () => {
  await mount([item('first'), item('second'), item('daily', { domain: 'daily' }),
    item('planned', { myDayDate: DAY }), item('done', { status: 'DONE' }), item('note', { type: 'WORK_NOTE' })])
  fireEvent.click(screen.getByRole('button', { name: '都加到今天', exact: true }))
  await waitFor(() => expect(newSection()).toBeNull())
  await waitFor(() => expect(planWrites).toEqual([{ id: 'first', date: DAY }, { id: 'second', date: DAY }]))
  expect(ids(todo())).toEqual(['first', 'second', 'planned'])
})

test('看过去的日子不列今天新记，也没有加到这天入口', async () => {
  await mount(['first', 'second'].map(id => item(id, { businessDate: '2026-10-01', createdAtMs: Date.parse('2026-10-01T12:00:00+08:00') })))
  expect(newSection()).toBeNull()
  await goDay(1)
  expect(newSection('这天新记')).toBeNull()
  expect(screen.queryByRole('button', { name: '加到这天' })).toBeNull()
  expect(planWrites).toEqual([])
})

test('新记按冻结业务日归属，不受上海创建时刻跨零点干扰', async () => {
  await mount([
    item('before-midnight', { businessDate: DAY, createdAtMs: Date.parse('2026-10-01T23:59:00+08:00') }),
    item('after-midnight', { businessDate: '2026-10-01', createdAtMs: Date.parse('2026-10-02T00:01:00+08:00') }),
  ])
  expect(ids(newSection()!)).toEqual(['before-midnight'])
  await goDay(1)
  expect(newSection('这天新记')).toBeNull()
  expect(ids(todo())).toEqual([])
})

test('空新记不渲染整节；原要做空状态保留', async () => {
  await mount([item('done', { status: 'DONE' })])
  expect(newSection()).toBeNull()
  expect(screen.queryByRole('heading', { name: /新记/ })).toBeNull()
  expect(screen.queryByRole('button', { name: '都加到今天' })).toBeNull()
  expect(screen.getByText('今天还没有安排')).toBeInTheDocument()
})

test('新记位于要做之后（1.4.4 B3），按创建时间排列；方向键顺序与屏幕相同', async () => {
  await mount([item('later', { createdAtMs: NOON + 1 }), item('earlier'),
    item('planned', { myDayDate: DAY }), item('carried', { myDayDate: '2026-10-01' })])
  expect(ids(newSection()!)).toEqual(['earlier', 'later'])
  const headings = [...document.querySelectorAll('.listpane-myday h2,.listpane-myday h4')].map(h => h.textContent)
  expect(headings[0]).toContain('之前安排、还没做完的')
  expect(headings[1]).toContain('要做')
  expect(headings[2]).toContain('今天新记')
  /* 新记不再是描边盒 */
  expect(newSection()!.closest('.new-grp')).toBeTruthy()
  expect(newSection()!.closest('.sticky')).toBeNull()
  expect([...document.querySelectorAll('.listpane-myday .row[tabindex="0"]')]).toHaveLength(1)
  act(() => row('planned').focus())
  fireEvent.keyDown(row('planned'), { key: 'ArrowDown' })
  expect(row('earlier')).toHaveFocus()
  fireEvent.keyDown(row('earlier'), { key: 'ArrowDown' })
  expect(row('later')).toHaveFocus()
  fireEvent.keyDown(row('later'), { key: 'ArrowUp' })
  expect(row('earlier')).toHaveFocus()
  fireEvent.keyDown(row('earlier'), { key: 'ArrowUp' })
  expect(row('planned')).toHaveFocus()
})

test('新记进入详情对账范围，打开和加入后详情不会被反手关闭', async () => {
  await mount([item('detail-task')])
  fireEvent.click(row('detail-task'))
  await waitFor(() => expect(screen.getByLabelText('标题')).toHaveValue('detail-task'))
  await act(async () => { await new Promise(resolve => requestAnimationFrame(resolve)) })
  expect(document.querySelector('.detailpane')).toBeTruthy()
  fireEvent.click(within(row('detail-task')).getByRole('button', { name: '加到今天' }))
  await waitFor(() => expect(ids(todo())).toEqual(['detail-task']))
  expect(screen.getByLabelText('标题')).toHaveValue('detail-task')
})

test('Shift 区间和全选覆盖新记与要做；页头及输入框不被行方向键劫持', async () => {
  await mount([item('first'), item('second'), item('planned', { myDayDate: DAY })])
  const input = screen.getByRole('textbox', { name: '添加待办' })
  act(() => input.focus())
  fireEvent.keyDown(input, { key: 'ArrowDown' })
  expect(input).toHaveFocus()
  const all = screen.getByRole('button', { name: '都加到今天', exact: true })
  act(() => all.focus())
  fireEvent.keyDown(all, { key: 'ArrowDown' })
  expect(all).toHaveFocus()
  /* 1.4.4 B3：屏幕顺序是 要做(planned) → 新记(first, second)，区间按屏幕顺序取 */
  fireEvent.click(row('planned'))
  fireEvent.click(row('second'), { shiftKey: true })
  expect([...document.querySelectorAll('.listpane-myday .row.checked')].map(el => (el as HTMLElement).dataset.itemId))
    .toEqual(['planned', 'first', 'second'])
  fireEvent.click(screen.getByRole('button', { name: '取消选择' }))
  fireEvent.click(screen.getByRole('button', { name: '全选本页 3 条' }))
  expect(document.querySelectorAll('.listpane-myday .row.checked')).toHaveLength(3)
})

test('改哪天做失败时回滚，新记保留且显示失败，不伪装成已加入', async () => {
  await mount([item('failure-task')])
  failPlan = true
  fireEvent.click(within(row('failure-task')).getByRole('button', { name: '加到今天' }))
  await screen.findByText('操作没有完成，请重试。')
  await waitFor(() => expect(ids(newSection()!)).toEqual(['failure-task']))
  expect(ids(todo())).toEqual([])
  expect(stored[0].myDayDate).toBeUndefined()
})

test('手机记录按 businessDate 进入记录和日历，而非创建日，不进入新记', async () => {
  const note = item('mobile-note', { type: 'WORK_NOTE', businessDate: '2026-10-01' })
  await mount([note])
  expect(document.querySelector('.logs')).toBeNull()
  expect(newSection()).toBeNull()
  await goDay(1)
  await waitFor(() => expect(document.querySelector('.logs')).toHaveTextContent('mobile-note'))
  const view = render(<CalendarView items={[note]} selectedId={null} onSelect={() => {}} />)
  const chip = within(view.container).getByRole('button', { name: 'mobile-note' })
  expect(chip.closest('.cd')?.querySelector('.dn')).toHaveTextContent('1')
})
