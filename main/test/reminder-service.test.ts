/* 提醒服务桩测 —— 窗口/通知/主窗全用桩，跑真内存库
 *
 * 守的是编排：队列、再响、稍后、合并卡、早上汇总、
 * 以及最要紧的一条——**弹卡片全程不碰主窗口**（focusItem spy 恒 0）。
 * 纯逻辑口径（7 天窗口、汇总统计那些）在 core/test/reminders-b6.test.ts。
 */

import { describe, it, expect, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { openDb, type Db } from '@core/db.ts'
import { ItemService } from '@core/service/items.ts'
import { loadReminderSettings, saveReminderSettings, loadPendingReminders } from '@core/reminders.ts'
import {
  ReminderService, type CardWindowLike, type CardWinHandlers, type ReminderDeps,
} from '../src/reminder-service.ts'
import type { ReminderCardView } from '@core/reminders.ts'
import { Rpc, type Services } from '@core/rpc.ts'

/* ── 假时钟与桩 ─────────────────────────────────────────────── */

let NOW = new Date('2025-06-16T08:30:00+08:00').getTime()
const advance = (ms: number): void => { NOW += ms }
const MIN = 60_000

const SCHEMA_DIR = join(__dirname, '../../core/schema')
function makeDb(): Db {
  const db = openDb(':memory:')
  db.exec(readFileSync(join(SCHEMA_DIR, '001-init.sql'), 'utf8'))
  return db
}

describe('v4 Q1/Q2/Q3/Q5 reschedule 经本机 RPC 到真 ItemService', () => {
  beforeEach(() => { NOW = new Date('2025-06-16T08:30:00+08:00').getTime() })
  it.each([true, false])('正常/例外提醒 %s，哪天做跨截止不延期，截止原样，处理卡片', aligned => {
    const rig = makeRig()
    insertItem(rig.db, { id: 'move', myDay: aligned ? '2025-06-16' : '2025-06-15', dueAt: '2025-06-15', remindAt: '2025-06-16 08:30:00' })
    rig.svc.start(); rig.svc.tick()
    const card = rig.svc.state()
    expect(card.kind).toBe('due')
    const rpc = new Rpc({ reminders: rig.svc } as Services)
    const input = { cardId: card.kind === 'due' ? card.cardId : '', action: 'reschedule', id: 'move', planDate: '2025-06-20', remindAt: aligned ? '2025-06-20 08:30:00' : '2025-06-16 08:30:00' }
    expect(rpc.dispatch('reminders.act', input)).toEqual({ ok: true })
    const row = rig.db.get<{ my_day_date: string; remind_at: string; due_at: string }>('SELECT my_day_date,remind_at,due_at FROM items WHERE id=?', 'move')!
    expect(row.my_day_date).toBe('2025-06-20')
    expect(Date.parse(row.remind_at)).toBe(Date.parse((aligned ? '2025-06-20' : '2025-06-16') + 'T08:30:00+08:00'))
    expect(row.due_at).toBe('2025-06-15')
    expect(rig.svc.state()).toEqual({ kind: 'none' })
    expect(loadPendingReminders(rig.db)).toEqual([])
    expect(rig.focused).toEqual([])
    expect(rpc.dispatch('reminders.act', input)).toEqual({ ok: true })
    expect(rig.db.all("SELECT * FROM timeline WHERE action='delay'")).toHaveLength(0)
    rig.svc.stop(); rig.db.close()
  })
  it('以后再说清提醒；陈旧卡、缺字段、非法钟点、远程调用均不能改数据', () => {
    const rig = makeRig()
    insertItem(rig.db, { id: 'move', myDay: '2025-06-16', dueAt: '2025-06-15', remindAt: '2025-06-16 08:30:00' })
    rig.svc.start(); rig.svc.tick()
    const card = rig.svc.state() as Extract<ReminderCardView, { kind: 'due' }>
    const rpc = new Rpc({ reminders: rig.svc } as Services)
    const input = { cardId: card.cardId, action: 'reschedule', id: 'move', planDate: null, remindAt: null }
    expect(() => rpc.dispatch('reminders.act', input, 'remote')).toThrow()
    expect(() => rpc.dispatch('reminders.act', { ...input, remindAt: '25:61' })).toThrow()
    expect(() => rpc.dispatch('reminders.act', { ...input, planDate: undefined })).toThrow()
    expect(rpc.dispatch('reminders.act', { ...input, cardId: 'stale' })).toEqual({ ok: true })
    expect(rig.db.get<{ my_day_date: string }>('SELECT my_day_date FROM items WHERE id=?', 'move')!.my_day_date).toBe('2025-06-16')
    rpc.dispatch('reminders.act', input)
    expect(rig.db.get('SELECT my_day_date,remind_at,due_at FROM items WHERE id=?', 'move')).toEqual({ my_day_date: null, remind_at: null, due_at: '2025-06-15' })
    rig.svc.stop(); rig.db.close()
  })
})

/* 插一条提醒卡用的最小事项（服务自己查 items 表） */
function insertItem(db: Db, p: {
  id: string; text?: string; remindAt?: string | null; status?: string
  type?: string; domain?: string; myDay?: string | null; dueAt?: string | null
}): void {
  db.run(
    `INSERT INTO items (id, canonical_type, canonical_status, text, business_date,
       created_by, created_at_ms, updated_at_ms, status_updated_at_ms,
       due_at, remind_at, my_day_date, domain, photos, tags)
     VALUES (?, ?, ?, ?, ?, 'pc', ?, ?, ?, ?, ?, ?, ?, '[]', '[]')`,
    p.id, p.type ?? 'WORK_TASK', p.status ?? 'OPEN', p.text ?? p.id,
    '2025-06-16', NOW, NOW, NOW,
    p.dueAt ?? null, p.remindAt ?? null, p.myDay ?? null, p.domain ?? 'work',
  )
}

/* 桩卡片窗：记调用、记推过的视图。销毁用 handlers.onClosed 模拟。 */
class StubWin implements CardWindowLike {
  calls: string[] = []
  sent: ReminderCardView[] = []
  /** 「reminder:theme」通道推过的主题偏好（r2-D4） */
  themes: string[] = []
  loading = false
  destroyed = false
  visible = false
  bounds: { x: number; y: number; width: number; height: number } | null = null
  h: CardWinHandlers
  constructor(h: CardWinHandlers) { this.h = h }
  isDestroyed(): boolean { return this.destroyed }
  isVisible(): boolean { return this.visible }
  show(): void { this.visible = true; this.calls.push('show') }
  showInactive(): void { this.visible = true; this.calls.push('showInactive') }
  hide(): void { this.visible = false; this.calls.push('hide') }
  focus(): void { this.calls.push('focus') }
  setAlwaysOnTop(f: boolean): void { this.calls.push(`aot:${f}`) }
  setBounds(b: { x: number; y: number; width: number; height: number }): void {
    this.bounds = b; this.calls.push(`bounds:${b.width}x${b.height}@${b.x},${b.y}`)
  }
  webContents = {
    send: (ch: string, p: unknown): void => {
      if (ch === 'reminder:theme') this.themes.push(p as string)
      else this.sent.push(p as ReminderCardView)
    },
    isLoading: (): boolean => this.loading,
  }
  kill(): void { this.destroyed = true; this.visible = false; this.h.onClosed() }
  loaded(): void { this.h.onLoad() }
}

const AREA = { x: 0, y: 0, width: 1920, height: 1040 }

interface Rig {
  db: Db
  svc: ReminderService
  wins: StubWin[]
  notifications: { title: string; body: string }[]
  /** 每条系统通知的点击回调（服务注入的 bringToFront） */
  notifyClicks: (() => void)[]
  focused: string[]
  myDayOpened: number
  trayDots: number[]
  broadcasts: number
  lastView(): ReminderCardView
  items: ItemService
}

function makeRig(patch?: Partial<ReminderDeps>): Rig {
  const db = makeDb()
  /* 汇总开关默认关着，跟早上相关的用例自己开——不然 08:30 的假时钟下
   * 每个 tick 都往队尾塞一张汇总卡，把断言搅浑。 */
  saveReminderSettings(db, { morningOn: false })
  let idSeq = 0
  const items = new ItemService({
    db,
    clock: { nowMs: () => NOW, today: () => '2025-06-16' },
    ids: { item: () => `i-${++idSeq}`, timeline: () => `t-${++idSeq}`, batch: () => `b-${++idSeq}` },
  })
  const wins: StubWin[] = []
  const notifications: Rig['notifications'] = []
  const notifyClicks: (() => void)[] = []
  const focused: string[] = []
  const trayDots: number[] = []
  let myDayOpened = 0, broadcasts = 0
  const svc = new ReminderService({
    db, items,
    createWin: (h) => { const w = new StubWin(h); wins.push(w); return w },
    notify: (n, onClick) => { notifications.push(n); notifyClicks.push(onClick) },
    focusItem: (id) => { focused.push(id) },
    openMyDay: () => { myDayOpened++ },
    trayDot: (n) => { trayDots.push(n) },
    broadcast: () => { broadcasts++ },
    workArea: () => AREA,
    nowMs: () => NOW,
    pollMs: 0,
    ...patch,
  })
  return {
    db, svc, wins, notifications, notifyClicks, focused, trayDots,
    get myDayOpened() { return myDayOpened },
    get broadcasts() { return broadcasts },
    items,
    lastView: () => wins.at(-1)!.sent.at(-1)!,
  }
}

const REMIND_1MIN_AGO = '2025-06-16 08:29:00'
const dueView = (r: Rig): Extract<ReminderCardView, { kind: 'due' }> => {
  const v = r.lastView()
  if (v.kind !== 'due') throw new Error(`expected due, got ${v.kind}`)
  return v
}

/* ═══════════════════════════════════════════════════════════ */

describe('reminder-service', () => {
  let r: Rig
  beforeEach(() => {
    NOW = new Date('2025-06-16T08:30:00+08:00').getTime()
    r = makeRig()
  })

  it('到点 → 弹普通卡：窗口显示、置顶、**不聚焦**、推了 due 视图（返工 r1）', () => {
    insertItem(r.db, { id: 'a', remindAt: REMIND_1MIN_AGO })
    r.svc.tick()
    const v = dueView(r)
    expect(v.item.itemId).toBe('a')
    expect(v.nth).toBe(1)
    const w = r.wins[0]!
    expect(w.visible).toBe(true)
    expect(w.calls).toContain('aot:true')
    /* 返工 r1：弹卡用 showInactive，全程不 focus——不抢别人正在敲的字 */
    expect(w.calls).toContain('showInactive')
    expect(w.calls).not.toContain('focus')
    /* 系统通知是附加件：开了就发一份 */
    expect(r.notifications).toHaveLength(1)
    expect(r.notifications[0]!.title).toBe('a')
    /* 主窗口一次都没被碰 */
    expect(r.focused).toHaveLength(0)
  })

  it('点系统通知 = 用户主动动作：卡片叫到最前并聚焦（r1 唯一允许的抢焦点路径）', () => {
    insertItem(r.db, { id: 'a', remindAt: REMIND_1MIN_AGO })
    r.svc.tick()
    const w = r.wins[0]!
    expect(w.calls).not.toContain('focus')          // 弹出阶段没抢过
    w.calls = []
    r.notifyClicks[0]!()                            // 通知 onClick → bringToFront
    expect(w.calls).toContain('focus')
    expect(w.calls).toContain('aot:true')
  })

  it('高度回报：窗口含四周 12px 出血，卡片边缘钉在距工作区 16px 处', () => {
    insertItem(r.db, { id: 'a', remindAt: REMIND_1MIN_AGO })
    r.svc.tick()
    r.svc.setHeight(200)
    /* x = 右缘 - 16 - 卡宽 460 - 出血 12；窗口高 = 内容报高（出血已含在内）；
     * 卡底 = y + h - 12 = 1040 - 16 ✓ */
    expect(r.wins[0]!.bounds).toEqual({ x: 1920 - 16 - 460 - 12, y: 1040 - 16 - 200 + 12, width: 484, height: 200 })
    r.svc.setHeight(300)
    expect(r.wins[0]!.bounds!.y).toBe(1040 - 16 - 300 + 12)   // 顶部让位，底部不动
  })

  it('「知道了」/Esc：卡片收掉，pending 清账', () => {
    insertItem(r.db, { id: 'a', remindAt: REMIND_1MIN_AGO })
    r.svc.tick()
    const v = dueView(r)
    r.svc.act({ cardId: v.cardId, action: 'ack' })
    expect(r.wins[0]!.visible).toBe(false)
    expect(loadPendingReminders(r.db)).toHaveLength(0)
    expect(r.svc.state().kind).toBe('none')
  })

  it('「稍后」：remind_at 不动、次数重算、到点再弹', () => {
    insertItem(r.db, { id: 'a', remindAt: REMIND_1MIN_AGO })
    r.svc.tick()
    const v = dueView(r)
    const before = r.db.get<{ remind_at: string }>('SELECT remind_at FROM items WHERE id=?', 'a')!
    r.svc.act({ cardId: v.cardId, action: 'snooze', option: 0 })   // 10 分钟
    expect(r.db.get<{ remind_at: string }>('SELECT remind_at FROM items WHERE id=?', 'a')!.remind_at)
      .toBe(before.remind_at)
    expect(loadPendingReminders(r.db)).toHaveLength(0)
    expect(r.wins[0]!.visible).toBe(false)
    advance(5 * MIN); r.svc.tick()
    expect(r.wins[0]!.visible).toBe(false)          // 还没到
    advance(5 * MIN + 1000); r.svc.tick()
    const v2 = dueView(r)
    expect(v2.nth).toBe(1)                          // 次数从头算
    expect(v2.cardId).not.toBe(v.cardId)
    expect(r.wins[0]!.visible).toBe(true)
  })

  it('再响：默认 5 分钟一次、共 3 次；第 3 次还没理 → 标「没回应」', () => {
    insertItem(r.db, { id: 'a', remindAt: REMIND_1MIN_AGO })
    r.svc.tick()
    const id1 = dueView(r).cardId
    advance(5 * MIN + 1); r.svc.tick()
    expect(dueView(r).nth).toBe(2)
    expect(dueView(r).cardId).toBe(id1)             // 同一张卡的再响，不换卡
    advance(5 * MIN + 1); r.svc.tick()
    expect(dueView(r).nth).toBe(3)
    advance(5 * MIN + 1); r.svc.tick()
    /* 响满 3 次：不再响，卡片收掉（不堵队列），进「没回应」＋托盘小点＋广播 */
    expect(r.svc.unanswered()).toEqual(['a'])
    expect(r.trayDots.at(-1)).toBe(1)
    expect(r.broadcasts).toBeGreaterThan(0)
    expect(r.wins[0]!.visible).toBe(false)
    expect(r.svc.state().kind).toBe('none')
    /* 后续周期不再推新帧 */
    const n = r.wins[0]!.sent.length
    advance(5 * MIN + 1); r.svc.tick()
    expect(r.wins[0]!.sent.length).toBe(n)
    expect(r.focused).toHaveLength(0)
  })

  it('「没回应」的清除路径：带 ids 清一条 / 不带全清（托盘）；已闭环的自动不算', () => {
    insertItem(r.db, { id: 'a', remindAt: REMIND_1MIN_AGO })
    insertItem(r.db, { id: 'b', remindAt: REMIND_1MIN_AGO })
    r.svc.tick()                                     // a 显示，b 排队
    /* a 晾满 3 次 → 没回应，卡收掉后 b 自动上位；b 再晾满 3 次 */
    advance(5 * MIN + 1); r.svc.tick(); advance(5 * MIN + 1); r.svc.tick()
    advance(5 * MIN + 1); r.svc.tick()
    expect(r.svc.unanswered()).toEqual(['a'])
    expect(dueView(r).item.itemId).toBe('b')
    advance(5 * MIN + 1); r.svc.tick(); advance(5 * MIN + 1); r.svc.tick()
    advance(5 * MIN + 1); r.svc.tick()
    expect(new Set(r.svc.unanswered())).toEqual(new Set(['a', 'b']))

    /* 路径一：带 ids 清（「在主窗口打开」/界面上点开） */
    r.svc.clearUnanswered({ ids: ['a'] })
    expect(r.svc.unanswered()).toEqual(['b'])
    /* 路径二：不带 ids 全清（托盘「看没回应的提醒」） */
    r.svc.clearUnanswered({})
    expect(r.svc.unanswered()).toEqual([])
    expect(r.trayDots.at(-1)).toBe(0)
    /* 路径三（remind_at 变更作废）在 core 测试里：unansweredIds 比对落空 */
  })

  it('两条同时到点：排队弹，页脚「还有 N 条」', () => {
    insertItem(r.db, { id: 'a', remindAt: REMIND_1MIN_AGO })
    insertItem(r.db, { id: 'b', remindAt: REMIND_1MIN_AGO })
    r.svc.tick()
    expect(dueView(r).moreCount).toBe(1)
    const first = dueView(r).cardId
    r.svc.act({ cardId: first, action: 'ack' })
    const v2 = dueView(r)
    expect(v2.moreCount).toBe(0)
    expect(v2.cardId).not.toBe(first)
    expect(r.wins[0]!.visible).toBe(true)           // 复用窗口直接换下一张
  })

  it('陈旧 cardId 的动作被丢掉（迟到点击不害下一张卡）', () => {
    insertItem(r.db, { id: 'a', remindAt: REMIND_1MIN_AGO })
    insertItem(r.db, { id: 'b', remindAt: REMIND_1MIN_AGO })
    r.svc.tick()
    const stale = dueView(r).cardId
    r.svc.act({ cardId: stale, action: 'ack' })
    const cur = dueView(r)                           // b 在显示
    r.svc.act({ cardId: stale, action: 'done' })     // a 的迟到 done
    expect(r.db.get('SELECT canonical_status FROM items WHERE id=?', 'b'))
      .toEqual({ canonical_status: 'OPEN' })
    expect(dueView(r).cardId).toBe(cur.cardId)       // b 的卡还在
  })

  it('「完成」：闭环走 ItemService；WORK_NOTE 不显示完成也不执行', () => {
    insertItem(r.db, { id: 'a', remindAt: REMIND_1MIN_AGO })
    r.svc.tick()
    r.svc.act({ cardId: dueView(r).cardId, action: 'done' })
    expect(r.db.get('SELECT canonical_status FROM items WHERE id=?', 'a'))
      .toEqual({ canonical_status: 'DONE' })

    insertItem(r.db, { id: 'n', type: 'WORK_NOTE', remindAt: REMIND_1MIN_AGO })
    r.svc.tick()
    const v = dueView(r)
    expect(v.item.closable).toBe(false)
    r.svc.act({ cardId: v.cardId, action: 'done' })  // 就算按了也不闭环
    expect(r.db.get('SELECT canonical_status FROM items WHERE id=?', 'n'))
      .toEqual({ canonical_status: 'OPEN' })
  })

  it('「在主窗口打开」：唯一一次碰主窗，且是用户动作触发的', () => {
    insertItem(r.db, { id: 'a', remindAt: REMIND_1MIN_AGO })
    r.svc.tick()
    r.svc.act({ cardId: dueView(r).cardId, action: 'open' })
    expect(r.focused).toEqual(['a'])
    expect(loadPendingReminders(r.db)).toHaveLength(0)
  })

  it('开机：上次还在响的卡重弹（shown 续上），响满的转「没回应」', () => {
    insertItem(r.db, { id: 'a', remindAt: '2025-06-16 08:00:00' })
    insertItem(r.db, { id: 'b', remindAt: '2025-06-16 08:00:00' })
    insertItem(r.db, { id: 'c', remindAt: '2025-06-16 08:00:00' })
    /* 手动把三条都写成「已弹过」，避免被 missed/due 收集抢走 */
    for (const id of ['a', 'b', 'c']) {
      r.db.run('INSERT INTO reminder_fired (item_id, remind_at, fired_ms) VALUES (?,?,?)',
        id, '2025-06-16 08:00:00', NOW - 30 * MIN)
    }
    /* a 显示过 2 次被杀 → 重弹按第 2 次续；b 响满 → 转没回应；c 入队未显示 → 重弹第 1 次 */
    r.db.run(`INSERT INTO meta (k,v) VALUES ('reminder_pending', ?)`, JSON.stringify([
      { itemId: 'a', remindAt: '2025-06-16 08:00:00', shown: 2, nextAtMs: NOW - 1000 },
      { itemId: 'b', remindAt: '2025-06-16 08:00:00', shown: 3, nextAtMs: NOW - 1000 },
      { itemId: 'c', remindAt: '2025-06-16 08:00:00', shown: 0, nextAtMs: 0 },
    ]))
    r.svc.bootTick()
    /* a 显示过 2 次、nextAt 已过 → 同一个 tick 里推进到第 3 次，卡面按 3 显示 */
    const aView = dueView(r)
    expect(aView.item.itemId).toBe('a')
    expect(aView.nth).toBe(3)
    expect(r.svc.unanswered()).toEqual(['b'])        // 响满的直接转标记
    r.svc.act({ cardId: aView.cardId, action: 'ack' })
    const cView = dueView(r)
    expect(cView.item.itemId).toBe('c')              // 入队未显示的恢复成第 1 次
    expect(cView.nth).toBe(1)
  })

  it('开机：两条错过的聚合成一张卡，卡片内容是收集时的快照', () => {
    insertItem(r.db, { id: 'old1', remindAt: '2025-06-15 09:00:00' })
    insertItem(r.db, { id: 'old2', remindAt: '2025-06-14 10:00:00', status: 'DONE' })
    r.svc.bootTick()
    const v = r.lastView()
    expect(v.kind).toBe('missed')
    if (v.kind === 'missed') {
      expect(v.rows.map(x => x.itemId)).toEqual(['old1', 'old2'])
      expect(v.rows[0]!.over24h).toBe(false)         // 23.5h 前
      expect(v.rows[1]!.over24h).toBe(true)
      expect(v.rows[1]!.done).toBe(true)
    }
    /* 合并卡不进再响账 */
    expect(loadPendingReminders(r.db)).toHaveLength(0)
  })

  it('合并卡行操作：行级稍后/完成/知道了，行空了整卡收场', () => {
    insertItem(r.db, { id: 'm1', remindAt: '2025-06-15 09:00:00' })
    insertItem(r.db, { id: 'm2', remindAt: '2025-06-15 10:00:00' })
    r.svc.bootTick()
    const v = r.lastView()
    if (v.kind !== 'missed') throw new Error('expected missed')
    r.svc.act({ cardId: v.cardId, action: 'snooze', itemId: 'm1', option: 0 })
    const v2 = r.lastView()
    if (v2.kind !== 'missed') throw new Error('expected missed')
    expect(v2.rows.map(x => x.itemId)).toEqual(['m2'])
    r.svc.act({ cardId: v2.cardId, action: 'ack', itemId: 'm2' })
    expect(r.wins[0]!.visible).toBe(false)
    /* m1 的稍后到点会按普通卡回来 */
    advance(10 * MIN + 1000); r.svc.tick()
    expect(dueView(r).item.itemId).toBe('m1')
  })

  it('早上汇总：到点弹一次、当天不再弹、过午不补', () => {
    saveReminderSettings(r.db, { morningOn: true })  // 默认 08:00，NOW=08:30 → 该弹
    const day = '2025-06-16'
    insertItem(r.db, { id: 't1', myDay: day })
    insertItem(r.db, { id: 't2', myDay: day, dueAt: day })
    r.svc.tick()
    const v = r.lastView()
    expect(v.kind).toBe('morning')
    if (v.kind === 'morning') {
      expect(v.summary.todayCount).toBe(2)
      expect(v.summary.dueTodayCount).toBe(1)
      expect(v.morningAt).toBe('08:00')
    }
    /* 当天再 tick 不弹 */
    r.svc.act({ cardId: (v as { cardId: string }).cardId, action: 'ack' })
    const n = r.wins[0]!.sent.length
    advance(60 * MIN); r.svc.tick()
    expect(r.wins[0]!.sent.length).toBe(n)
    /* 过午启动不补 */
    const r2 = makeRig()
    saveReminderSettings(r2.db, { morningOn: true })
    NOW = new Date('2025-06-16T13:00:00+08:00').getTime()
    r2.svc.bootTick()
    expect(r2.wins.length === 0 || r2.wins[0]!.sent.every(x => x.kind !== 'morning')).toBe(true)
  })

  it('早上汇总卡在 12 点前启动会补弹（上午才开机）', () => {
    NOW = new Date('2025-06-16T10:30:00+08:00').getTime()
    const r2 = makeRig()
    saveReminderSettings(r2.db, { morningOn: true })
    r2.svc.bootTick()
    expect(r2.lastView().kind).toBe('morning')
  })

  it('「看看我的一天」→ openMyDay（主窗动作），卡片收场', () => {
    saveReminderSettings(r.db, { morningOn: true })
    r.svc.tick()                                     // 触发 08:00 汇总
    const v = r.lastView()
    if (v.kind !== 'morning') throw new Error('expected morning')
    r.svc.act({ cardId: v.cardId, action: 'openMyDay' })
    expect(r.myDayOpened).toBe(1)
    expect(r.wins[0]!.visible).toBe(false)
    expect(r.focused).toHaveLength(0)                // 开我的一天 ≠ focusItem
  })

  it('窗口被外部销毁 = 「知道了」：pending 清账，队列继续', () => {
    insertItem(r.db, { id: 'a', remindAt: REMIND_1MIN_AGO })
    insertItem(r.db, { id: 'b', remindAt: REMIND_1MIN_AGO })
    r.svc.tick()
    r.wins[0]!.kill()                                // Alt+F4 之类
    expect(loadPendingReminders(r.db).some(p => p.itemId === 'a')).toBe(false)
    return new Promise<void>((resolve) => setTimeout(() => {
      expect(dueView(r).item.itemId).toBe('b')       // 新窗口弹下一张
      expect(r.wins).toHaveLength(2)
      resolve()
    }, 0))
  })

  it('等待期间事项被删：出队时跳过，弹下一张', () => {
    insertItem(r.db, { id: 'a', remindAt: REMIND_1MIN_AGO })
    insertItem(r.db, { id: 'gone', remindAt: REMIND_1MIN_AGO })
    r.svc.tick()
    expect(dueView(r).item.itemId).toBeDefined()
    /* 把当前显示的那条留着，把排队那条删掉 → ack 后直接收场 */
    const showing = dueView(r).item.itemId
    const queued = showing === 'a' ? 'gone' : 'a'
    r.db.run('DELETE FROM items WHERE id = ?', queued)
    r.svc.act({ cardId: dueView(r).cardId, action: 'ack' })
    expect(r.svc.state().kind).toBe('none')
  })

  it('显示着的卡被改提醒/做完 → 下轮 tick 自动收掉', () => {
    insertItem(r.db, { id: 'a', remindAt: REMIND_1MIN_AGO })
    r.svc.tick()
    r.db.run(`UPDATE items SET remind_at = '2025-06-17 09:00:00' WHERE id = 'a'`)
    r.svc.tick()
    expect(r.wins[0]!.visible).toBe(false)
    expect(r.svc.state().kind).toBe('none')
    expect(r.svc.unanswered()).toEqual([])
  })

  it('设置读写：默认值、白名单 patch、坏值钳位', () => {
    const s0 = r.svc.settings() as ReturnType<typeof loadReminderSettings> & { snoozeLabels: string[] }
    expect(s0.renotifyEveryMin).toBe(5)
    expect(s0.snoozeLabels).toEqual(['10 分钟', '30 分钟', '1 小时', '今晚 20:00', '明早 9:00'])
    r.svc.configure({ renotifyEveryMin: 0, renotifyMax: 99, morningOn: false })
    const s1 = loadReminderSettings(r.db)
    expect(s1.renotifyEveryMin).toBe(1)              // 钳到下界
    expect(s1.renotifyMax).toBe(10)
    expect(s1.morningOn).toBe(false)
  })

  it('卡片从不 focusItem：全流程后主窗定位调用为 0', () => {
    insertItem(r.db, { id: 'a', remindAt: REMIND_1MIN_AGO })
    insertItem(r.db, { id: 'old', remindAt: '2025-06-10 09:00:00' })
    r.svc.bootTick()
    r.svc.act({ cardId: r.lastView().cardId as string, action: 'ackAll' })
    advance(5 * MIN + 1); r.svc.tick()
    advance(16 * MIN); r.svc.tick()
    expect(r.focused).toHaveLength(0)
    expect(r.myDayOpened).toBe(0)
  })

  it('窗口加载中不丢视图：isLoading 时推不动，onLoad 补推', () => {
    const wins2: StubWin[] = []
    const r2 = makeRig({
      createWin: (h) => { const w = new StubWin(h); w.loading = true; wins2.push(w); return w },
    })
    insertItem(r2.db, { id: 'a', remindAt: REMIND_1MIN_AGO })
    r2.svc.tick()
    expect(wins2[0]!.sent).toHaveLength(0)           // loading 中推不进去
    wins2[0]!.loading = false
    wins2[0]!.loaded()                               // did-finish-load → 补推
    const v = wins2[0]!.sent.at(-1)!
    expect(v.kind === 'due' && v.item.itemId === 'a').toBe(true)
  })
})

/* ══ 返工 r2：终验 D 项复现（先看它失败再修） ══════════════════ */

describe('返工 r2（终验复现）', () => {
  let r: Rig
  beforeEach(() => {
    NOW = new Date('2025-06-16T08:30:00+08:00').getTime()
    r = makeRig()
  })

  /* D1：卡片显示期间事项被主界面/同步先完成，再点卡片「完成」不许把它重新打开。 */
  it('r2-D1：显示期间外部已完成 → 卡片「完成」保持 DONE，不重开', () => {
    insertItem(r.db, { id: 'a', remindAt: REMIND_1MIN_AGO })
    r.svc.tick()
    const v = dueView(r)
    r.items.toggleDone('a')                        // 主界面先完成（终验复现路径）
    expect(r.db.get('SELECT canonical_status FROM items WHERE id=?', 'a'))
      .toEqual({ canonical_status: 'DONE' })
    r.svc.act({ cardId: v.cardId, action: 'done' })
    /* 「完成」是设为完成——已经 DONE 的不许被 toggle 回 OPEN，卡片照样关掉 */
    expect(r.db.get('SELECT canonical_status FROM items WHERE id=?', 'a'))
      .toEqual({ canonical_status: 'DONE' })
    expect(r.svc.state().kind).toBe('none')
  })

  it('r2-D1：合并卡里的「完成」同样是设为完成', () => {
    insertItem(r.db, { id: 'm1', remindAt: '2025-06-15 09:00:00' })
    insertItem(r.db, { id: 'm2', remindAt: '2025-06-15 10:00:00' })
    r.svc.bootTick()
    const v = r.lastView()
    if (v.kind !== 'missed') throw new Error('expected missed')
    r.items.toggleDone('m1')                        // 行已被外部完成
    r.svc.act({ cardId: v.cardId, action: 'done', itemId: 'm1' })
    expect(r.db.get('SELECT canonical_status FROM items WHERE id=?', 'm1'))
      .toEqual({ canonical_status: 'DONE' })
    const v2 = r.lastView()
    if (v2.kind !== 'missed') throw new Error('expected missed')
    expect(v2.rows.map(x => x.itemId)).toEqual(['m2'])
  })

  /* D2：改提醒/清提醒之后，列表「没回应」与托盘小点读同一份账一起清。 */
  it('r2-D2：提醒改到明天 → 下一轮 tick 后标记和托盘小点同时归零', () => {
    insertItem(r.db, { id: 'a', remindAt: REMIND_1MIN_AGO })
    r.svc.tick()
    advance(5 * MIN + 1); r.svc.tick()
    advance(5 * MIN + 1); r.svc.tick()
    advance(5 * MIN + 1); r.svc.tick()
    expect(r.svc.unanswered()).toEqual(['a'])
    expect(r.trayDots.at(-1)).toBe(1)
    /* 复现：把提醒改到明天 */
    r.db.run(`UPDATE items SET remind_at = '2025-06-17 09:00:00' WHERE id = 'a'`)
    advance(31_000); r.svc.tick()
    expect(r.svc.unanswered()).toEqual([])
    expect(r.trayDots.at(-1)).toBe(0)              // 终验失败点：托盘还停在 1
  })

  it('r2-D2：清掉提醒（remind_at 置空）同样一起清', () => {
    insertItem(r.db, { id: 'a', remindAt: REMIND_1MIN_AGO })
    r.svc.tick()
    advance(5 * MIN + 1); r.svc.tick()
    advance(5 * MIN + 1); r.svc.tick()
    advance(5 * MIN + 1); r.svc.tick()
    expect(r.svc.unanswered()).toEqual(['a'])
    r.db.run(`UPDATE items SET remind_at = NULL WHERE id = 'a'`)
    r.svc.tick()
    expect(r.svc.unanswered()).toEqual([])
    expect(r.trayDots.at(-1)).toBe(0)
  })

  /* D3：卡显示期间改成已到点的新时刻——新 occurrence 必须照常弹。 */
  it('r2-D3：卡显示期间改到已到点的新时刻 → 新提醒照常弹出', () => {
    insertItem(r.db, { id: 'a', remindAt: REMIND_1MIN_AGO })
    r.svc.tick()
    const first = dueView(r)
    expect(first.nth).toBe(1)
    /* 复现：把提醒改成现在（已到点） */
    r.db.run(`UPDATE items SET remind_at = '2025-06-16 08:30:00' WHERE id = 'a'`)
    advance(1000); r.svc.tick()
    const v = r.lastView()
    if (v.kind !== 'due') throw new Error(`expected due, got ${v.kind}`)
    expect(v.item.itemId).toBe('a')
    expect(v.item.remindAt).toBe('2025-06-16 08:30:00')
    expect(v.nth).toBe(1)
    expect(v.cardId).not.toBe(first.cardId)
    /* fired 账与入队一致：后续 tick 不重弹 */
    const n = r.wins[0]!.sent.length
    advance(1000); r.svc.tick()
    expect(r.wins[0]!.sent.length).toBe(n)
  })

  it('r2-D3：卡显示期间改到未来时刻 → 收掉旧卡，新时刻到了才弹', () => {
    insertItem(r.db, { id: 'a', remindAt: REMIND_1MIN_AGO })
    r.svc.tick()
    expect(dueView(r).nth).toBe(1)
    r.db.run(`UPDATE items SET remind_at = '2025-06-16 08:40:00' WHERE id = 'a'`)
    r.svc.tick()
    expect(r.svc.state().kind).toBe('none')        // 旧时刻作废，卡收掉
    advance(9 * MIN); r.svc.tick()
    expect(r.svc.state().kind).toBe('none')        // 还没到点不弹
    advance(2 * MIN); r.svc.tick()                  // 到点
    const v = r.lastView()
    if (v.kind !== 'due') throw new Error(`expected due, got ${v.kind}`)
    expect(v.item.remindAt).toBe('2025-06-16 08:40:00')
    expect(v.nth).toBe(1)
  })

  /* D6：合并卡 / 早上汇总也按 osNotify 发附加系统通知。 */
  it('r2-D6：合并卡弹出时发通知「错过了 N 条提醒」，点击召回卡片', () => {
    insertItem(r.db, { id: 'm1', remindAt: '2025-06-15 09:00:00' })
    insertItem(r.db, { id: 'm2', remindAt: '2025-06-15 10:00:00' })
    r.svc.bootTick()
    expect(r.lastView().kind).toBe('missed')
    expect(r.notifications).toHaveLength(1)
    expect(r.notifications[0]!.title).toBe('错过了 2 条提醒')
    /* 点击通知 → 卡片叫到最前 */
    r.wins[0]!.visible = false
    r.notifyClicks[0]!()
    expect(r.wins[0]!.calls).toContain('focus')
  })

  it('r2-D6：早上汇总发通知「早上好，今天 N 件事」', () => {
    saveReminderSettings(r.db, { morningOn: true })
    insertItem(r.db, { id: 't1', myDay: '2025-06-16' })
    insertItem(r.db, { id: 't2', myDay: '2025-06-16' })
    r.svc.tick()
    expect(r.lastView().kind).toBe('morning')
    expect(r.notifications).toHaveLength(1)
    expect(r.notifications[0]!.title).toBe('早上好，今天 2 件事')
  })

  it('r2-D6：osNotify 关闭时三类卡都不发通知', () => {
    saveReminderSettings(r.db, { osNotify: false, morningOn: true })
    insertItem(r.db, { id: 'a', remindAt: REMIND_1MIN_AGO })
    insertItem(r.db, { id: 'old1', remindAt: '2025-06-15 09:00:00' })
    insertItem(r.db, { id: 'old2', remindAt: '2025-06-15 10:00:00' })
    insertItem(r.db, { id: 't1', myDay: '2025-06-16' })
    r.svc.bootTick()
    /* missed(2) + morning + 欠费 due 都该显示过，但通知一个不发 */
    expect(r.notifications).toHaveLength(0)
  })

  /* D4：每次弹卡都把主窗当前主题偏好推下去；偏好变了再推一次。 */
  it('r2-D4：弹卡推送当前主题偏好；pushTheme 跟随偏好变更', () => {
    let pref = 'light'
    const r2 = makeRig({ themePref: () => pref })
    insertItem(r2.db, { id: 'a', remindAt: REMIND_1MIN_AGO })
    r2.svc.tick()
    expect(r2.wins[0]!.themes.at(-1)).toBe('light')
    /* 主窗改成暖墨 → 服务被通知 → 卡片窗收到新偏好 */
    pref = 'dark'
    r2.svc.pushTheme()
    expect(r2.wins[0]!.themes.at(-1)).toBe('dark')
    /* 下一张卡再弹也读最新值 */
    pref = 'system'
    insertItem(r2.db, { id: 'b', remindAt: REMIND_1MIN_AGO })
    r2.svc.act({ cardId: dueView(r2).cardId, action: 'ack' })
    r2.svc.tick()
    expect(r2.wins[0]!.themes.at(-1)).toBe('system')
    expect(dueView(r2).item.itemId).toBe('b')
  })
})
