// @vitest-environment node
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { openDb, type Db } from '@core/db.ts'
import { AppTray } from '../src/tray.ts'
import { visibleV2, configureForceLegacy } from '@core/sync/v2-storage.ts'

const h = vi.hoisted(() => {
  let menu: { label?: string }[] = []
  class Image {
    addRepresentation() {}
    isEmpty() { return false }
    getScaleFactors() { return [1, 2] }
    setTemplateImage() {}
  }
  class Tray {
    setImage() {}
    setToolTip() {}
    on() {}
    destroy() {}
    setContextMenu(m: typeof menu) { menu = m }
  }
  return { Image, Tray, build: (items: typeof menu) => { menu = items; return items }, labels: () => menu.map(m => m.label) }
})
vi.mock('electron', () => ({
  app: { isPackaged: false }, Tray: h.Tray, Menu: { buildFromTemplate: h.build },
  nativeTheme: { on() {}, off() {} }, nativeImage: { createEmpty: () => new h.Image() },
}))
let db: Db, tray: AppTray
const priorTZ = process.env['TZ']
beforeEach(() => {
  process.env['TZ'] = 'Asia/Shanghai'  // 1.4.5 起业务日跟随本机时区：这里的时刻按 +08:00 业务日设计
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-09-30T00:30:00Z'))
  db = openDb(':memory:')
  db.exec(readFileSync(new URL('../../core/schema/001-init.sql', import.meta.url), 'utf8'))
  tray = new AppTray({ db, getWindow: () => undefined, showWindow() {}, syncNow() {}, quit() {},
    taskbarTone: { readSync: () => 'light', read: async () => 'light', debounceMs: 300 } })
})
afterEach(() => {
  tray.destroy()
  db.close()
  vi.useRealTimers()
  process.env['TZ'] = priorTZ ?? 'Asia/Shanghai'  // 不能 delete：不会回到系统时区
})
function add(id: string, plan: string | null, due: string | null, status = 'OPEN', type = 'WORK_TASK', domain = 'work') {
  db.run('INSERT INTO items(id,canonical_type,canonical_status,text,business_date,created_at_ms,updated_at_ms,status_updated_at_ms,domain,due_at,my_day_date) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
    id, type, status, id, '2026-09-30', 1, 1, 1, domain, due, plan)
}
test('同步FAILURE摘要不把错误原文放进托盘', () => {
  tray.create()
  tray.updateSync({running:false,lastSummary:'INTERNAL ENGLISH RAW SQLITE_DIAGNOSTIC_143B',lastOutcome:'FAILURE',lastAtMs:0,consecutiveFailures:1,nextAtMs:0})
  expect(h.labels().join(' ')).not.toContain('SQLITE_DIAGNOSTIC_143B')
})
describe('G-2 托盘今天', () => {
  test('L3 强制旧协议无暂停时托盘只显示异常行；M2 门控数独立于可发积压',()=>{
    configureForceLegacy(db,true)
    tray.create();tray.updateSync({running:false,lastSummary:'',lastOutcome:'SUCCESS',lastAtMs:0,consecutiveFailures:0,nextAtMs:0,
      dryRunOnly:true,stuck:null,gatedCount:2,syncConfigured:true,protocol:visibleV2(db)})
    expect(h.labels()).toContain('等待手机端升级')
    expect(h.labels()).toContain('2 条改动暂缓发送')
  })
  test('同步没开/没配置时托盘不显示协商状态；配置齐全才显示',()=>{
    const base={running:false,lastSummary:'',lastOutcome:'NEVER' as const,lastAtMs:0,consecutiveFailures:0,nextAtMs:0,
      dryRunOnly:true,stuck:null}
    tray.create()
    tray.updateSync({...base,syncConfigured:false,protocol:visibleV2(db)})
    expect(h.labels()).not.toContain('等待手机端升级')
    expect(h.labels()).not.toContain('正在连接手机端')
    tray.updateSync({...base,syncConfigured:true,protocol:visibleV2(db)})
    expect(h.labels()).toContain('等待手机端升级')
  })
  test('今天跨归属：安排今天或截止不晚于今天；排除记录、闭环和非到期旧安排', () => {
    add('work-plan', '2026-09-30', null)
    add('daily-plan', '2026-09-30', '2026-10-05', 'FOLLOW_UP', 'WORK_TASK', 'daily')
    add('issue-plan', '2026-09-30', '2026-09-29', 'OPEN', 'SITE_ISSUE')
    add('done', '2026-09-30', '2026-09-30', 'DONE')
    add('record', '2026-09-30', null, 'OPEN', 'WORK_NOTE')
    add('due-only', null, '2026-09-30')
    add('future-plan-overdue', '2026-10-05', '2026-09-29')
    add('overdue-record', null, '2026-09-29', 'OPEN', 'WORK_NOTE')
    add('yesterday', '2026-09-29', null)
    add('tomorrow', '2026-10-01', null)
    tray.create()
    expect(h.labels()).toContain('今天 5 · 已逾期 2')
  })

  test.each([
    ['2026-09-30T00:30:00Z', '2026-09-30'],
    ['2026-09-30T16:30:00Z', '2026-10-01'],
    ['2026-12-31T16:30:00Z', '2027-01-01'],
  ])('机器洛杉矶时区的 %s 用 +08:00 业务日 %s', (instant, day) => {
    vi.setSystemTime(new Date(instant))
    add('business-day', day, null, 'OPEN', 'WORK_TASK', 'daily')
    add('local-date-only', instant.slice(0, 10) < day ? instant.slice(0, 10) : '2026-09-29', null)
    tray.create()
    expect(h.labels()).toContain('今天 1')
  })

  test('安排日和状态修改后 refresh 更新今天件数，已逾期仍保留原截止口径', () => {
    add('planned', '2026-09-30', '2026-09-29')
    add('unplanned-overdue', null, '2026-09-29')
    tray.create()
    expect(h.labels()).toContain('今天 2 · 已逾期 2')
    db.run("UPDATE items SET canonical_status='DONE' WHERE id='planned'")
    tray.refresh()
    expect(h.labels()).toContain('今天 1 · 已逾期 1')
    db.run("UPDATE items SET my_day_date='2026-09-30' WHERE id='unplanned-overdue'")
    tray.refresh()
    expect(h.labels()).toContain('今天 1 · 已逾期 1')
  })
})
