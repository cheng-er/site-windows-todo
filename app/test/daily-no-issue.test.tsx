import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import CaptureApp from '../src/capture/CaptureApp'
import App from '../src/App'
import { EMPTY_STATE, recognize, restoreState, serializeState, retype, editRow } from '../src/capture/logic'
import { composeType } from '../src/lib/list-view'
import { createMockTransport } from '../src/lib/mock-transport'
import { today } from '../src/lib/date'

const NOW = Date.parse('2026-10-01T10:00:00+08:00')
const hint = '日常一边不记问题，要记问题请切到工程'
let side: 'daily' | 'all' | 'work'
let stored: string | null
let show: (() => void) | undefined
let quick: (() => void) | undefined
let calls: { method: string; params: unknown }[]

const openFields = (): void => {
  const button = screen.queryByRole('button', { name: '修改识别字段' })
  if (button?.getAttribute('aria-expanded') === 'false') fireEvent.click(button)
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  side = 'daily'; stored = null; calls = []; show = undefined; quick = undefined
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
  Element.prototype.scrollIntoView = function () {}
  const transport = createMockTransport({ scenario: 'normal', net: 'instant', today })
  window.api = {
    request: async (method, params) => {
      calls.push({ method, params })
      if (method === 'app.getUiState') return { ok: true, value: { prefs: { domain: side, page: 'all', view: 'all' }, warning: null } }
      if (method === 'capture.settings') return { ok: true, value: { defaultSide: 'follow' } }
      if (method === 'capture.state') return { ok: true, value: stored }
      if (method === 'capture.saveState') return { ok: true, value: {} }
      if (method === 'app.startupStatus') return { ok: true, value: { ok: true, code: 'READY', dbPath: '', reportPath: '' } }
      if (method === 'app.setUiState') return { ok: true, value: {} }
      try { return { ok: true, value: await transport.send(method, params) } }
      catch (e) { return { ok: false, code: 'ERR', message: String(e) } }
    },
    subscribe: cb => transport.onChange(cb),
    onCaptureShow: cb => { show = cb; return () => { show = undefined } },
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
const input = () => screen.getByRole('textbox', { name: '记一件事' })
const alt = (n: number) => fireEvent.keyDown(input(), { key: String(n), code: `Digit${n}`, altKey: true })
const rail = (name: string) => within(screen.getByRole('navigation', { name: '页面' })).getByRole('button', { name })

test('DNI-5 日常输入与草稿无问题选项；Alt+2 无效，Alt+3 仍为记录', async () => {
  render(<CaptureApp />); await flush()
  fireEvent.click(screen.getByRole('button', { name: '类型', exact: true }))
  const types = within(screen.getByRole('group', { name: '类型选项' }))
  expect(types.queryByRole('button', { name: '问题' })).toBeNull()
  alt(3)
  expect(types.getByRole('button', { name: '记录' })).toHaveAttribute('aria-pressed', 'true')
  alt(2)
  expect(types.getByRole('button', { name: '记录' })).toHaveAttribute('aria-pressed', 'true')
  alt(1)
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
  fireEvent.change(input(), { target: { value: '家里漏水' } })
  fireEvent.keyDown(input(), { key: 'Enter' })
  openFields()
  expect(screen.getByTestId('row-type')).toHaveTextContent('待办')
  expect(screen.getByText(hint)).toBeInTheDocument()
  openFields()
  expect(screen.getByTestId('row-domain')).toHaveTextContent('日常')
  openFields()
  fireEvent.click(screen.getByRole('button', { name: /类型：待办/ }))
  expect(within(screen.getByTestId('edit-type')).queryByRole('button', { name: '问题' })).toBeNull()
})

test('DNI-6 全部问题仍锁工程，不提供改到日常入口', async () => {
  side = 'all'; render(<CaptureApp />); await flush()
  fireEvent.click(screen.getByRole('button', { name: '类型', exact: true }))
  expect(screen.getByRole('button', { name: '问题' })).toBeInTheDocument()
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
  fireEvent.change(input(), { target: { value: '外架安全网破损' } })
  fireEvent.keyDown(input(), { key: 'Enter' })
  openFields()
  expect(screen.getByTestId('row-type')).toHaveTextContent('问题')
  openFields()
  expect(screen.getByTestId('row-domain')).toHaveTextContent('问题一律归工程')
  openFields()
  expect(within(screen.getByTestId('row-domain')).queryByRole('button')).toBeNull()
  expect(screen.queryByText(hint)).toBeNull()
})

test('DNI-7 日常旧草稿恢复保留编辑、日期、勾选和批次，问题转待办并提示', async () => {
  const row = recognize('明天外架破损', { side: 'work', type: 'WORK_TASK', typeManual: false }, NOW)[0]!
  row.title = '已修改标题'; row.checked = false
  stored = serializeState({ ...EMPTY_STATE, side: 'daily', sideManual: true, type: 'SITE_ISSUE', typeManual: true,
    text: row.original, rows: [row], phase: 'draft', rowsFor: 'old-key', batchId: 'existing-batch' })
  const restored = restoreState(stored)!
  expect(restored.type).toBe('WORK_TASK')
  expect(restored.rows[0]).toMatchObject({ type: 'WORK_TASK', domain: 'daily', domainLocked: false,
    title: '已修改标题', checked: false, planDate: '2026-10-02' })
  expect(restored.batchId).toBe('existing-batch')
  render(<CaptureApp />); await flush()
  expect(screen.getByText(hint)).toBeInTheDocument()
  expect(screen.queryByTestId('row-category')).toBeNull()
})

test('DNI-8 切到日常立即归一草稿和手选类型；重新弹出跟随主窗口', async () => {
  side = 'work'; render(<CaptureApp />); await flush()
  alt(2)
  fireEvent.change(input(), { target: { value: '外架破损' } })
  fireEvent.keyDown(input(), { key: 'Enter' })
  fireEvent.click(screen.getByRole('button', { name: '归属', exact: true }))
  fireEvent.click(screen.getByRole('button', { name: '日常' }))
  openFields()
  expect(screen.getByTestId('row-type')).toHaveTextContent('待办')
  expect(screen.getByText(hint)).toBeInTheDocument()
  cleanup()
  side = 'work'; render(<CaptureApp />); await flush()
  alt(2)
  side = 'daily'; await act(async () => { show?.() }); await flush()
  expect(screen.queryByRole('button', { name: '问题' })).toBeNull()
  expect(screen.getByRole('button', { name: '类型', exact: true })).toHaveTextContent('待办')
})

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
  fireEvent.click(screen.getByRole('button', { name: '关闭详情' }))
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

test('DNI-11 返回工程后改成问题清掉旧日常提示；问题仍不能改到日常', () => {
  const row = recognize('家里漏水', { side: 'daily', type: 'WORK_TASK', typeManual: false }, NOW)[0]!
  expect(row.typeHint).toBe(hint)
  expect(retype(row, 'SITE_ISSUE', NOW, 'daily')).toBe(row)
  const issue = retype(row, 'SITE_ISSUE', NOW, 'work')
  expect(issue.typeHint).toBeUndefined()
  expect(issue.domain).toBe('work')
  expect(editRow(issue, { field: 'domain', value: 'daily' })).toBe(issue)
  expect(composeType('SITE_ISSUE', 'daily')).toBe('WORK_TASK')
  expect(composeType('SITE_ISSUE', 'all')).toBe('SITE_ISSUE')
})

test('DNI-12 日常多条草稿逐条显示提示，普通内容不提示', async () => {
  render(<CaptureApp />); await flush()
  fireEvent.change(input(), { target: { value: '家里漏水\n车胎破损\n明天买菜' } })
  fireEvent.keyDown(input(), { key: 'Enter' })
  expect(screen.getAllByText(hint)).toHaveLength(2)
  expect(document.querySelectorAll('.mr-summary')).toHaveLength(3)
  for (const chip of document.querySelectorAll('.mr-summary')) expect(chip).toHaveTextContent('待办')
})
