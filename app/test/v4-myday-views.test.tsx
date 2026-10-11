import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import App from '../src/App'
import { setToday, today } from '../src/lib/date'
import { resolveNav, detailLayout } from '../src/lib/nav'
import { createMockTransport } from '../src/lib/mock-transport'
import type { UiPrefs } from '../src/lib/ui-prefs'
import type { Item } from '../src/types'

const DAY = '2026-10-02'
let prefs: UiPrefs
let writes: UiPrefs[]
let openMyDay: () => void
let focusItem: (id: string) => void
let quickAdd: () => void
let entries: Item[]

beforeEach(() => {
  setToday(DAY)
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(DAY + 'T12:00:00+08:00'))
  Element.prototype.scrollIntoView = () => {}; writes = []
})
afterEach(() => { cleanup(); delete window.api; setToday(null); vi.restoreAllMocks() })

async function mount(initial: UiPrefs = {}) {
  prefs = { page: 'myday', domain: 'work', ...initial }
  const transport = createMockTransport({ scenario: 'empty', net: 'instant', today })
  for (const entry of [
    { type: 'WORK_TASK', text: '今天安排', myDayDate: DAY, dueAt: DAY, priority: 'high' },
    { type: 'WORK_TASK', text: '未来安排', myDayDate: '2026-10-03', dueAt: '2026-10-09' },
    { type: 'WORK_TASK', text: '手机新记' },
    { type: 'SITE_ISSUE', text: '未安排的问题' },
    { type: 'WORK_NOTE', text: '今天的记录', businessDate: DAY },
    { type: 'WORK_TASK', text: '日常待办', domain: 'daily' },
  ]) {
    const created = await transport.send('items.create', entry) as { item: Item }
    if ('priority' in entry) await transport.send('items.patch', { id: created.item.id, priority: entry.priority })
    if (entry.domain === 'daily') await transport.send('items.setDomain', { id: created.item.id, domain: 'daily' })
  }
  const closed = await transport.send('items.create', { type: 'WORK_TASK', text: '已完成' }) as { item: Item }
  await transport.send('items.setStatus', { id: closed.item.id, status: 'DONE' })
  entries = await transport.send('items.list', {}) as Item[]
  window.api = {
    request: async (method, params) => {
      if (method === 'app.startupStatus') return { ok: true, value: { ok: true, code: 'READY', summary: '', dbPath: '', reportPath: '' } }
      if (method === 'app.getUiState') return { ok: true, value: { prefs: { ...prefs }, warning: null } }
      if (method === 'app.setUiState') { writes.push(params as UiPrefs); Object.assign(prefs, params); return { ok: true, value: {} } }
      try { return { ok: true, value: await transport.send(method, params) } }
      catch (error) { return { ok: false, code: 'ERR', message: String(error) } }
    },
    subscribe: cb => transport.onChange(cb),
    onFocusItem: cb => { focusItem = cb; return () => {} },
    onQuickAdd: cb => { quickAdd = cb; return () => {} },
    onOpenMyDay: cb => { openMyDay = cb; return () => {} },
  }
  const app = render(<App />)
  await waitFor(() => expect(document.querySelector('.app-shell')).toBeTruthy())
  await waitFor(() => expect(document.querySelector('.skeleton')).toBeNull())
  return app
}

const switcher = () => within(screen.getByRole('group', { name: '我的一天视图' }))
const quad = () => fireEvent.click(switcher().getByRole('button', { name: '四象限' }))
const list = () => fireEvent.click(switcher().getByRole('button', { name: '列表' }))
/* 1.4.4 B3：侧栏月历撤掉，换日改走日历页的日期数字 */
const goDay = (day: number) => {
  fireEvent.click(within(screen.getByRole('navigation', { name: '页面' })).getByRole('button', { name: '日历' }))
  fireEvent.click(screen.getByRole('button', { name: `在我的一天查看 10 月 ${day} 日` }))
}

test('侧栏依次为我的一天、全部事项、日历、统计、搜索；设置仍在底部', async () => {
  await mount()
  expect([...document.querySelectorAll('.side-nav button')].map(e => e.getAttribute('aria-label')))
    .toEqual(['我的一天', '全部事项', '日历', '统计', '搜索'])
  expect(within(document.querySelector('.side-foot') as HTMLElement).getByRole('button', { name: '设置' })).toBeTruthy()
  expect(document.querySelector('.side-nav [aria-label="四象限"]')).toBeNull()
})

test('分段切换始终在我的一天，列表保留新记/要做/记录，四象限列全部未完成且遵守归属', async () => {
  await mount()
  expect(switcher().getByRole('button', { name: '列表' })).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByRole('listbox', { name: '今天新记' })).toHaveTextContent('手机新记')
  expect(screen.getByRole('listbox', { name: '我的一天' })).toHaveTextContent('今天安排')
  expect(document.querySelector('.logs')).toHaveTextContent('今天的记录')
  switcher().getByRole('button', { name: '四象限' }).focus()
  quad()
  expect(switcher().getByRole('button', { name: '四象限' })).toHaveFocus()
  expect(document.querySelector('.app-shell')).toHaveClass('page-myday', 'view-quad')
  expect(document.querySelector('.tb-title')).toHaveTextContent('我的一天')
  expect(document.querySelector('.tb-sub')).toHaveTextContent('全部未完成 · 4 条')
  expect(document.querySelector('.tb-sub')).not.toHaveTextContent('周')
  expect(document.querySelectorAll('.qrow')).toHaveLength(4)
  expect(document.querySelector('.quad-view')).toHaveTextContent('未来安排')
  expect(document.querySelector('.quad-view')).toHaveTextContent('手机新记')
  expect(document.querySelector('.quad-view')).toHaveTextContent('未安排的问题')
  expect(document.querySelector('.quad-view')).not.toHaveTextContent('已完成')
  expect(document.querySelector('.quad-view')).not.toHaveTextContent('今天的记录')
  expect(document.querySelector('.side-nav [aria-current="page"]')).toHaveAttribute('aria-label', '我的一天')
  /* 1.4.4 B3：侧栏不再有月历和日志 */
  expect(document.querySelector('.side-ctx')).toBeNull()
  fireEvent.click(within(screen.getByRole('group', { name: '归属' })).getByRole('button', { name: '日常', exact: true }))
  await waitFor(() => expect(document.querySelectorAll('.qrow')).toHaveLength(1))
  expect(document.querySelector('.quad-view')).toHaveTextContent('日常待办')
  expect(document.querySelector('.quad-view')).not.toHaveTextContent('今天安排')
  expect(document.querySelector('.tb-sub')).toHaveTextContent('全部未完成 · 1 条')
  switcher().getByRole('button', { name: '列表' }).focus()
  list()
  expect(switcher().getByRole('button', { name: '列表' })).toHaveFocus()
  expect(document.querySelector('.listpane-myday')).toBeTruthy()
  expect(document.querySelector('.tb-sub')).toHaveTextContent('第 40 周')
})

test('安排明天、截止下周的待办不在今天列表，在四象限的不紧急格；到期仍在紧急格', async () => {
  await mount()
  expect(document.querySelector('.listpane-myday')).not.toHaveTextContent('未来安排')
  quad()
  expect(document.querySelector('.qc4.q4')).toHaveTextContent('未来安排')
  expect(document.querySelector('.qc4.q1')).toHaveTextContent('今天安排')
  const future = entries.find(e => e.text === '未来安排')!
  expect(future.myDayDate).toBe('2026-10-03')
  expect(future.dueAt).toBe('2026-10-09')
})

test('视图偏好保存并在重新挂载时恢复；离开页面再返回也保留', async () => {
  const app = await mount()
  quad()
  await waitFor(() => expect(writes.at(-1)).toMatchObject({ page: 'myday', mydayView: 'quad' }))
  fireEvent.click(screen.getByRole('button', { name: '全部事项', exact: true }))
  fireEvent.click(screen.getByRole('button', { name: '我的一天', exact: true }))
  expect(document.querySelector('.quad-view')).toBeTruthy()
  app.unmount()
  const restored = render(<App />)
  await waitFor(() => expect(document.querySelector('.quad-view')).toBeTruthy())
  expect(switcher().getByRole('button', { name: '四象限' })).toHaveAttribute('aria-pressed', 'true')
  list()
  await waitFor(() => expect(writes.at(-1)).toMatchObject({ page: 'myday', mydayView: 'list' }))
  restored.unmount()
  render(<App />)
  await waitFor(() => expect(document.querySelector('.listpane-myday')).toBeTruthy())
})

test('旧偏好 quad 迁移成我的一天四象限，并回写新偏好', async () => {
  expect(resolveNav({ page: 'quad', view: 'WORK_NOTE' })).toEqual({ page: 'myday', view: 'WORK_NOTE', mydayView: 'quad' })
  await mount({ page: 'quad', mydayView: 'list' } as UiPrefs)
  expect(document.querySelector('.quad-view')).toBeTruthy()
  await waitFor(() => expect(writes.at(-1)).toMatchObject({ page: 'myday', mydayView: 'quad' }))
})

/* 1.4.4 B3：原「点侧栏 month / journal 的日期」两个入口随侧栏月历、日志撤掉，
 * 改为日历页点日期数字（别的日子 / 今天两种） */
test.each([5, 2] as const)('四象限时从日历页点 10 月 %s 日会切列表并跳到该日；切回四象限不显示回到今天', async day => {
  await mount()
  quad()
  goDay(day)
  expect(document.querySelector('.listpane-myday')).toBeTruthy()
  expect(document.querySelector('.greet')).toHaveTextContent(`10月${day}日`)
  if (day === 5) expect(screen.getByRole('button', { name: '回到今天' })).toBeTruthy()
  else expect(screen.queryByRole('button', { name: '回到今天' })).toBeNull()
  await waitFor(() => expect(writes.at(-1)).toMatchObject({ mydayView: 'list' }))
  quad()
  expect(screen.queryByRole('button', { name: '回到今天' })).toBeNull()
  expect(document.querySelector('.tb-sub')).toHaveTextContent('全部未完成 · 4 条')
  expect(document.querySelector('.tb-sub')).not.toHaveTextContent('周')
})

test('四象限详情用 domItems 对账：完成后行离格，详情仍开着', async () => {
  await mount()
  quad()
  const task = entries.find(e => e.text === '今天安排')!
  const row = document.querySelector<HTMLElement>(`.qrow[data-item-id="${task.id}"]`)!
  fireEvent.click(row)
  await waitFor(() => expect(screen.getByLabelText('标题')).toHaveValue('今天安排'))
  fireEvent.click(within(row).getByRole('button', { name: '标记完成' }))
  await waitFor(() => expect(document.querySelector(`.qrow[data-item-id="${task.id}"]`)).toBeNull())
  expect(screen.getByLabelText('标题')).toHaveValue('今天安排')
})

test('现有汇总卡、条目提醒定位及快捷添加入口保持原目的地', async () => {
  await mount({ mydayView: 'quad' } as UiPrefs)
  act(() => openMyDay())
  expect(document.querySelector('.listpane-myday')).toBeTruthy()
  expect(document.querySelector('.greet')).toHaveTextContent('10月2日')
  quad()
  act(() => focusItem(entries.find(e => e.text === '未来安排')!.id))
  await waitFor(() => expect(document.querySelector('.app-shell')).toHaveClass('page-all'))
  expect(screen.getByLabelText('标题')).toHaveValue('未来安排')
  fireEvent.click(screen.getByRole('button', { name: '我的一天', exact: true }))
  act(() => quickAdd())
  expect(document.querySelector('.app-shell')).toHaveClass('page-all')
  await waitFor(() => expect(screen.getByRole('textbox', { name: '添加待办' })).toHaveFocus())
})

test('合并后四象限的详情宽度门槛保持 600px；列表仍是 420px', () => {
  expect(detailLayout(804, 'myday', true, 'quad')).toBe('drawer')
  expect(detailLayout(804, 'myday', true, 'list')).toBe('inline')
  expect(detailLayout(1200, 'myday', false, 'quad')).toBe('inline')
})
