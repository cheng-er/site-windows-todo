/* B6：真实 ReminderApp → RPC → SQLite，两下 Esc 先收稍后再知道了。 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { openDb, type Db } from '@core/db.ts'
import { ItemService } from '@core/service/items.ts'
import { Rpc, type Services } from '@core/rpc.ts'
import { saveReminderSettings } from '@core/reminders.ts'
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
    workArea: () => ({ x: 0, y: 0, width: 1920, height: 1040 }), nowMs: () => Date.now(), pollMs: 0 })
}
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(new Date('2026-10-02T15:00:00+08:00')); setToday('2026-10-02')
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  requests = []; pushed = undefined; seq = 0
  db = openDb(':memory:'); db.exec(readFileSync(join(process.cwd(), 'core/schema/001-init.sql'), 'utf8'))
  saveReminderSettings(db, { morningOn: false })
  items = new ItemService({ db, clock: { today: () => '2026-10-02', nowMs: () => Date.now() },
    ids: { item: () => `i${++seq}`, timeline: () => `t${++seq}`, batch: () => `b${++seq}` } })
  const row = items.create({ type: 'WORK_TASK', text: '提醒 Esc 联调' }).item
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
  test('B6 提醒卡移除改日入口，两下 Esc 先收稍后菜单再知道了，完成不混入', async () => {
    render(<ReminderApp />); await flush()
    await act(async () => { vi.advanceTimersByTime(601) })
    expect(screen.queryByRole('button', { name: '改日…' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '稍后' })); await flush()
    fireEvent.keyDown(document, { key: 'Escape' }); await flush()
    expect(screen.queryByRole('group', { name: '稍后时间' })).toBeNull()
    expect(requests.filter(r => r.method === 'reminders.act')).toHaveLength(0)
    fireEvent.keyDown(document, { key: 'Escape' }); await flush()
    expect(requests.filter(r => r.method === 'reminders.act').map(r => (r.params as { action: string }).action)).toEqual(['ack'])
    expect(db.get<{ canonical_status: string }>('SELECT canonical_status FROM items')!.canonical_status).toBe('OPEN')
  })
