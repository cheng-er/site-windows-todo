import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { openDb } from '@core/db.ts'
import { ItemService } from '@core/service/items.ts'
import { FilterService } from '@core/service/filters.ts'
import { TemplateService } from '@core/service/templates.ts'
import { Rpc } from '@core/rpc.ts'
import { morningSummary } from '@core/reminders.ts'
import type { Item } from '@core/types.ts'
import App from '../src/App'
import CaptureApp from '../src/capture/CaptureApp'
import { SettingsDialog } from '../src/components/SettingsDialog'
import { setToday } from '../src/lib/date'
import { checkupDismissed, checkupHiddenToday, resetCheckupMemory } from '../src/lib/quad'
import type { UiPrefs } from '../src/lib/ui-prefs'

// 每个内存库独立，清掉 App 模块级查询缓存，避免无限 staleTime 串测试。
const clients = vi.hoisted(() => [] as { clear(): void }[])
vi.mock('@tanstack/react-query', async importOriginal => {
  const actual = await importOriginal<typeof import('@tanstack/react-query')>()
  return { ...actual, QueryClient: class extends actual.QueryClient {
    constructor(...args: ConstructorParameters<typeof actual.QueryClient>) { super(...args); clients.push(this) }
  } }
})

const DAY = '2026-10-02'
const NOW = Date.parse(`${DAY}T10:00:00+08:00`)
function makeHarness() {
  const db = openDb(':memory:')
  db.exec(readFileSync(join(process.cwd(), 'core/schema/001-init.sql'), 'utf8'))
  let seq = 0
  const clock = { today: () => DAY, nowMs: () => NOW }
  const svc = new ItemService({ db, clock, ids: { item: () => `i${++seq}`, timeline: () => `t${++seq}`, batch: () => `b${++seq}` } })
  const templates = new TemplateService(db, () => `tpl${++seq}`)
  const rpc = new Rpc({ items: svc, templates, filters: new FilterService(db, () => `f${++seq}`), sync: null, remote: null, saveFile: null })
  return { db, svc, templates, rpc }
}
let h: ReturnType<typeof makeHarness>
let prefs: UiPrefs
let calls: { method: string; params: unknown }[]
const flush = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(0) }) }
beforeEach(() => {
  clients.forEach(client => client.clear())
  vi.useFakeTimers(); vi.setSystemTime(NOW); setToday(DAY); resetCheckupMemory()
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
  Element.prototype.scrollIntoView = () => {}
  h = makeHarness()
  prefs = { page: 'myday', domain: 'all', theme: 'light' }; calls = []
  window.api = {
    request: async (method, params) => {
      calls.push({ method, params })
      if (method === 'app.startupStatus') return { ok: true, value: { ok: true, code: 'READY', dbPath: '', reportPath: '' } }
      if (method === 'app.getUiState') return { ok: true, value: { prefs: structuredClone(prefs), warning: null } }
      if (method === 'app.setUiState') { prefs = { ...prefs, ...structuredClone(params as UiPrefs) }; return { ok: true, value: prefs } }
      if (method === 'capture.settings') return { ok: true, value: { defaultSide: 'follow', accelerator: 'Ctrl+Alt+J', status: 'ok' } }
      if (method === 'capture.state') return { ok: true, value: null }
      try { return { ok: true, value: h.rpc.dispatch(method, params) } }
      catch (error) { return { ok: false, code: 'ERR', message: (error as Error).message } }
    },
    subscribe: () => () => {}, onFocusItem: () => () => {}, onQuickAdd: () => () => {},
    onCaptureShow: () => () => {}, reportCaptureHeight() {},
  }
})
afterEach(async () => {
  cleanup(); await flush(); h.db.close(); delete window.api; resetCheckupMemory(); setToday(null)
  vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers()
})
function seed(text: string, patch: Partial<Item> = {}): string {
  const result = h.svc.create({ type: patch.type ?? 'WORK_TASK', text, category: patch.type === 'SITE_ISSUE' ? '安全' : undefined })
  const id = result.item.id
  if (patch.domain === 'daily') h.svc.setDomain(id, 'daily')
  if (patch.myDayDate) h.svc.setPlanDate(id, patch.myDayDate)
  const fields = Object.fromEntries(['dueAt', 'tags', 'note'].filter(key => key in patch).map(key => [key, patch[key as keyof Item]]))
  if (Object.keys(fields).length) h.svc.patch(id, fields)
  if (patch.status) h.svc.setStatus(id, patch.status)
  return id
}
const mount = async () => { render(<App />); await flush(); expect(document.querySelector('.app-shell')).toBeTruthy() }
const row = (id: string) => document.querySelector<HTMLElement>(`.row[data-item-id="${id}"]`)!
const ids = () => [...screen.getByRole('listbox', { name: '我的一天' }).querySelectorAll<HTMLElement>('.row')].map(el => el.dataset.itemId)
const menu = (id: string) => fireEvent.contextMenu(row(id), { clientX: 400, clientY: 250 })
const day = async (number: number) => {
  fireEvent.click([...document.querySelectorAll<HTMLButtonElement>('.mg .d:not(.o)')].find(el => el.textContent === String(number))!)
  await flush()
}
const page = async (name: string) => {
  fireEvent.click(within(screen.getByRole('navigation', { name: '页面' })).getByRole('button', { name })); await flush()
}

test('1 我的一天与早上汇总跨归属共用今天和旧安排口径；记录与闭环均排除', async () => {
  const planned = seed('计划今天', { myDayDate: DAY })
  const overdue = seed('日常逾期', { dueAt: '2026-10-01', domain: 'daily' })
  const futureOverdue = seed('未来计划已逾期', { myDayDate: '2026-10-05', dueAt: '2026-10-01' })
  seed('旧安排未到期', { myDayDate: '2026-10-01', dueAt: '2026-10-05' })
  seed('记录', { type: 'WORK_NOTE' }); seed('已完成', { status: 'DONE', myDayDate: DAY })
  await mount()
  expect(ids().toSorted()).toEqual([planned, overdue, futureOverdue].toSorted())
  const summary = morningSummary(h.db, NOW)
  expect(summary.todayCount).toBe(3); expect(summary.carried.map(it => it.text)).toEqual(['旧安排未到期'])
  expect(document.querySelector('.sticky:not(.new-sticky)')).toHaveTextContent('旧安排未到期')
  expect(document.querySelector('.sticky:not(.new-sticky)')).not.toHaveTextContent('日常逾期')
})

test('2 未来右键按这天设置和移出；今天文案仍为今天，截止不改', async () => {
  const id = seed('明天到期', { dueAt: '2026-10-03' })
  await mount(); await day(3); menu(id)
  fireEvent.click(screen.getByRole('menuitem', { name: '加到这天' })); await flush()
  expect(h.svc.get(id).myDayDate).toBe('2026-10-03'); expect(h.svc.get(id).dueAt).toBe('2026-10-03')
  menu(id); fireEvent.click(screen.getByRole('menuitem', { name: '移出这天' })); await flush()
  expect(h.svc.get(id).myDayDate).toBeUndefined()
  await day(2); await page('全部事项'); menu(id)
  expect(screen.getByRole('menuitem', { name: '加到今天' })).toBeInTheDocument()
  expect(screen.queryByRole('menuitem', { name: '加到这天' })).toBeNull()
})

test('2 过去右键移出只清过去安排，不误排今天', async () => {
  const id = seed('昨天安排', { myDayDate: '2026-10-01' })
  await mount(); await day(1); menu(id)
  fireEvent.click(screen.getByRole('menuitem', { name: '移出这天' })); await flush()
  expect(h.svc.get(id).myDayDate).toBeUndefined()
  expect(calls.filter(c => c.method === 'items.setPlanDate').map(c => (c.params as { date: unknown }).date)).toEqual([null])
})

test('3 便签可开详情；单条挪到今天只改自己，不触发延期或修改另一条', async () => {
  const first = seed('旧安排一', { myDayDate: '2026-10-01', dueAt: '2026-10-05' })
  const second = seed('旧安排二', { myDayDate: '2026-10-01' })
  await mount()
  const sticky = document.querySelector<HTMLElement>('.si[data-item-id="' + first + '"]')!
  expect(sticky).not.toHaveClass('row')
  fireEvent.click(within(sticky).getByRole('button', { name: '旧安排一' })); await flush()
  expect(document.querySelector('.detailpane')).toHaveTextContent('旧安排一')
  fireEvent.click(within(sticky).getByRole('button', { name: '挪到今天' })); await flush()
  expect(h.svc.get(first).myDayDate).toBe(DAY); expect(h.svc.get(first).dueAt).toBe('2026-10-05')
  expect(h.svc.get(second).myDayDate).toBe('2026-10-01')
  expect(screen.queryByRole('alertdialog')).toBeNull()
})

test('5 记录没有优先级菜单；待办仍可改高优先级', async () => {
  const note = seed('记录', { type: 'WORK_NOTE' }); const task = seed('待办')
  prefs.page = 'all'; prefs.view = 'all'; await mount(); menu(note)
  expect(screen.queryByRole('menuitem', { name: /高优先级/ })).toBeNull()
  fireEvent.keyDown(document.body, { key: 'Escape' }); menu(task)
  fireEvent.click(screen.getByRole('menuitem', { name: '标记为高优先级' })); await flush()
  expect(h.svc.get(task).priority).toBe('high'); expect(h.svc.get(note).priority).toBe('normal')
})

test('5 混选加到今天跳过记录并报实际数量；全记录时按钮禁用', async () => {
  const task = seed('待办'); const note = seed('记录', { type: 'WORK_NOTE' })
  prefs.page = 'all'; prefs.view = 'all'; await mount()
  fireEvent.click(row(note), { ctrlKey: true }); await flush()
  const button = () => within(screen.getByRole('toolbar', { name: '批量操作' })).getByRole('button', { name: '加到今天' })
  expect(button()).toBeDisabled(); button().click(); await flush()
  expect(calls.filter(c => c.method === 'items.setPlanDate')).toHaveLength(0)
  fireEvent.click(row(task)); await flush(); expect(button()).toBeEnabled()
  fireEvent.click(button()); await flush()
  expect(h.svc.get(task).myDayDate).toBe(DAY); expect(h.svc.get(note).myDayDate).toBeUndefined()
  expect(document.querySelector('.toast-stack')).toHaveTextContent('已加 1 条，记录不参与安排')
})

test('6 待办记于在底部与创建时间一起；记录日期仍在属性原位', async () => {
  const task = seed('待办'); const note = seed('记录', { type: 'WORK_NOTE' })
  prefs.page = 'all'; prefs.view = 'all'; await mount()
  fireEvent.click(row(task)); await flush()
  expect(document.querySelector('.detail-foot .detail-meta')).toHaveTextContent('记于')
  expect(document.querySelector('.detail-foot .detail-meta')).toHaveTextContent('创建于')
  expect(within(document.querySelector<HTMLElement>('.detailpane')!).queryByText('日期', { exact: true })).toBeNull()
  fireEvent.click(row(note)); await flush()
  expect(within(document.querySelector<HTMLElement>('.detailpane')!).getByText('日期', { exact: true }).closest('.pr')).toBeTruthy()
  expect(document.querySelector('.detail-foot')).not.toHaveTextContent('记于')
})

test('7 找回标签命中与摘要一致；不相关词无命中', async () => {
  seed('无关键字的标题', { tags: ['验收标记'] }); await mount(); await page('找回')
  fireEvent.change(screen.getByRole('textbox', { name: '搜索事项' }), { target: { value: '验收标记' } }); await flush()
  expect(document.querySelector('.rsum')).toHaveTextContent('标题、步骤、备注、标签、时间线都搜了')
  expect(screen.getByText('无关键字的标题')).toBeInTheDocument()
  fireEvent.change(screen.getByRole('textbox', { name: '搜索事项' }), { target: { value: '不存在的词' } }); await flush()
  expect(screen.queryByText('无关键字的标题')).toBeNull()
})

test('8 随手记日常提示只含 Alt+1 与 Alt+3；工程保留 Alt+2', async () => {
  prefs.domain = 'daily'; render(<CaptureApp />); await flush()
  expect(document.querySelector('.qc-hint')).toHaveTextContent('Alt+1 / Alt+3 切换类型')
  expect(document.querySelector('.qc-hint')).not.toHaveTextContent('Alt+2')
  fireEvent.click(screen.getByRole('button', { name: '工程', exact: true })); await flush()
  expect(document.querySelector('.qc-hint')).toHaveTextContent('Alt+1 / Alt+2 / Alt+3 切换类型')
})

const settings = () => ({ theme: 'light' as const, onTheme: vi.fn(), sync: null, syncStatus: null,
  onSyncConfigure: vi.fn(), onSyncNow: vi.fn(), onExport: vi.fn(), templates: [],
  onTemplateApply: vi.fn(), onTemplateDelete: vi.fn(), remote: null, onRemoteConfigure: vi.fn() })
test('9 两项系统行为是说明文字，均无开关或已开启/未开启状态', () => {
  render(<SettingsDialog {...settings()} section="remind" onSectionChange={vi.fn()} onClose={vi.fn()} />)
  for (const label of ['点 ✕ 会收进托盘，从托盘菜单退出', '开机自动启动：请在 Windows 设置 › 启动应用里设置']) {
    const row = screen.getByText(label).closest('.set-row')!
    expect(row.querySelector('button, input, [role="switch"]')).toBeNull()
    expect(row).not.toHaveTextContent('已开启'); expect(row).not.toHaveTextContent('未开启')
  }
  expect(screen.getByRole('button', { name: '关闭设置' })).toBeEnabled()
})
test('10 危险组默认不渲染；仅开发且显式开关时可见，正式模式即使开关打开也隐藏', () => {
  const view = render(<SettingsDialog {...settings()} section="danger" onSectionChange={vi.fn()} onClose={vi.fn()} />)
  expect(document.querySelector('#set-danger')).toBeNull(); expect(screen.queryByText('尚未实现', { exact: false })).toBeNull()
  expect(screen.getByRole('dialog')).toHaveAttribute('data-section', 'general')
  vi.stubEnv('DEV', true); vi.stubEnv('VITE_SHOW_DANGER_SETTINGS', '1')
  view.rerender(<SettingsDialog {...settings()} section="danger" onSectionChange={vi.fn()} onClose={vi.fn()} />)
  expect(document.querySelector('#set-danger')).toBeTruthy()
  vi.stubEnv('DEV', false)
  view.rerender(<SettingsDialog {...settings()} section="danger" onSectionChange={vi.fn()} onClose={vi.fn()} />)
  expect(document.querySelector('#set-danger')).toBeNull()
})

test('11 当前归属传到模板 RPC，待办自然进入今天新记且不设计划', async () => {
  const template = h.templates.save({ name: '日常模板', rows: [{ type: 'WORK_TASK', text: '模板待办' }] })
  prefs.domain = 'daily'; await mount()
  fireEvent.click(screen.getByRole('button', { name: '设置', exact: true })); await flush()
  fireEvent.click(screen.getByRole('button', { name: '常用清单', exact: true })); await flush()
  fireEvent.click(screen.getByRole('button', { name: '建 1 条' })); await flush()
  expect(calls.find(c => c.method === 'templates.apply')!.params).toEqual({ id: template.id, domain: 'daily' })
  fireEvent.click(screen.getByRole('button', { name: '关闭设置' })); await flush()
  const item = h.svc.list().find(it => it.text === '模板待办')!
  expect(item.domain).toBe('daily'); expect(item.myDayDate).toBeUndefined()
  expect(screen.getByRole('listbox', { name: '今天新记' })).toHaveTextContent('模板待办')
  expect(ids()).not.toContain(item.id)
})

test('12 不用和整栏隐藏写入本机偏好；重挂恢复，当天之外自动失效', async () => {
  const id = seed('逾期事项', { dueAt: '2026-10-01' }); prefs.mydayView = 'quad'; await mount()
  fireEvent.click(screen.getByRole('button', { name: /看体检/ })); await flush()
  fireEvent.click(screen.getByRole('button', { name: '不用' })); await flush()
  expect(prefs.checkup).toEqual({ day: DAY, dismissed: ['ov:' + id], hidden: false })
  cleanup(); resetCheckupMemory(); await mount()
  expect(checkupDismissed('ov:' + id, DAY)).toBe(true); expect(checkupDismissed('ov:' + id, '2026-10-03')).toBe(false)
  // 添另一条以便打开体检，验证整栏隐藏持久化且不改事项。
  seed('第二条逾期', { dueAt: '2026-10-01' }); cleanup(); await mount()
  fireEvent.click(screen.getByRole('button', { name: /看体检/ })); await flush()
  fireEvent.click(screen.getByRole('button', { name: '今天不再显示体检' })); await flush()
  expect(prefs.checkup!.hidden).toBe(true)
  cleanup(); resetCheckupMemory(); await mount()
  expect(checkupHiddenToday(DAY)).toBe(true); expect(checkupHiddenToday('2026-10-03')).toBe(false)
  expect(screen.queryByRole('button', { name: /看体检/ })).toBeNull()
  expect(h.svc.get(id).myDayDate).toBeUndefined(); expect(h.svc.get(id).dueAt).toBe('2026-10-01')
})
