import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { openDb, type Db } from '@core/db.ts'
import { ItemService } from '@core/service/items.ts'
import { Rpc, type Services } from '@core/rpc.ts'
import { saveReminderSettings, loadPendingReminders } from '@core/reminders.ts'
import { ReminderService, type CardWindowLike } from '../../main/src/reminder-service'
import ReminderApp from '../src/reminder/ReminderApp'
import { setToday } from '../src/lib/date'

let db: Db, service: ReminderService, items: ItemService
let pushed: ((v: unknown) => void) | undefined
let requests: { method: string; params: unknown }[]
let seq = 0
const flush = async () => { await act(async () => {}) }
function makeService() {
  const win: CardWindowLike = { isDestroyed: () => false, isVisible: () => true, show() {}, showInactive() {}, hide() {}, focus() {}, setAlwaysOnTop() {}, setBounds() {},
    webContents: { isLoading: () => false, send: (ch, v) => { if (ch === 'reminder:card') pushed?.(v) } } }
  return new ReminderService({ db, items, createWin: () => win, notify() {}, focusItem() {}, openMyDay() {}, trayDot() {}, broadcast() {},
    workArea: () => ({ x: 0, y: 0, width: 1920, height: 1040 }), nowMs: Date.now, pollMs: 0 })
}
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(new Date('2026-10-02T15:00:00+08:00')); setToday('2026-10-02')
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  requests = []; pushed = undefined; seq = 0
  db = openDb(':memory:'); db.exec(readFileSync(join(process.cwd(), 'core/schema/001-init.sql'), 'utf8'))
  saveReminderSettings(db, { morningOn: false })
  items = new ItemService({ db, clock: { today: () => '2026-10-02', nowMs: Date.now },
    ids: { item: () => `i${++seq}`, timeline: () => `t${++seq}`, batch: () => `b${++seq}` } })
  const row = items.create({ type: 'WORK_TASK', text: '提醒改日联调' }).item
  items.setPlanDate(row.id, '2026-10-02'); items.patch(row.id, { remindAt: '2026-10-02T14:59:00+08:00', dueAt: '2026-10-01' })
  service = makeService()
  service.start(); service.tick()
  expect(service.state().kind).toBe('due')
  const rpc = new Rpc({ reminders: service } as Services)
  window.api = { request: async (method, params) => {
    requests.push({ method, params })
    if (method === 'app.getUiState') return { ok: true, value: { prefs: {}, warning: null } }
    try { return { ok: true, value: rpc.dispatch(method, params) } }
    catch (e) { return { ok: false, code: 'ERR', message: (e as Error).message } }
  }, subscribe: () => () => {}, onReminderCard: cb => { pushed = cb; return () => { pushed = undefined } }, reportReminderHeight() {} }
})
afterEach(() => { cleanup(); service?.stop(); db?.close(); delete window.api; setToday(null); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })
const ready = async () => {
  render(<ReminderApp />); await flush()
  expect(screen.getByRole('button', { name: '改日…' })).toBeDisabled()
  await act(async () => { vi.advanceTimersByTime(601) })
  fireEvent.click(screen.getByRole('button', { name: '改日…' })); await flush()
  expect(screen.getByRole('dialog', { name: '哪天做' })).toBeInTheDocument()
}
const orphan = () => {
  service.stop()
  const id = items.list()[0].id
  items.setPlanDate(id, null)
  items.patch(id, { remindAt: '2026-10-02T14:59:00+08:00' })
  service = makeService(); service.start(); service.bootTick()
  const raw = window.api!.request, rpc = new Rpc({ reminders: service } as Services)
  window.api!.request = async (method, params) => {
    if (!method.startsWith('reminders.')) return raw(method, params)
    requests.push({ method, params })
    try { return { ok: true, value: rpc.dispatch(method, params) } }
    catch (e) { return { ok: false, code: 'ERR', message: (e as Error).message } }
  }
}

describe('d111 返工1 M1 改日保留未编辑的孤立提醒', () => {
  test.each(['确定', '外点'])('M1 孤立提醒打开改日后未编辑，%s保留原提醒和截止', async entry => {
    orphan()
    const before = items.get(items.list()[0].id)
    await ready()
    if (entry === '确定') fireEvent.click(screen.getByRole('button', { name: '确定改日' }))
    else fireEvent.pointerDown(document.body)
    await flush()
    expect(requests.filter(r => r.method === 'reminders.act')).toHaveLength(1)
    expect(items.get(before.id)).toEqual(before)
  })

  test('M1 反例：孤立提醒明确点以后再说才取消提醒', async () => {
    orphan(); await ready()
    fireEvent.click(screen.getByRole('button', { name: '以后再说，提醒也取消' })); await flush()
    expect(db.get('SELECT my_day_date,remind_at,due_at FROM items')).toEqual({ my_day_date: null, remind_at: null, due_at: '2026-10-01' })
    expect(service.state().kind).toBe('none')
  })

  test.each(['孤立提醒', '已安排提醒'])('M1 %s矛盾参数拒绝提交，原提醒、待提醒和面板草稿保留', async kind => {
    if (kind === '孤立提醒') orphan()
    await ready()
    const before = items.get(items.list()[0].id), pending = loadPendingReminders(db)
    const raw = window.api!.request
    window.api!.request = (method, params) => raw(method, method === 'reminders.act'
      ? { ...params as object, planDate: null, remindAt: kind === '孤立提醒' ? '2026-10-03T18:30:00+08:00' : before.remindAt } : params)
    fireEvent.click(screen.getByRole('button', { name: /^明天，/ })); await flush()
    expect(items.get(before.id)).toEqual(before)
    expect(loadPendingReminders(db)).toEqual(pending)
    expect(service.state().kind).toBe('due')
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^明天，/ })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getAllByRole('alert').map(x => x.textContent).join()).toContain('失败')
  })

  test('M1 提醒已被外部更改时陈旧卡拒绝提交，保留最新值和草稿', async () => {
    await ready()
    const id = items.list()[0].id
    items.patch(id, { remindAt: '2026-10-04T18:30:00+08:00' })
    const before = items.get(id)
    fireEvent.click(screen.getByRole('button', { name: /^明天，/ })); await flush()
    expect(items.get(id)).toEqual(before)
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(screen.getAllByRole('alert').map(x => x.textContent).join()).toContain('失败')
  })

  test('M1 改日事务写提醒失败时计划提醒一起回滚，保留待提醒和草稿', async () => {
    await ready()
    const before = items.get(items.list()[0].id), pending = loadPendingReminders(db)
    db.exec("CREATE TRIGGER reject_remind BEFORE INSERT ON sync_outbox WHEN NEW.event = 'remind' BEGIN SELECT RAISE(ABORT, 'fix1 rollback'); END")
    fireEvent.click(screen.getByRole('button', { name: /^明天，/ })); await flush()
    expect(items.get(before.id)).toEqual(before)
    expect(loadPendingReminders(db)).toEqual(pending)
    expect(service.state().kind).toBe('due')
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^明天，/ })).toHaveAttribute('aria-pressed', 'true')
  })
})

describe('F 真 RPC / SQLite / 主服务 / ReminderApp', () => {
  test('F-G1 / A-S2 同日已过提醒默认明天同钟点，打开不写库；改出过时提醒仍可取消', async () => {
    const before = db.get('SELECT my_day_date,remind_at,due_at FROM items')
    await ready()
    expect(screen.getByRole('button', { name: /^明天，/ })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('textbox')).toHaveValue('14:59')
    expect(db.get('SELECT my_day_date,remind_at,due_at FROM items')).toEqual(before)
    expect(requests.filter(r => r.method === 'reminders.act')).toEqual([])
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '14:58' } })
    fireEvent.blur(screen.getByRole('textbox'))
    fireEvent.click(screen.getByRole('button', { name: /^今天，/ })); await flush()
    expect(screen.getByRole('button', { name: /^今天，/ })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: '确定改日' })).toBeDisabled()
    expect(db.get('SELECT my_day_date,remind_at,due_at FROM items')).toEqual(before)
    fireEvent.click(screen.getByRole('radio', { name: '不提醒' })); fireEvent.click(screen.getByRole('button', { name: '确定改日' })); await flush()
    expect(db.get('SELECT my_day_date,remind_at FROM items')).toEqual({ my_day_date: '2026-10-02', remind_at: null })
  })
  test('d111 N8 提醒卡改回已保存的过时原值允许提交，保持截止且不重写提醒', async () => {
    const before = db.get('SELECT my_day_date,remind_at,due_at FROM items')
    await ready()
    fireEvent.click(screen.getByRole('button', { name: /^今天，/ })); await flush()
    expect(db.get('SELECT my_day_date,remind_at,due_at FROM items')).toEqual(before)
    expect(requests.filter(r => r.method === 'reminders.act')).toHaveLength(1)
    expect(service.state().kind).toBe('none')
  })
  test.each(['未来安排', '异日提醒', '没有哪天做'])('F-G1 / A-S2 反例 %s显示真实原值，打开不写库', async kind => {
    service.stop()
    const id = items.list()[0].id
    const plan = kind === '没有哪天做' ? null : kind === '未来安排' ? '2026-10-05' : '2026-10-01'
    if ((items.get(id).myDayDate ?? null) !== plan) items.setPlanDate(id, plan)
    const remindAt = '2026-10-02T14:59:00+08:00'
    if (Date.parse(items.get(id).remindAt!) !== Date.parse(remindAt)) items.patch(id, { remindAt })
    service = makeService()
    service.start(); service.bootTick()
    const raw = window.api!.request
    window.api!.request = async (method, params) => method === 'reminders.state' ? { ok: true, value: service.state() } : raw(method, params)
    const before = db.get('SELECT my_day_date,remind_at,due_at FROM items')
    await ready()
    if (plan) expect(document.querySelector(`[data-day="${plan}"]`)).toHaveAttribute('aria-selected', 'true')
    else expect(screen.getByRole('button', { name: '以后再说，提醒也取消' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText(/不在这天|还没定哪天做/)).toBeInTheDocument()
    expect(db.get('SELECT my_day_date,remind_at,due_at FROM items')).toEqual(before)
    expect(requests.filter(r => r.method === 'reminders.act')).toEqual([])
  })
  test('快捷明天：主进程写计划和同钟点提醒，截止保留，卡片/待提醒退出，无延期', async () => {
    await ready()
    fireEvent.click(screen.getByRole('button', { name: /^明天，/ })); await flush()
    expect(db.get('SELECT my_day_date,due_at,canonical_status FROM items')).toEqual({ my_day_date: '2026-10-03', due_at: '2026-10-01', canonical_status: 'OPEN' })
    expect(Date.parse(db.get<{ remind_at: string }>('SELECT remind_at FROM items')!.remind_at)).toBe(Date.parse('2026-10-03T14:59:00+08:00'))
    expect(service.state()).toEqual({ kind: 'none' }); expect(document.querySelector('.rc')).toBeNull()
    expect(loadPendingReminders(db)).toEqual([]); expect(db.all("SELECT * FROM timeline WHERE action='delay'")).toEqual([])
    expect(requests.find(r => r.method === 'reminders.act')!.params).toMatchObject({ action: 'reschedule', planDate: '2026-10-03' })
  })
  test('两下 Esc 分层；第一下返回改日按钮且不写，第二下知道了；完成动作不混入', async () => {
    await ready()
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' }); await flush()
    expect(screen.queryByRole('dialog')).toBeNull(); expect(screen.getByRole('button', { name: '改日…' })).toHaveFocus()
    expect(requests.filter(r => r.method === 'reminders.act')).toHaveLength(0)
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' }); await flush()
    expect(requests.filter(r => r.method === 'reminders.act').map(r => (r.params as { action: string }).action)).toEqual(['ack'])
    expect(db.get<{ canonical_status: string }>('SELECT canonical_status FROM items')!.canonical_status).toBe('OPEN')
  })
  test('以后再说从 UI 清计划提醒，保留截止；提醒不再入队', async () => {
    await ready(); fireEvent.click(screen.getByRole('button', { name: '以后再说，提醒也取消' })); await flush()
    expect(db.get('SELECT my_day_date,remind_at,due_at FROM items')).toEqual({ my_day_date: null, remind_at: null, due_at: '2026-10-01' })
    service.tick(); expect(service.state().kind).toBe('none')
  })
  test('只改钟点也能处理；主进程失败时面板保留且报错', async () => {
    await ready()
    const original = window.api!.request
    window.api!.request = async (method, params) => method === 'reminders.act' ? { ok: false, code: 'ERR', message: '测试写入失败' } : original(method, params)
    fireEvent.click(screen.getByRole('button', { name: /^明天，/ })); await flush()
    expect(screen.getByRole('dialog')).toBeInTheDocument(); expect(screen.getAllByRole('alert').map(x => x.textContent).join()).toContain('失败')
    expect(db.get<{ my_day_date: string }>('SELECT my_day_date FROM items')!.my_day_date).toBe('2026-10-02')
    window.api!.request = original
    fireEvent.click(screen.getByRole('button', { name: '取消' })); await flush()
    fireEvent.click(screen.getByRole('button', { name: '改日…' })); await flush()
    // 默认建议明天；明确选回今天，仍验证“只改钟点”的原有落库断言。
    fireEvent.click(document.querySelector('[data-day="2026-10-02"]')!)
    fireEvent.click(screen.getByRole('radio', { name: '自定义' })); fireEvent.change(screen.getByRole('textbox'), { target: { value: '1830' } })
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' }); await flush()
    expect(Date.parse(db.get<{ remind_at: string }>('SELECT remind_at FROM items')!.remind_at)).toBe(Date.parse('2026-10-02T18:30:00+08:00'))
    expect(service.state().kind).toBe('none')
  })
})
