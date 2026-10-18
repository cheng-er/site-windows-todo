import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import App from '../src/App'
import { composeType } from '../src/lib/list-view'
import { createMockTransport } from '../src/lib/mock-transport'
import { today } from '../src/lib/date'

const NOW = Date.parse('2026-10-01T10:00:00+08:00')
let side: 'daily' | 'all' | 'work'
let quick: (() => void) | undefined
let calls: { method: string; params: unknown }[]

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  side = 'daily'; calls = []; quick = undefined
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
  Element.prototype.scrollIntoView = function () {}
  const transport = createMockTransport({ scenario: 'normal', net: 'instant', today })
  window.api = {
    request: async (method, params) => {
      calls.push({ method, params })
      if (method === 'app.getUiState') return { ok: true, value: { prefs: { domain: side, page: 'all', view: 'all' }, warning: null } }
      if (method === 'app.startupStatus') return { ok: true, value: { ok: true, code: 'READY', dbPath: '', reportPath: '' } }
      if (method === 'app.setUiState') return { ok: true, value: {} }
      try { return { ok: true, value: await transport.send(method, params) } }
      catch (e) { return { ok: false, code: 'ERR', message: String(e) } }
    },
    subscribe: cb => transport.onChange(cb),
    onQuickAdd: cb => { quick = cb; return () => { quick = undefined } },
  }
})

afterEach(async () => {
  cleanup()
  await act(async () => {})
  delete window.api
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const flush = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(0) }) }
const rail = (name: string) => within(screen.getByRole('navigation', { name: '页面' })).getByRole('button', { name })


test('DNI-9 主窗口日常索引、筛选、新建与快速新建均不能建问题', async () => {
  render(<App />); await flush()
  /* v4：索引并进侧栏 .side-ctx */
  const index = within(document.querySelector<HTMLElement>('.side-ctx')!)
  expect(index.queryByRole('button', { name: /^问题/ })).toBeNull()
  /* 空列表不显示「筛选」（B 批空态）：先造一条日常事项再开筛选面板 */
  await act(async () => { quick?.() }); await flush()
  const add = document.querySelector<HTMLInputElement>('.composer input')!
  expect(add).toBe(document.activeElement)
  fireEvent.change(add, { target: { value: '修理家里漏水' } })
  fireEvent.keyDown(add, { key: 'Enter' }); await flush()
  fireEvent.click(screen.getByRole('button', { name: '筛选' }))
  expect(screen.queryByRole('button', { name: '问题' })).toBeNull()
  fireEvent.keyDown(document.body, { key: 'Escape' })
  const create = calls.find(c => c.method === 'items.create')!
  expect(create.params).toMatchObject({ type: 'WORK_TASK', text: '修理家里漏水' })
})

test('DNI-10 日常详情、批量菜单、四象限与统计图表和表格均无问题入口', async () => {
  render(<App />); await flush()
  fireEvent.click(screen.getByText('买打印纸和墨盒')); await flush()
  expect(screen.getByRole('region', { name: '详情' })).not.toHaveTextContent('问题')
  fireEvent.click(screen.getByRole('button', { name: '收起详情' }))
  // 冻结业务日决定记录分组顺序；明确选择待办，不能假定第一行一定可改状态。
  const row = screen.getByText('买打印纸和墨盒').closest<HTMLElement>('[data-item-id]')!
  fireEvent.contextMenu(row, { clientX: 100, clientY: 100 })
  expect(screen.getByRole('menu')).not.toHaveTextContent('问题')
  fireEvent.keyDown(document.body, { key: 'Escape' })
  fireEvent.click(screen.getByRole('button', { name: '多选' }))
  fireEvent.click(row)
  fireEvent.click(screen.getByRole('button', { name: '改状态' }))
  expect(screen.getByRole('menu')).not.toHaveTextContent('问题')
  fireEvent.keyDown(document.body, { key: 'Escape' })
  fireEvent.click(rail('我的一天')); await flush()
  fireEvent.click(within(screen.getByRole('group', { name: '我的一天视图' })).getByRole('button', { name: '四象限' })); await flush()
  /* v4：页头 h1 进了标题栏带（.tb），这里钉四象限内容区本身没问题字样 */
  expect(document.querySelector('.qd')).not.toHaveTextContent('问题')
  fireEvent.click(rail('统计')); await flush()
  expect(screen.queryByText('问题按分类')).toBeNull()
  expect(screen.queryByText('问题按严重度')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '看表' }))
  expect(screen.queryByText('问题分类')).toBeNull()
})


test('主窗口日常类型归一与工程问题类型保留', () => {
  expect(composeType('SITE_ISSUE', 'daily')).toBe('WORK_TASK')
  expect(composeType('SITE_ISSUE', 'all')).toBe('SITE_ISSUE')
})
