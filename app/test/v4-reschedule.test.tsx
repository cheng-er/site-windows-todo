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

let db: Db, service: ReminderService
let pushed: ((v: unknown) => void) | undefined
let requests: { method: string; params: unknown }[]
let seq = 0
const flush = async () => { await act(async () => {}) }
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(new Date('2026-10-02T15:00:00+08:00')); setToday('2026-10-02')
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  requests = []; pushed = undefined; seq = 0
  db = openDb(':memory:'); db.exec(readFileSync(join(process.cwd(), 'core/schema/001-init.sql'), 'utf8'))
  saveReminderSettings(db, { morningOn: false })
  const items = new ItemService({ db, clock: { today: () => '2026-10-02', nowMs: Date.now },
    ids: { item: () => `i${++seq}`, timeline: () => `t${++seq}`, batch: () => `b${++seq}` } })
  const row = items.create({ type: 'WORK_TASK', text: '提醒改日联调' }).item
  items.setPlanDate(row.id, '2026-10-02'); items.patch(row.id, { remindAt: '2026-10-02T14:59:00+08:00', dueAt: '2026-10-01' })
  const win: CardWindowLike = { isDestroyed: () => false, isVisible: () => true, show() {}, showInactive() {}, hide() {}, focus() {}, setAlwaysOnTop() {}, setBounds() {},
    webContents: { isLoading: () => false, send: (ch, v) => { if (ch === 'reminder:card') pushed?.(v) } } }
  service = new ReminderService({ db, items, createWin: () => win, notify() {}, focusItem() {}, openMyDay() {}, trayDot() {}, broadcast() {},
    workArea: () => ({ x: 0, y: 0, width: 1920, height: 1040 }), nowMs: Date.now, pollMs: 0 })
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
describe('F 真 RPC / SQLite / 主服务 / ReminderApp', () => {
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
    fireEvent.click(screen.getByRole('radio', { name: '自定义' })); fireEvent.change(screen.getByRole('textbox'), { target: { value: '1830' } })
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' }); await flush()
    expect(Date.parse(db.get<{ remind_at: string }>('SELECT remind_at FROM items')!.remind_at)).toBe(Date.parse('2026-10-02T18:30:00+08:00'))
    expect(service.state().kind).toBe('none')
  })
})
