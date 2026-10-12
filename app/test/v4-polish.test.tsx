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
import ReminderApp from '../src/reminder/ReminderApp'
import { SettingsDialog, type SettingsSection } from '../src/components/SettingsDialog'
import { setToday } from '../src/lib/date'
import { checkupDismissed, checkupHiddenToday, resetCheckupMemory } from '../src/lib/quad'
import type { UiPrefs } from '../src/lib/ui-prefs'

// 每个内存库独立，清掉 App 模块级查询缓存，避免无限 staleTime 串测试。
const clients = vi.hoisted(() => [] as { clear(): void; setQueryData(key: readonly string[], value: unknown): void }[])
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
  const listeners = new Set<(revision: number) => void>()
  const rpc = new Rpc({ items: svc, templates, filters: new FilterService(db, () => `f${++seq}`), sync: null, remote: null, saveFile: null },
    revision => listeners.forEach(listener => listener(revision)))
  return { db, svc, templates, rpc, listeners }
}
let h: ReturnType<typeof makeHarness>
let prefs: UiPrefs
let calls: { method: string; params: unknown }[]
let failNextField: 'remindAt' | 'dueAt' | null
const flush = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(0) }) }
beforeEach(() => {
  clients.forEach(client => client.clear())
  vi.useFakeTimers(); vi.setSystemTime(NOW); setToday(DAY); resetCheckupMemory()
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
  Element.prototype.scrollIntoView = () => {}
  h = makeHarness()
  prefs = { page: 'myday', domain: 'all' }; calls = []; failNextField = null
  window.api = {
    request: async (method, params) => {
      calls.push({ method, params })
      if (method === 'items.patch' && failNextField && Object.hasOwn(params as object, failNextField)) {
        failNextField = null
        return { ok: false, code: 'ERR', message: '测试注入写入失败' }
      }
      if (method === 'app.startupStatus') return { ok: true, value: { ok: true, code: 'READY', dbPath: '', reportPath: '' } }
      if (method === 'app.getUiState') return { ok: true, value: { prefs: structuredClone(prefs), warning: null } }
      if (method === 'app.setUiState') { prefs = { ...prefs, ...structuredClone(params as UiPrefs) }; return { ok: true, value: prefs } }
      if (method === 'capture.settings') return { ok: true, value: { defaultSide: 'follow', accelerator: 'Ctrl+Alt+J', status: 'ok' } }
      if (method === 'capture.state') return { ok: true, value: null }
      try { return { ok: true, value: h.rpc.dispatch(method, params) } }
      catch (error) { return { ok: false, code: 'ERR', message: (error as Error).message } }
    },
    subscribe: cb => { h.listeners.add(cb); return () => { h.listeners.delete(cb) } }, onFocusItem: () => () => {}, onQuickAdd: () => () => {},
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
  const fields = Object.fromEntries(['dueAt', 'remindAt', 'tags', 'note'].filter(key => key in patch).map(key => [key, patch[key as keyof Item]]))
  if (Object.keys(fields).length) h.svc.patch(id, fields)
  if (patch.status) h.svc.setStatus(id, patch.status)
  return id
}
const mount = async () => { render(<App />); await flush(); expect(document.querySelector('.app-shell')).toBeTruthy() }
const row = (id: string) => document.querySelector<HTMLElement>(`.row[data-item-id="${id}"]`)!
const ids = () => [...screen.getByRole('listbox', { name: '我的一天' }).querySelectorAll<HTMLElement>('.row')].map(el => el.dataset.itemId)
const menu = (id: string) => fireEvent.contextMenu(row(id), { clientX: 400, clientY: 250 })
/* 1.4.4 B3：侧栏月历撤掉，换日改走日历页——点 10 月 n 日的日期数字回到我的一天并切到那天 */
const day = async (number: number) => {
  fireEvent.click(within(screen.getByRole('navigation', { name: '页面' })).getByRole('button', { name: '日历' })); await flush()
  fireEvent.click(screen.getByRole('button', { name: `在我的一天查看 10 月 ${number} 日` }))
  await flush()
}
const page = async (name: string) => {
  fireEvent.click(within(screen.getByRole('navigation', { name: '页面' })).getByRole('button', { name })); await flush()
}

test('d111 S1 右键清空哪天做只发一次计划事务，不另发提醒补丁', async () => {
  const id = seed('取消计划事务', { myDayDate: DAY, remindAt: DAY + 'T14:00:00+08:00' })
  await mount(); calls = []; menu(id)
  fireEvent.click(screen.getByRole('menuitem', { name: '移出今天' })); await flush()
  expect(h.svc.get(id).myDayDate).toBeUndefined()
  expect(h.svc.get(id).remindAt).toBeUndefined()
  expect(calls.filter(c => c.method === 'items.setPlanDate')).toHaveLength(1)
  expect(calls.filter(c => c.method === 'items.patch')).toHaveLength(0)
})

test.each(['09:00', '10:00', '10:01', '18:30'])('d111 K3 详情对齐到今天 %s：已过及当前钟点提示，未来钟点立即保存', async clock => {
  const id = seed('对齐钟点', { myDayDate: DAY, remindAt: '2026-10-01T' + clock + ':00+08:00', dueAt: '2026-10-09' })
  prefs.page = 'all'; prefs.view = 'all'; await mount()
  fireEvent.click(row(id)); await flush()
  const before = h.svc.get(id)
  calls = []
  fireEvent.click(screen.getByRole('button', { name: '对齐到这天' })); await flush()
  if (clock <= '10:00') {
    expect(h.svc.get(id)).toEqual(before)
    expect(calls.filter(c => c.method === 'items.patch' || c.method === 'items.setPlanDate')).toHaveLength(0)
    expect(document.querySelector('.toast-stack')).toHaveTextContent('这个钟点已经过了，请在日期面板里改钟点或选不提醒')
  } else {
    expect(Date.parse(h.svc.get(id).remindAt!)).toBe(Date.parse(DAY + 'T' + clock + ':00+08:00'))
    expect(h.svc.get(id).myDayDate).toBe(DAY)
    expect(h.svc.get(id).dueAt).toBe(before.dueAt)
    expect(document.querySelector('.toast-stack')).not.toHaveTextContent('这个钟点已经过了')
  }
})

test('d111 S3 旧 plan 延期在真实详情中照常显示；新改日不生成延期', async () => {
  const id = seed('旧延期兼容', { myDayDate: DAY, dueAt: '2026-10-09' })
  const content = JSON.stringify({ fromDue: '2026-09-28', toDue: '2026-10-09', reason: '天气', note: '暴雨停工', trigger: 'plan' })
  h.db.run("INSERT INTO timeline (item_id, at_ms, action, content, event_id) VALUES (?, ?, 'delay', ?, 'legacy-plan')", id, NOW, content)
  prefs.page = 'all'; prefs.view = 'all'; await mount()
  fireEvent.click(row(id)); await flush()
  expect(document.querySelector('.dly')).toHaveTextContent('截止日 9/28 → 10/9')
  expect(document.querySelector('.dly')).toHaveTextContent('天气：暴雨停工')
  menu(id); fireEvent.click(screen.getByRole('menuitem', { name: '改日…' })); await flush()
  fireEvent.click(screen.getByRole('button', { name: /^明天，/ })); await flush()
  expect(h.svc.get(id).myDayDate).toBe('2026-10-03')
  expect(h.svc.delays()).toHaveLength(1)
  expect(h.svc.delays()[0].content).toBe(content)
  expect(calls.filter(c => c.method === 'items.delay')).toHaveLength(0)
})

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
  /* 旧安排组默认收起，点开组头才见条目 */
  const grp = document.querySelector('.carry-grp')!
  expect(grp.querySelector('.carry-tog')).toHaveAttribute('aria-expanded', 'false')
  fireEvent.click(grp.querySelector('.carry-tog')!); await flush()
  expect(grp).toHaveTextContent('旧安排未到期')
  expect(grp).not.toHaveTextContent('日常逾期')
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
  /* 旧安排组默认收起，先展开再点条目 */
  fireEvent.click(document.querySelector('.carry-grp .carry-tog')!); await flush()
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
  const button = () => within(screen.getByRole('toolbar', { name: '批量操作' })).getByRole('button', { name: '都加到今天' })
  expect(button()).toBeDisabled(); button().click(); await flush()
  expect(calls.filter(c => c.method === 'items.setPlanDate')).toHaveLength(0)
  fireEvent.click(row(task)); await flush(); expect(button()).toBeEnabled()
  fireEvent.click(button()); await flush()
  expect(h.svc.get(task).myDayDate).toBe(DAY); expect(h.svc.get(note).myDayDate).toBeUndefined()
  expect(document.querySelector('.toast-stack')).toHaveTextContent('已加 1 条，记录不参与安排')
})

test('6 待办创建时间在底部；记录日期仍在属性原位', async () => {
  const task = seed('待办'); const note = seed('记录', { type: 'WORK_NOTE' })
  prefs.page = 'all'; prefs.view = 'all'; await mount()
  fireEvent.click(row(task)); await flush()
  expect(document.querySelector('.detail-foot .detail-meta')).toHaveTextContent('创建于')
  expect(within(document.querySelector<HTMLElement>('.detailpane')!).queryByText('记录日期', { exact: true })).toBeNull()
  fireEvent.click(row(note)); await flush()
  expect(within(document.querySelector<HTMLElement>('.detailpane')!).getByText('记录日期', { exact: true }).closest('.pr')).toBeTruthy()
  expect(document.querySelector('.detail-foot')).not.toHaveTextContent('创建于')
})

test('7 搜索标签命中与摘要一致；不相关词无命中', async () => {
  seed('无关键字的标题', { tags: ['验收标记'] }); await mount(); await page('搜索')
  fireEvent.change(screen.getByRole('textbox', { name: '搜索事项' }), { target: { value: '验收标记' } }); await flush()
  expect(document.querySelector('.rsum')).toHaveTextContent('标题、步骤、备注、标签、时间线都搜了')
  expect(screen.getByText('无关键字的标题')).toBeInTheDocument()
  fireEvent.change(screen.getByRole('textbox', { name: '搜索事项' }), { target: { value: '不存在的词' } }); await flush()
  expect(screen.queryByText('无关键字的标题')).toBeNull()
})

test('8 随手记日常提示只含 Alt+1 与 Alt+3；工程保留 Alt+2', async () => {
  prefs.domain = 'daily'; render(<CaptureApp />); await flush()
  expect(document.querySelector('.qc-hint')).toHaveTextContent('↵ 识别Esc 收起')
  expect(document.querySelector('.qc-hint')).not.toHaveTextContent('Alt+2')
  fireEvent.click(screen.getByRole('button', { name: '归属', exact: true })); fireEvent.click(screen.getByRole('button', { name: '工程', exact: true })); await flush()
  expect(document.querySelector('.qc-hint')).not.toHaveTextContent('Alt+')
})

const settings = () => ({ sync: null, syncStatus: null,
  onSyncConfigure: vi.fn(), onSyncNow: vi.fn(), onExport: vi.fn(), templates: [],
  onTemplateApply: vi.fn(), onTemplateDelete: vi.fn(), remote: null, onRemoteConfigure: vi.fn() })
test('9 常规 › 启动 / 关闭用最终文案（1.4.4 B5b 接手 B1 的两句说明）；没有本机通道时不放假开关', () => {
  render(<SettingsDialog {...settings()} section="general" onSectionChange={vi.fn()} onClose={vi.fn()} />)
  for (const label of ['开机自动启动', '点窗口的关闭按钮时']) {
    const row = screen.getByText(label, { selector: '.set-label' }).closest('.set-row')!
    expect(row.querySelector('button, input, [role="switch"]')).toBeNull()
    expect(row).toHaveTextContent('只在这台电脑上可调')
    expect(row).not.toHaveTextContent('已开启'); expect(row).not.toHaveTextContent('未开启')
  }
  expect(screen.getByText('登录 Windows 后在托盘里静默启动，不弹窗口。')).toBeInTheDocument()
  expect(screen.getByText('收进托盘后，提醒和随手记照常可用。')).toBeInTheDocument()
  expect(screen.queryByText('点 ✕ 会收进托盘，从托盘菜单退出')).toBeNull()
  expect(screen.queryByText('开机自动启动：请在 Windows 设置 › 启动应用里设置')).toBeNull()
  expect(screen.getByRole('button', { name: '关闭设置' })).toBeEnabled()
})
test('10 危险组默认不渲染；仅开发且显式开关时可见，正式模式即使开关打开也隐藏', () => {
  const view = render(<SettingsDialog {...settings()} section={'danger' as SettingsSection} onSectionChange={vi.fn()} onClose={vi.fn()} />)
  expect(document.querySelector('#set-danger')).toBeNull(); expect(screen.queryByText('尚未实现', { exact: false })).toBeNull()
  expect(screen.getByRole('dialog')).toHaveAttribute('data-section', 'general')
  vi.stubEnv('DEV', true); vi.stubEnv('VITE_SHOW_DANGER_SETTINGS', '1')
  view.rerender(<SettingsDialog {...settings()} section={'danger' as SettingsSection} onSectionChange={vi.fn()} onClose={vi.fn()} />)
  expect(document.querySelector('#set-danger')).toBeTruthy()
  /* 1.4.4 B5b：危险操作不再单独成组，收在「高级」里 */
  expect(document.querySelector('#set-danger')!.closest('section')!.id).toBe('set-advanced')
  vi.stubEnv('DEV', false)
  view.rerender(<SettingsDialog {...settings()} section={'danger' as SettingsSection} onSectionChange={vi.fn()} onClose={vi.fn()} />)
  expect(document.querySelector('#set-danger')).toBeNull()
})

test('11 当前归属传到模板 RPC，待办自然进入今天新记且不设计划', async () => {
  const template = h.templates.save({ name: '日常模板', rows: [{ type: 'WORK_TASK', text: '模板待办' }] })
  prefs.domain = 'daily'; await mount()
  fireEvent.click(screen.getByRole('button', { name: '设置', exact: true })); await flush()
  fireEvent.click(screen.getByRole('button', { name: '模板', exact: true })); await flush()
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

test.each(['原日', '第三日', '取消提醒', '截止失败'])('A-I2 部分保存失败后%s重试，实际 SQLite 字段与草稿一致', async retry => {
  const id = seed('日期重试', { myDayDate: '2026-10-03', remindAt: '2026-10-03T09:00:00+08:00', dueAt: '2026-10-09' })
  prefs.page = 'all'; prefs.view = 'all'; await mount(); menu(id)
  fireEvent.click(screen.getByRole('menuitem', { name: '改日…' })); await flush()
  const pick = (day: string) => fireEvent.click(document.querySelector(`[data-day="${day}"]`)!)
  pick('2026-10-04'); fireEvent.click(screen.getByRole('radio', { name: '14:00' }))
  if (retry === '截止失败') {
    fireEvent.click(within(screen.getByRole('dialog', { name: '哪天做' })).getByRole('button', { name: /^截止日10\/9/ })); pick('2026-10-08')
  }
  failNextField = retry === '截止失败' ? 'dueAt' : 'remindAt'
  fireEvent.click(screen.getByRole('button', { name: '完成', exact: true })); await flush()
  expect(screen.getByRole('alert')).toHaveTextContent('保存失败，草稿保留')
  expect(h.svc.get(id).myDayDate).toBe('2026-10-04')
  expect(Date.parse(h.svc.get(id).remindAt!)).toBe(Date.parse(`2026-10-04T${retry === '截止失败' ? '14:00' : '09:00'}:00+08:00`))
  if (retry === '截止失败') fireEvent.click(screen.getByRole('button', { name: /^哪天做10\/4/ }))
  pick(retry === '第三日' ? '2026-10-05' : '2026-10-03')
  if (retry === '取消提醒') fireEvent.click(screen.getByRole('radio', { name: '不提醒' }))
  fireEvent.click(screen.getByRole('button', { name: '完成', exact: true })); await flush()
  expect(screen.queryByRole('dialog', { name: '哪天做' })).toBeNull()
  expect(h.svc.get(id).myDayDate).toBe(retry === '第三日' ? '2026-10-05' : '2026-10-03')
  expect(h.svc.get(id).dueAt).toBe(retry === '截止失败' ? '2026-10-08' : '2026-10-09')
  expect(h.svc.get(id).remindAt ? Date.parse(h.svc.get(id).remindAt!) : null).toBe(retry === '取消提醒' ? null : Date.parse(`${retry === '第三日' ? '2026-10-05' : '2026-10-03'}T14:00:00+08:00`))
})

test('A-I2 反例：未失败时截止延期取消仅放弃截止，计划和提醒已经保存', async () => {
  const id = seed('延期取消', { myDayDate: '2026-10-03', remindAt: '2026-10-03T09:00:00+08:00', dueAt: '2026-10-09' })
  prefs.page = 'all'; prefs.view = 'all'; await mount(); menu(id)
  fireEvent.click(screen.getByRole('menuitem', { name: '改日…' })); await flush()
  fireEvent.click(document.querySelector('[data-day="2026-10-04"]')!); fireEvent.click(screen.getByRole('radio', { name: '14:00' }))
  fireEvent.click(within(screen.getByRole('dialog', { name: '哪天做' })).getByRole('button', { name: /^截止日10\/9/ })); fireEvent.click(document.querySelector('[data-day="2026-10-10"]')!)
  fireEvent.click(screen.getByRole('button', { name: '完成', exact: true })); await flush()
  fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '取消' })); await flush()
  expect(h.svc.get(id).myDayDate).toBe('2026-10-04'); expect(h.svc.get(id).dueAt).toBe('2026-10-09')
  expect(Date.parse(h.svc.get(id).remindAt!)).toBe(Date.parse('2026-10-04T14:00:00+08:00'))
})

test('A-I3 / F-G2 全记录时闭环、状态、优先级禁用，删除和模板保留', async () => {
  const note = seed('记录', { type: 'WORK_NOTE' }); prefs.page = 'all'; prefs.view = 'all'; await mount()
  fireEvent.click(row(note), { ctrlKey: true }); await flush()
  const bar = within(screen.getByRole('toolbar', { name: '批量操作' }))
  for (const name of ['完成 / 闭环', '改状态', '优先级']) {
    expect(bar.getByRole('button', { name })).toBeDisabled(); fireEvent.click(bar.getByRole('button', { name }))
  }
  await flush(); expect(calls.filter(c => c.method === 'items.batch')).toEqual([])
  expect(h.svc.get(note).priority).toBe('normal'); expect(h.svc.get(note).status).toBe('OPEN')
  expect(bar.getByRole('button', { name: '删除' })).toBeEnabled(); expect(bar.getByRole('button', { name: '存为模板' })).toBeEnabled()
})

test.each(['完成', '状态', '优先级'])('A-I3 / F-G2 混选%s只发送待办和问题 ID，真实记录字段不改', async operation => {
  const note = seed('记录', { type: 'WORK_NOTE' }), task = seed('待办'), issue = seed('问题', { type: 'SITE_ISSUE' })
  prefs.page = 'all'; prefs.view = 'all'; await mount()
  fireEvent.click(row(note), { ctrlKey: true }); fireEvent.click(row(task)); fireEvent.click(row(issue)); await flush()
  const bar = within(screen.getByRole('toolbar', { name: '批量操作' }))
  if (operation === '完成') fireEvent.click(bar.getByRole('button', { name: '完成 / 闭环' }))
  else {
    fireEvent.click(bar.getByRole('button', { name: operation === '状态' ? '改状态' : '优先级' }))
    fireEvent.click(screen.getByRole('menuitem', { name: operation === '状态' ? '改成跟进中' : '高', exact: true }))
  }
  await flush()
  expect((calls.find(c => c.method === 'items.batch')!.params as { ids: string[] }).ids.toSorted()).toEqual([task, issue].toSorted())
  expect(h.svc.get(note).priority).toBe('normal'); expect(h.svc.get(note).status).toBe('OPEN')
  for (const id of [task, issue]) {
    expect(operation === '优先级' ? h.svc.get(id).priority : h.svc.get(id).status).toBe(operation === '优先级' ? 'high' : operation === '状态' ? 'FOLLOW_UP' : 'DONE')
  }
  expect(document.querySelector('.toast-stack')).toHaveTextContent('已处理 2 条，记录不参与')
})

test('A-I3 反例：已完成待办混选记录，按钮仍撤销完成，记录保持原状态', async () => {
  const note = seed('记录', { type: 'WORK_NOTE' }), task = seed('已完成待办', { status: 'DONE' })
  prefs.page = 'all'; prefs.view = 'all'; await mount()
  fireEvent.click(row(note), { ctrlKey: true }); fireEvent.click(row(task)); await flush()
  fireEvent.click(within(screen.getByRole('toolbar', { name: '批量操作' })).getByRole('button', { name: '撤销完成' })); await flush()
  expect(h.svc.get(task).status).toBe('OPEN'); expect(h.svc.get(note).status).toBe('OPEN')
})

test.each([1, 3])('A-G4 看 10/%i 后切四象限，右键按今天，切回保留所看日', async viewed => {
  const id = seed('四象限右键', { myDayDate: `2026-10-0${viewed}` })
  await mount(); await day(viewed)
  fireEvent.click(screen.getByRole('button', { name: '四象限', exact: true })); await flush()
  fireEvent.contextMenu(document.querySelector(`.qrow[data-item-id="${id}"]`)!, { clientX: 400, clientY: 250 })
  fireEvent.click(screen.getByRole('menuitem', { name: '加到今天' })); await flush()
  expect(h.svc.get(id).myDayDate).toBe(DAY)
  fireEvent.contextMenu(document.querySelector(`.qrow[data-item-id="${id}"]`)!, { clientX: 400, clientY: 250 })
  fireEvent.click(screen.getByRole('menuitem', { name: '移出今天' })); await flush()
  expect(h.svc.get(id).myDayDate).toBeUndefined()
  fireEvent.click(screen.getByRole('button', { name: '列表', exact: true })); await flush()
  expect(document.querySelector('.greet')).toHaveTextContent(`10月${viewed}日`)
})

test.each(['2026-10-01', DAY, '2026-10-03', undefined])('F-G3 移出今天截止 %s：清计划提醒，仅到期仍列出时提示', async dueAt => {
  const id = seed('移出今天', { myDayDate: DAY, remindAt: DAY + 'T14:00:00+08:00', dueAt })
  await mount(); menu(id); fireEvent.click(screen.getByRole('menuitem', { name: '移出今天' })); await flush()
  expect(h.svc.get(id).myDayDate).toBeUndefined(); expect(h.svc.get(id).remindAt).toBeUndefined(); expect(h.svc.get(id).dueAt).toBe(dueAt)
  const retained = !!dueAt && dueAt <= DAY
  expect(ids().includes(id)).toBe(retained)
  expect(document.querySelector('.toast-stack')?.textContent?.includes('已移出；截止已到，仍会列在要做里') ?? false).toBe(retained)
})

test.each([
  [1, 2, ['14:00'], '1 件今天截止、2 件已逾期；14:00 有提醒'],
  [0, 2, [], '2 件已逾期'], [1, 0, [], '1 件今天截止'], [0, 0, ['14:00'], '14:00 有提醒'],
  [0, 0, [], '今天没有到期和定时提醒的事'],
] as const)('A-G2 / F-R1 早上汇总与我的一天同措辞：%s / %s / %s', async (due, overdue, times, expected) => {
  seed('今天安排', { myDayDate: DAY })
  for (let n = 0; n < due; n++) seed(`今天截止${n}`, { dueAt: DAY })
  for (let n = 0; n < overdue; n++) seed(`逾期${n}`, { dueAt: '2026-10-01', myDayDate: '2026-10-05' })
  if (times.length) seed('提醒', { remindAt: DAY + 'T14:00:00+08:00' })
  seed('记录逾期', { type: 'WORK_NOTE', dueAt: '2026-10-01' }); seed('已完成逾期', { status: 'DONE', dueAt: '2026-10-01' })
  seed('未来截止', { dueAt: '2026-10-03' })
  const summary = morningSummary(h.db, NOW)
  expect(summary.todayCount).toBe(1 + due + overdue); expect(summary.dueTodayCount).toBe(due)
  expect(summary).toHaveProperty('overdueCount', overdue); expect(summary.remindTimes).toEqual(times)
  await mount(); expect(document.querySelector('.lede')).toHaveTextContent(expected)
  cleanup(); await flush()
  const raw = window.api!.request
  window.api!.request = async (method, params) => method === 'reminders.state'
    ? { ok: true, value: { kind: 'morning', cardId: 'morning', morningAt: '08:00', summary } } : raw(method, params)
  render(<ReminderApp />); await flush()
  expect(document.querySelector('.mnote')).toHaveTextContent(expected)
  expect(document.querySelector('.big')).toHaveTextContent(`今天 ${1 + due + overdue} 件事`)
})

test('Fable N2 全部做完且无提醒时只显示完成导语', async () => {
  /* 空库算首次使用（导语只问候）；先有一条今天完成的才算「都做完了」 */
  seed('已完成', { status: 'DONE', myDayDate: DAY })
  await mount()
  expect(document.querySelector('.lede')?.textContent).toBe('早上好。今天的事都做完了。')
})

test('Fable N2 反例：全部做完仍有今天的例外提醒时追加钟点，已完成提醒排除', async () => {
  seed('未来安排今天提醒', { myDayDate: '2026-10-03', remindAt: DAY + 'T14:00:00+08:00' })
  seed('完成的提醒', { status: 'DONE', myDayDate: DAY, remindAt: DAY + 'T18:30:00+08:00' })
  await mount()
  expect(document.querySelector('.lede')?.textContent).toBe('早上好。今天的事都做完了。14:00 有提醒。')
})

const externalChange = async (id: string, field: '计划' | '提醒' | '截止') => {
  if (field === '计划') h.svc.setPlanDate(id, '2026-10-05')
  else h.svc.patch(id, field === '提醒' ? { remindAt: '2026-10-03T19:30:00+08:00' } : { dueAt: '2026-10-08' })
  const fresh = h.svc.get(id)
  // 模拟其他入口的真实保存及查询刷新，不连接同步服务。
  const result = await window.api!.request('items.patch', { id, note: '其他入口更新' })
  expect(result.ok).toBe(true); await flush()
  return fresh
}
const datePanel = () => within(screen.getByRole('dialog', { name: '哪天做' }))

test.each((['计划', '提醒', '截止'] as const).flatMap(field => (['完成', '外点'] as const).map(entry => [field, entry] as const)))
('R-N2 未改%s时，%s保留其他入口的更新', async (field, entry) => {
  const id = seed(`别处更新${field}${entry}`, { myDayDate: '2026-10-03', remindAt: '2026-10-03T18:30:00+08:00', dueAt: '2026-10-09' })
  prefs.page = 'all'; prefs.view = 'all'; await mount(); menu(id)
  fireEvent.click(screen.getByRole('menuitem', { name: '改日…' })); await flush()
  const fresh = await externalChange(id, field)
  if (entry === '完成') fireEvent.click(screen.getByRole('button', { name: '完成', exact: true }))
  else fireEvent.pointerDown(document.body)
  await flush()
  expect(screen.queryByRole('dialog', { name: '哪天做' })).toBeNull()
  const saved = h.svc.get(id)
  expect([saved.myDayDate, saved.remindAt, saved.dueAt]).toEqual([fresh.myDayDate, fresh.remindAt, fresh.dueAt])
  expect(screen.queryByRole('alertdialog')).toBeNull()
  expect(document.querySelector('.toast-stack')).not.toHaveTextContent('已在别处改过')
})

test('R-N2 详情面板仅重新输入原钟点也算编辑；别处改动后按本次输入保存', async () => {
  const id = seed('详情显式修改', { myDayDate: '2026-10-03', remindAt: '2026-10-03T18:30:00+08:00' })
  prefs.page = 'all'; prefs.view = 'all'; await mount(); fireEvent.click(row(id)); await flush()
  fireEvent.click(within(document.querySelector('.detailpane') as HTMLElement).getByRole('button', { name: /哪天做/ })); await flush()
  fireEvent.change(datePanel().getByRole('textbox'), { target: { value: '18:30' } }); fireEvent.blur(datePanel().getByRole('textbox'))
  await externalChange(id, '提醒')
  expect(document.querySelector('.pr-rem')).toHaveTextContent('19:30')
  fireEvent.click(datePanel().getByRole('button', { name: '完成', exact: true })); await flush()
  expect(Date.parse(h.svc.get(id).remindAt!)).toBe(Date.parse('2026-10-03T18:30:00+08:00'))
  expect(document.querySelector('.toast-stack')).toHaveTextContent('提醒已在别处改过，已按你这次的修改保存')
})

test.each(['确定', '取消'] as const)('R-N2 截止冲突走延期时%s：仅成功写入后提示，取消保留别处截止', async action => {
  const id = seed('截止延期冲突', { myDayDate: '2026-10-03', dueAt: '2026-10-09' })
  prefs.page = 'all'; prefs.view = 'all'; await mount(); menu(id)
  fireEvent.click(screen.getByRole('menuitem', { name: '改日…' })); await flush()
  await externalChange(id, '截止')
  fireEvent.click(datePanel().getByRole('button', { name: /^截止日10\/9/ })); fireEvent.click(document.querySelector('[data-day="2026-10-10"]')!)
  fireEvent.click(within(screen.getByRole('dialog', { name: '截止日' })).getByRole('button', { name: '完成', exact: true })); await flush()
  expect(h.svc.get(id).dueAt).toBe('2026-10-08')
  expect(document.querySelector('.toast-stack')).not.toHaveTextContent('已按你这次的修改保存')
  const dialog = within(screen.getByRole('alertdialog'))
  if (action === '确定') {
    fireEvent.change(dialog.getByRole('textbox'), { target: { value: '改期到下一次现场复核' } })
    fireEvent.click(dialog.getByRole('button', { name: /确定延期/ }))
  } else fireEvent.click(dialog.getByRole('button', { name: '取消' }))
  await flush()
  expect(h.svc.get(id).dueAt).toBe(action === '确定' ? '2026-10-10' : '2026-10-08')
  expect(document.querySelector('.toast-stack')?.textContent?.includes('截止日已在别处改过，已按你这次的修改保存') ?? false).toBe(action === '确定')
})

test.each(['计划', '提醒', '截止'] as const)('R-N2 两边都改%s时按面板修改保存并提示冲突', async field => {
  const id = seed(`两边修改${field}`, { myDayDate: '2026-10-03', remindAt: '2026-10-03T18:30:00+08:00', dueAt: '2026-10-09' })
  prefs.page = 'all'; prefs.view = 'all'; await mount(); menu(id)
  fireEvent.click(screen.getByRole('menuitem', { name: '改日…' })); await flush()
  await externalChange(id, field)
  if (field === '计划') fireEvent.click(document.querySelector('[data-day="2026-10-04"]')!)
  if (field === '提醒') { fireEvent.change(datePanel().getByRole('textbox'), { target: { value: '20:00' } }); fireEvent.blur(datePanel().getByRole('textbox')) }
  if (field === '截止') { fireEvent.click(datePanel().getByRole('button', { name: /^截止日10\/9/ })); fireEvent.click(document.querySelector('[data-day="2026-10-07"]')!) }
  fireEvent.click(screen.getByRole('button', { name: '完成', exact: true })); await flush()
  expect(screen.queryByRole('dialog', { name: '哪天做' })).toBeNull()
  const saved = h.svc.get(id)
  if (field === '计划') expect(saved.myDayDate).toBe('2026-10-04')
  if (field === '提醒') expect(Date.parse(saved.remindAt!)).toBe(Date.parse('2026-10-03T20:00:00+08:00'))
  if (field === '截止') expect(saved.dueAt).toBe('2026-10-07')
  expect(document.querySelector('.toast-stack')).toHaveTextContent(`${field === '计划' ? '哪天做' : field === '截止' ? '截止日' : field}已在别处改过，已按你这次的修改保存`)
})

test('R-N2 反例：仅编辑提醒时，别处保存的截止保留且没有冲突提示', async () => {
  const id = seed('编辑不同字段', { myDayDate: '2026-10-03', remindAt: '2026-10-03T18:30:00+08:00', dueAt: '2026-10-09' })
  prefs.page = 'all'; prefs.view = 'all'; await mount(); menu(id)
  fireEvent.click(screen.getByRole('menuitem', { name: '改日…' })); await flush()
  await externalChange(id, '截止')
  fireEvent.change(datePanel().getByRole('textbox'), { target: { value: '20:00' } }); fireEvent.blur(datePanel().getByRole('textbox'))
  fireEvent.click(screen.getByRole('button', { name: '完成', exact: true })); await flush()
  expect(h.svc.get(id).dueAt).toBe('2026-10-08')
  expect(Date.parse(h.svc.get(id).remindAt!)).toBe(Date.parse('2026-10-03T20:00:00+08:00'))
  expect(document.querySelector('.toast-stack')).not.toHaveTextContent('已在别处改过')
})

test('Fable N4 截止写失败且查询未刷新时立即重试，不重复已成功的提醒写入', async () => {
  const id = seed('缓存滞后的重试', { myDayDate: '2026-10-03', remindAt: '2026-10-03T09:00:00+08:00', dueAt: '2026-10-09' })
  prefs.page = 'all'; prefs.view = 'all'; await mount(); menu(id)
  fireEvent.click(screen.getByRole('menuitem', { name: '改日…' })); await flush()
  fireEvent.click(screen.getByRole('radio', { name: '14:00' }))
  fireEvent.click(datePanel().getByRole('button', { name: /^截止日10\/9/ })); fireEvent.click(document.querySelector('[data-day="2026-10-08"]')!)
  const request = window.api!.request
  const oldList = await request('items.list', {})
  expect(oldList.ok).toBe(true)
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  window.api!.request = async (method, params) => { if (method === 'items.list') await held; return request(method, params) }
  failNextField = 'dueAt'
  try {
    fireEvent.click(screen.getByRole('button', { name: '完成', exact: true })); await flush()
    expect(screen.getByRole('alert')).toHaveTextContent('保存失败，草稿保留')
    expect(Date.parse(h.svc.get(id).remindAt!)).toBe(Date.parse('2026-10-03T14:00:00+08:00'))
    // 复现成功回执后的旧查询响应：库已写好，缓存尚停在本次提交前。
    act(() => { if (oldList.ok) clients.forEach(client => client.setQueryData(['items'], oldList.value)) })
    await flush()
    fireEvent.click(screen.getByRole('button', { name: '完成', exact: true })); await flush()
    expect(screen.queryByRole('dialog', { name: '哪天做' })).toBeNull()
    expect(h.svc.get(id).dueAt).toBe('2026-10-08')
    expect(calls.filter(c => c.method === 'items.patch' && Object.hasOwn(c.params as object, 'remindAt'))).toHaveLength(1)
    expect(document.querySelector('.toast-stack')).not.toHaveTextContent('已在别处改过')
  } finally { release(); await flush() }
})

test('A-I3 混选的处理数量取实际结果，不把已是高优先级的条目计入', async () => {
  const note = seed('记录', { type: 'WORK_NOTE' }), task = seed('待办'), unchanged = seed('已经高优先级')
  h.svc.patch(unchanged, { priority: 'high' })
  prefs.page = 'all'; prefs.view = 'all'; await mount()
  fireEvent.click(row(note), { ctrlKey: true }); fireEvent.click(row(task)); fireEvent.click(row(unchanged)); await flush()
  fireEvent.click(within(screen.getByRole('toolbar', { name: '批量操作' })).getByRole('button', { name: '优先级' }))
  fireEvent.click(screen.getByRole('menuitem', { name: '高', exact: true })); await flush()
  expect(h.svc.get(task).priority).toBe('high'); expect(h.svc.get(note).priority).toBe('normal')
  expect(document.querySelector('.toast-stack')).toHaveTextContent('已处理 1 条，记录不参与')
})

test('F-G3 取消提醒写失败时不提示已经移出成功', async () => {
  const id = seed('取消失败', { myDayDate: DAY, remindAt: DAY + 'T14:00:00+08:00', dueAt: DAY })
  await mount()
  h.db.exec("CREATE TRIGGER reject_remind BEFORE INSERT ON sync_outbox WHEN NEW.event = 'remind' BEGIN SELECT RAISE(ABORT, 'test failure'); END")
  menu(id)
  fireEvent.click(screen.getByRole('menuitem', { name: '移出今天' })); await flush()
  expect(h.svc.get(id).myDayDate).toBe(DAY); expect(h.svc.get(id).remindAt).toBe(new Date(DAY + 'T14:00:00+08:00').toISOString())
  /* 1.4.4 B3：行尾时间词只取一个（有截止取截止），提醒钟点不再写在行上；用数据断言提醒仍在、行仍在要做 */
  expect(ids()).toContain(id)
  expect(row(id).querySelector('[data-k="due"]')).toHaveTextContent('今天截止')
  expect(document.querySelector('.toast-stack')).not.toHaveTextContent('已移出；截止已到，仍会列在要做里')
})
