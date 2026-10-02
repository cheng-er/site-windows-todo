/* 批次 6：提醒卡片调度 —— 纯逻辑部分
 *
 * 本批把「系统通知」换成「自己的置顶卡片」，调度面跟着扩成四条：
 *   · 再响账本（弹了没理会 → 隔几分钟再弹，上限后转「没回应」标记）
 *   · 稍后账本（用户选的延后时刻，**不改 remind_at**）
 *   · 开机补弹（7 天窗口内没弹过的，合并成一张卡；取代原「只补一天」）
 *   · 早上汇总（每天一次、中午前补弹的口径）
 *   · 设置读写（meta 键值，本机、不同步）
 *
 * 全部可测——因为它们不碰 Electron。卡片窗口本身测不了的部分
 * （置顶、焦点）在 main 侧用桩窗口验。
 */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { makeHarness } from './helpers.ts'
import {
  DEFAULT_REMINDER_SETTINGS,
  loadReminderSettings, saveReminderSettings,
  snoozeLabel, resolveSnooze,
  addSnooze, removeSnooze, dueSnoozes,
  putPending, loadPendingReminders, advancePending,
  addUnanswered, unansweredIds, clearUnanswered, pruneUnanswered,
  findDueReminders, findMissedReminders, markFired, MISSED_WINDOW_MS,
  morningDue, morningSummary, markMorningShown,
  cardItem,
} from '../src/reminders.ts'

/* 业务时区 +08:00。`biz` 用业务日表面时刻构造真毫秒值：
 *   biz('2026-02-02', '08:00') = 2026-02-02T08:00:00+08:00 = 2026-02-02T00:00:00Z */
const biz = (day: string, hm = '00:00'): number => Date.parse(`${day}T${hm}:00+08:00`)
const bizIso = (day: string, hm: string): string => new Date(biz(day, hm)).toISOString()
const NOW_MS = biz('2026-02-02', '18:00')
const MIN = 60_000

/** 插一条带提醒的事项，走种子而不是 RPC——这些测试不验 patch 路径。 */
function seedRemind(h: ReturnType<typeof makeHarness>, remindAt: string | null, patch: {
  text?: string; status?: string; type?: string; myDayDate?: string; dueAt?: string; domain?: string
} = {}): string {
  const id = h.seed({ text: patch.text ?? '要提醒的', status: patch.status, type: patch.type, myDayDate: patch.myDayDate, dueAt: patch.dueAt })
  if (remindAt !== null) db_setRemind(h, id, remindAt)
  if (patch.domain) h.db.run('UPDATE items SET domain = ? WHERE id = ?', patch.domain, id)
  return id
}

function db_setRemind(h: ReturnType<typeof makeHarness>, id: string, remindAt: string | null): void {
  h.db.run('UPDATE items SET remind_at = ? WHERE id = ?', remindAt, id)
}

/* ── 设置 ─────────────────────────────────────────────────── */

describe('提醒设置', () => {
  test('没写过 → 默认值（每 5 分钟再响、最多 3 次、稍后 5 项、汇总 08:00 开、系统通知开）', () => {
    const h = makeHarness()
    const s = loadReminderSettings(h.db)
    assert.deepEqual(s, DEFAULT_REMINDER_SETTINGS)
    assert.equal(s.renotifyEveryMin, 5)
    assert.equal(s.renotifyMax, 3)
    assert.equal(s.snooze.length, 5)
    assert.equal(s.morningAt, '08:00')
    assert.equal(s.morningOn, true)
    assert.equal(s.osNotify, true)
  })

  test('写一部分 → 其余保持默认；再读回来是合并后的', () => {
    const h = makeHarness()
    const after = saveReminderSettings(h.db, { renotifyEveryMin: 10, morningAt: '07:30', morningOn: false, osNotify: false })
    assert.equal(after.renotifyEveryMin, 10)
    assert.equal(after.renotifyMax, 3)
    assert.equal(after.morningAt, '07:30')
    assert.equal(after.morningOn, false)
    assert.equal(after.osNotify, false)
    assert.deepEqual(loadReminderSettings(h.db), after)
  })

  test('meta 里的值坏了 → 回默认，不把应用卡死', () => {
    const h = makeHarness()
    h.db.run("INSERT INTO meta (k, v) VALUES ('reminder_settings', '{烂掉了')")
    assert.deepEqual(loadReminderSettings(h.db), DEFAULT_REMINDER_SETTINGS)
  })

  test('越界与非法值夹回合法范围', () => {
    const h = makeHarness()
    const s = saveReminderSettings(h.db, { renotifyEveryMin: 0, renotifyMax: 999, morningAt: '25:99' })
    assert.ok(s.renotifyEveryMin >= 1)
    assert.ok(s.renotifyMax <= 10)
    assert.match(s.morningAt, /^([01]\d|2[0-3]):[0-5]\d$/)
  })

  test('稍后选项整体非法 → 回默认 5 项', () => {
    const h = makeHarness()
    const s = saveReminderSettings(h.db, { snooze: [{ kind: 'bogus' }, 42, null] as never })
    assert.deepEqual(s.snooze, DEFAULT_REMINDER_SETTINGS.snooze)
  })

  test('稍后选项可以改（比如换成 20 分钟）', () => {
    const h = makeHarness()
    const snooze = [
      { kind: 'minutes', minutes: 20 }, { kind: 'minutes', minutes: 30 },
      { kind: 'minutes', minutes: 60 }, { kind: 'todayAt', hour: 20, minute: 0 },
      { kind: 'tomorrowAt', hour: 9, minute: 0 },
    ] as const
    const s = saveReminderSettings(h.db, { snooze: [...snooze] as never })
    assert.equal(s.snooze[0]!.kind, 'minutes')
    assert.equal((s.snooze[0] as { minutes: number }).minutes, 20)
  })
})

describe('稍后选项的标签与时刻', () => {
  test('标签按形态走', () => {
    assert.equal(snoozeLabel({ kind: 'minutes', minutes: 10 }, NOW_MS), '10 分钟')
    assert.equal(snoozeLabel({ kind: 'minutes', minutes: 60 }, NOW_MS), '1 小时')
    /* NOW_MS = 当天 18:00，20:00 还没过 → 今晚 */
    assert.equal(snoozeLabel({ kind: 'todayAt', hour: 20, minute: 0 }, NOW_MS), '今晚 20:00')
    assert.equal(snoozeLabel({ kind: 'tomorrowAt', hour: 9, minute: 0 }, NOW_MS), '明早 9:00')
    assert.equal(snoozeLabel({ kind: 'tomorrowAt', hour: 14, minute: 30 }, NOW_MS), '明天 14:30')
  })

  /* 返工 r2-C1（终验已接受遗留）：标签函数收当前时刻——
   * todayAt 的钟点已经过了，目标是「明天那钟点」，标签不许还写「今晚/今天」。 */
  test('todayAt 过了那个钟点 → 标签跟到明天（明晚/明天/明早）', () => {
    const at = (hm: string): number => biz('2026-02-02', hm)
    assert.equal(snoozeLabel({ kind: 'todayAt', hour: 20, minute: 0 }, at('19:00')), '今晚 20:00')
    assert.equal(snoozeLabel({ kind: 'todayAt', hour: 20, minute: 0 }, at('20:00')), '明晚 20:00')
    assert.equal(snoozeLabel({ kind: 'todayAt', hour: 20, minute: 0 }, at('21:00')), '明晚 20:00')
    assert.equal(snoozeLabel({ kind: 'todayAt', hour: 14, minute: 30 }, at('10:00')), '今天 14:30')
    assert.equal(snoozeLabel({ kind: 'todayAt', hour: 14, minute: 30 }, at('15:00')), '明天 14:30')
    assert.equal(snoozeLabel({ kind: 'todayAt', hour: 9, minute: 0 }, at('08:00')), '今天 9:00')
    assert.equal(snoozeLabel({ kind: 'todayAt', hour: 9, minute: 0 }, at('10:00')), '明早 9:00')
    /* minutes / tomorrowAt 与时刻无关 */
    assert.equal(snoozeLabel({ kind: 'tomorrowAt', hour: 9, minute: 0 }, at('23:00')), '明早 9:00')
  })

  test('minutes：此刻 + N 分钟', () => {
    assert.equal(resolveSnooze({ kind: 'minutes', minutes: 10 }, NOW_MS), NOW_MS + 10 * MIN)
  })

  test('todayAt：今天那个钟点还没过就落今天', () => {
    // 现在 18:00，今晚 20:00 → 今天 20:00
    assert.equal(resolveSnooze({ kind: 'todayAt', hour: 20, minute: 0 }, NOW_MS), biz('2026-02-02', '20:00'))
  })

  test('todayAt：那个钟点已经过了就落明天（不然等于没有稍后）', () => {
    assert.equal(resolveSnooze({ kind: 'todayAt', hour: 9, minute: 0 }, NOW_MS), biz('2026-02-03', '09:00'))
  })

  test('tomorrowAt：明天那个钟点', () => {
    assert.equal(resolveSnooze({ kind: 'tomorrowAt', hour: 9, minute: 0 }, NOW_MS), biz('2026-02-03', '09:00'))
  })
})

/* ── 稍后账本 ─────────────────────────────────────────────── */

describe('稍后账本', () => {
  test('到点的稍后会被找出来，remind_at 原封不动', () => {
    const h = makeHarness()
    const id = seedRemind(h, bizIso('2026-02-02', '15:00'))
    addSnooze(h.db, { itemId: id, untilMs: NOW_MS - MIN, remindAt: bizIso('2026-02-02', '15:00') })
    const due = dueSnoozes(h.db, NOW_MS)
    assert.equal(due.length, 1)
    assert.equal(due[0]!.itemId, id)
    /* 关键：事项的 remind_at 没动过。改了会同步到手机——
     * 电脑上的「稍后」不该惊动手机端（任务单 §3.1）。 */
    assert.equal(h.db.get<{ remind_at: string }>('SELECT remind_at FROM items WHERE id = ?', id)!.remind_at,
      bizIso('2026-02-02', '15:00'))
  })

  test('没到点的不出来', () => {
    const h = makeHarness()
    const id = seedRemind(h, bizIso('2026-02-02', '15:00'))
    addSnooze(h.db, { itemId: id, untilMs: NOW_MS + 10 * MIN, remindAt: bizIso('2026-02-02', '15:00') })
    assert.equal(dueSnoozes(h.db, NOW_MS).length, 0)
  })

  test('失效条目不弹：事项删了 / remind_at 改了 / 已闭环', () => {
    const h = makeHarness()
    const a = seedRemind(h, bizIso('2026-02-02', '15:00'), { text: '会被删' })
    const b = seedRemind(h, bizIso('2026-02-02', '15:00'), { text: '会改提醒' })
    const c = seedRemind(h, bizIso('2026-02-02', '15:00'), { text: '会做完', status: 'OPEN' })
    for (const id of [a, b, c]) {
      addSnooze(h.db, { itemId: id, untilMs: NOW_MS - MIN, remindAt: bizIso('2026-02-02', '15:00') })
    }
    h.db.run('DELETE FROM items WHERE id = ?', a)
    db_setRemind(h, b, bizIso('2026-02-03', '09:00'))
    h.rpc.dispatch('items.toggleDone', { id: c })
    assert.equal(dueSnoozes(h.db, NOW_MS).length, 0)
  })

  test('removeSnooze 之后不再出来', () => {
    const h = makeHarness()
    const id = seedRemind(h, bizIso('2026-02-02', '15:00'))
    addSnooze(h.db, { itemId: id, untilMs: NOW_MS - MIN, remindAt: bizIso('2026-02-02', '15:00') })
    removeSnooze(h.db, id)
    assert.equal(dueSnoozes(h.db, NOW_MS).length, 0)
  })
})

/* ── 再响账本 ─────────────────────────────────────────────── */

describe('再响账本（没理会 → 再弹 → 没回应标记）', () => {
  const REMIND = bizIso('2026-02-02', '15:00')

  test('入队记账 shown=0；到点推进成第 1 次显示', () => {
    const h = makeHarness()
    const id = seedRemind(h, REMIND)
    putPending(h.db, { itemId: id, remindAt: REMIND, shown: 0, nextAtMs: 0 })
    /* shown=0 是「已入队还没显示」——不该被再响逻辑推进 */
    const first = advancePending(h.db, NOW_MS, 5, 3)
    assert.equal(first.ring.length, 0)
    assert.equal(first.unanswered.length, 0)
  })

  test('每次到点 → 重弹并累次；间隔按设置走', () => {
    const h = makeHarness()
    const id = seedRemind(h, REMIND)
    putPending(h.db, { itemId: id, remindAt: REMIND, shown: 1, nextAtMs: NOW_MS - 1 })
    const r = advancePending(h.db, NOW_MS, 5, 3)
    assert.equal(r.ring.length, 1)
    assert.equal(r.ring[0]!.shown, 2)
    assert.equal(r.ring[0]!.nextAtMs, NOW_MS + 5 * MIN)
    assert.equal(loadPendingReminders(h.db)[0]!.shown, 2)
  })

  test('没到点的不推进', () => {
    const h = makeHarness()
    const id = seedRemind(h, REMIND)
    putPending(h.db, { itemId: id, remindAt: REMIND, shown: 1, nextAtMs: NOW_MS + 10 * MIN })
    assert.equal(advancePending(h.db, NOW_MS, 5, 3).ring.length, 0)
  })

  test('响满上限 → 不再响，进「没回应」表', () => {
    const h = makeHarness()
    const id = seedRemind(h, REMIND)
    putPending(h.db, { itemId: id, remindAt: REMIND, shown: 3, nextAtMs: NOW_MS - 1 })
    const r = advancePending(h.db, NOW_MS, 5, 3)
    assert.equal(r.ring.length, 0)
    assert.deepEqual(r.unanswered.map(u => u.itemId), [id])
    assert.equal(loadPendingReminders(h.db).length, 0)
    assert.deepEqual(unansweredIds(h.db), [id])
  })

  test('失效条目（改了提醒 / 做完了 / 删了）清账不重弹', () => {
    const h = makeHarness()
    const a = seedRemind(h, REMIND, { text: '改了提醒' })
    const b = seedRemind(h, REMIND, { text: '做完了' })
    const gone = seedRemind(h, REMIND, { text: '删了' })
    for (const id of [a, b, gone]) {
      putPending(h.db, { itemId: id, remindAt: REMIND, shown: 1, nextAtMs: NOW_MS - 1 })
    }
    db_setRemind(h, a, bizIso('2026-02-03', '09:00'))
    h.rpc.dispatch('items.toggleDone', { id: b })
    h.db.run('DELETE FROM items WHERE id = ?', gone)
    const r = advancePending(h.db, NOW_MS, 5, 3)
    assert.equal(r.ring.length, 0)
    assert.equal(r.unanswered.length, 0)
    assert.equal(loadPendingReminders(h.db).length, 0)
  })

  test('自定义上限：max=1 时第一次就转没回应', () => {
    const h = makeHarness()
    const id = seedRemind(h, REMIND)
    putPending(h.db, { itemId: id, remindAt: REMIND, shown: 1, nextAtMs: NOW_MS - 1 })
    const r = advancePending(h.db, NOW_MS, 5, 1)
    assert.deepEqual(r.unanswered.map(u => u.itemId), [id])
  })
})

/* ── 没回应标记 ───────────────────────────────────────────── */

describe('没回应标记（清掉的三条路）', () => {
  const REMIND = bizIso('2026-02-02', '15:00')

  test('标上 → 读得到', () => {
    const h = makeHarness()
    const id = seedRemind(h, REMIND)
    addUnanswered(h.db, id, REMIND)
    assert.deepEqual(unansweredIds(h.db), [id])
  })

  test('途径一：改了提醒 → 标记自动掉（读时比对 remind_at）', () => {
    const h = makeHarness()
    const id = seedRemind(h, REMIND)
    addUnanswered(h.db, id, REMIND)
    h.rpc.dispatch('items.patch', { id, remindAt: bizIso('2026-02-03', '10:00') })
    assert.deepEqual(unansweredIds(h.db), [])
  })

  test('途径二：托盘点「看没回应的提醒」→ 清掉', () => {
    const h = makeHarness()
    const a = seedRemind(h, REMIND, { text: 'A' })
    const b = seedRemind(h, REMIND, { text: 'B' })
    addUnanswered(h.db, a, REMIND)
    addUnanswered(h.db, b, REMIND)
    clearUnanswered(h.db)
    assert.deepEqual(unansweredIds(h.db), [])
  })

  test('途径三：打开这条 → 只清那一条', () => {
    const h = makeHarness()
    const a = seedRemind(h, REMIND, { text: 'A' })
    const b = seedRemind(h, REMIND, { text: 'B' })
    addUnanswered(h.db, a, REMIND)
    addUnanswered(h.db, b, REMIND)
    clearUnanswered(h.db, [a])
    assert.deepEqual(unansweredIds(h.db), [b])
  })

  test('附加剔除：事项做完了或删了，标记不再显示', () => {
    const h = makeHarness()
    const a = seedRemind(h, REMIND, { text: '做完了' })
    const b = seedRemind(h, REMIND, { text: '删了' })
    addUnanswered(h.db, a, REMIND)
    addUnanswered(h.db, b, REMIND)
    h.rpc.dispatch('items.toggleDone', { id: a })
    h.db.run('DELETE FROM items WHERE id = ?', b)
    assert.deepEqual(unansweredIds(h.db), [])
  })
})

/* ── 开机补弹（合并） ─────────────────────────────────────── */

describe('开机补弹：7 天窗口内没弹过的', () => {
  test('最近 7 天内的旧提醒被找出来，超出的不进', () => {
    const h = makeHarness()
    const a = seedRemind(h, bizIso('2026-01-30', '10:00'), { text: '三天前的' })
    const b = seedRemind(h, bizIso('2026-02-02', '17:00'), { text: '一小时前的' })
    seedRemind(h, bizIso('2026-01-25', '10:00'), { text: '八天前的' })
    const missed = findMissedReminders(h.db, NOW_MS)
    assert.deepEqual(missed.map(m => m.itemId).toSorted(), [a, b].toSorted())
  })

  test('正好卡在窗口边上算进来', () => {
    const h = makeHarness()
    const edge = new Date(NOW_MS - MISSED_WINDOW_MS).toISOString()
    const id = seedRemind(h, edge, { text: '正好七天前' })
    assert.deepEqual(findMissedReminders(h.db, NOW_MS).map(m => m.itemId), [id])
  })

  test('已经弹过的不进合并（记在 reminder_fired 里的）', () => {
    const h = makeHarness()
    const id = seedRemind(h, bizIso('2026-02-02', '17:00'))
    markFired(h.db, { itemId: id, text: '', remindAt: bizIso('2026-02-02', '17:00') }, NOW_MS - MIN)
    assert.equal(findMissedReminders(h.db, NOW_MS).length, 0)
  })

  test('还没到的提醒不算错过', () => {
    const h = makeHarness()
    seedRemind(h, bizIso('2026-02-02', '20:00'), { text: '今晚的' })
    assert.equal(findMissedReminders(h.db, NOW_MS).length, 0)
  })

  test('已做完的照样进合并——但带 done 标记，界面上只给「知道了」', () => {
    const h = makeHarness()
    const id = seedRemind(h, bizIso('2026-02-02', '17:00'), { text: '已经做完的' })
    h.rpc.dispatch('items.toggleDone', { id })
    const missed = findMissedReminders(h.db, NOW_MS)
    assert.equal(missed.length, 1)
    assert.equal(missed[0]!.done, true)
  })

  test('超过 24 小时的行带 over24h', () => {
    const h = makeHarness()
    seedRemind(h, bizIso('2026-02-01', '10:00'), { text: '昨天早上的' })   // 32 小时前
    seedRemind(h, bizIso('2026-02-02', '17:30'), { text: '半小时前的' })
    const missed = findMissedReminders(h.db, NOW_MS)
    const byText = new Map(missed.map(m => [m.text, m]))
    assert.equal(byText.get('昨天早上的')!.over24h, true)
    assert.equal(byText.get('半小时前的')!.over24h, false)
  })

  test('非法提醒时间不炸，跳过', () => {
    const h = makeHarness()
    const id = h.seed({ text: '坏提醒' })
    h.db.run("UPDATE items SET remind_at = '不是时间' WHERE id = ?", id)
    assert.equal(findMissedReminders(h.db, NOW_MS).length, 0)
  })

  test('排最近的在前（合并卡顺序）', () => {
    const h = makeHarness()
    seedRemind(h, bizIso('2026-01-31', '09:00'), { text: '更早的' })
    seedRemind(h, bizIso('2026-02-02', '17:00'), { text: '更近的' })
    const missed = findMissedReminders(h.db, NOW_MS)
    assert.deepEqual(missed.map(m => m.text), ['更近的', '更早的'])
  })
})

/* ── 早上汇总 ─────────────────────────────────────────────── */

describe('早上汇总', () => {
  test('到点（默认 08:00）该弹', () => {
    const h = makeHarness()
    assert.equal(morningDue(h.db, biz('2026-02-02', '08:00')), true)
  })

  test('没到点不弹', () => {
    const h = makeHarness()
    assert.equal(morningDue(h.db, biz('2026-02-02', '07:59')), false)
  })

  test('当天中午前启动 → 补弹一次', () => {
    const h = makeHarness()
    assert.equal(morningDue(h.db, biz('2026-02-02', '11:30')), true)
  })

  test('过了中午不补', () => {
    const h = makeHarness()
    assert.equal(morningDue(h.db, biz('2026-02-02', '12:30')), false)
  })

  test('每天最多一次：记过之后今天不再弹', () => {
    const h = makeHarness()
    assert.equal(morningDue(h.db, biz('2026-02-02', '08:00')), true)
    markMorningShown(h.db, biz('2026-02-02', '08:00'))
    assert.equal(morningDue(h.db, biz('2026-02-02', '09:00')), false)
    /* 换一天照样弹 */
    assert.equal(morningDue(h.db, biz('2026-02-03', '08:00')), true)
  })

  test('开关关着就不弹', () => {
    const h = makeHarness()
    saveReminderSettings(h.db, { morningOn: false })
    assert.equal(morningDue(h.db, biz('2026-02-02', '08:00')), false)
  })

  test('改了钟点按新的走', () => {
    const h = makeHarness()
    saveReminderSettings(h.db, { morningAt: '09:30' })
    assert.equal(morningDue(h.db, biz('2026-02-02', '09:00')), false)
    assert.equal(morningDue(h.db, biz('2026-02-02', '09:30')), true)
  })

  test('汇总口径：今天的件数跨归属；截止与提醒钟点；之前没做完的', () => {
    const h = makeHarness()
    seedRemind(h, null, { text: '今天的工程', myDayDate: '2026-02-02' })
    seedRemind(h, null, { text: '今天的日常', myDayDate: '2026-02-02', domain: 'daily' })
    seedRemind(h, null, { text: '今天已闭环', myDayDate: '2026-02-02', status: 'DONE' })
    seedRemind(h, bizIso('2026-02-02', '15:00'), { text: '今天有提醒', myDayDate: '2026-02-02', dueAt: '2026-02-02' })
    seedRemind(h, bizIso('2026-02-02', '16:30'), { text: '今天另一条提醒' })
    seedRemind(h, bizIso('2026-02-03', '09:00'), { text: '明天的提醒不算今天' })
    seedRemind(h, null, { text: '昨天安排没做完', myDayDate: '2026-02-01', dueAt: '2026-02-01' })
    seedRemind(h, null, { text: '昨天的记录不算事', myDayDate: '2026-02-01', type: 'WORK_NOTE' })
    seedRemind(h, null, { text: '未到期的旧安排', myDayDate: '2026-02-01', dueAt: '2026-02-05' })
    seedRemind(h, null, { text: '截止今天没安排', dueAt: '2026-02-02', domain: 'daily' })
    seedRemind(h, null, { text: '未来计划但已逾期', myDayDate: '2026-02-05', dueAt: '2026-02-01' })
    const s = morningSummary(h.db, biz('2026-02-02', '08:00'))
    assert.equal(s.todayCount, 6)              // 今天安排 + 已到期；跨归属，闭环和记录不算
    assert.equal(s.dueTodayCount, 2)
    assert.deepEqual(s.remindTimes, ['15:00', '16:30'])
    assert.deepEqual(s.carried.map(c => c.text), ['未到期的旧安排'])
    assert.equal(s.carried[0]!.dueAt, '2026-02-05')
  })
})

/* ── 卡片渲染数据 ─────────────────────────────────────────── */

describe('卡片数据', () => {
  test('cardItem 给出弹卡要渲染的字段', () => {
    const h = makeHarness()
    const id = seedRemind(h, bizIso('2026-02-02', '15:00'),
      { text: '给监理回电话', myDayDate: '2026-02-02', dueAt: '2026-02-02', domain: 'daily' })
    const it = cardItem(h.db, id)
    assert.equal(it!.text, '给监理回电话')
    assert.equal(it!.type, 'WORK_TASK')
    assert.equal(it!.domain, 'daily')
    assert.equal(it!.planDate, '2026-02-02')
    assert.equal(it!.dueAt, '2026-02-02')
    assert.equal(it!.remindMs, biz('2026-02-02', '15:00'))
    assert.equal(it!.status, 'OPEN')
  })

  test('没有这条 → null（服务按失效处理）', () => {
    const h = makeHarness()
    assert.equal(cardItem(h.db, 'ghost'), null)
  })
})

/* ── 返工 r2（终验 D 项） ───────────────────────────────── */

describe('返工 r2', () => {
  /* D3：已弹/已处理记录以「事项 + 那一次的 remind_at」为键——
   * 同一事项把提醒换到新的时刻，新时刻必须被当成没弹过。 */
  test('r2-D3：改提醒后新时刻照常算「该弹」，旧 fired 记不认新时刻', () => {
    const h = makeHarness()
    const id = seedRemind(h, bizIso('2026-02-02', '15:00'), { text: '要提醒的' })
    const first = findDueReminders(h.db, new Date(NOW_MS).toISOString(), { nowMs: NOW_MS })
    assert.deepEqual(first.map(r => r.itemId), [id])
    markFired(h.db, first[0]!, NOW_MS)
    /* 同一时刻再查 → 弹过，不重复 */
    assert.equal(findDueReminders(h.db, new Date(NOW_MS).toISOString(), { nowMs: NOW_MS }).length, 0)
    /* 换到新的已到点时刻 → 新 (id, remind_at) 没弹过 → 照常出现 */
    db_setRemind(h, id, bizIso('2026-02-02', '17:00'))
    const second = findDueReminders(h.db, new Date(NOW_MS).toISOString(), { nowMs: NOW_MS })
    assert.deepEqual(second.map(r => ({ id: r.itemId, at: r.remindAt })),
      [{ id, at: bizIso('2026-02-02', '17:00') }])
  })

  /* D2：「没回应」标记和托盘小点读同一份账——remind_at 一改/一清/事项没了/做完了，
   * 写路径（pruneUnanswered）真删账，返回值告诉服务去刷托盘。 */
  test('r2-D2：pruneUnanswered 清掉失效标记并返回被清的 id', () => {
    const h = makeHarness()
    const a = seedRemind(h, bizIso('2026-02-02', '15:00'), { text: '改提醒的' })
    const b = seedRemind(h, bizIso('2026-02-02', '15:00'), { text: '清提醒的' })
    const c = seedRemind(h, bizIso('2026-02-02', '15:00'), { text: '做完的' })
    const d = seedRemind(h, bizIso('2026-02-02', '15:00'), { text: '删掉的' })
    const keep = seedRemind(h, bizIso('2026-02-02', '15:00'), { text: '没动过的' })
    for (const id of [a, b, c, d, keep]) addUnanswered(h.db, id, bizIso('2026-02-02', '15:00'))

    db_setRemind(h, a, bizIso('2026-02-03', '09:00'))   // 改提醒
    db_setRemind(h, b, null)                            // 清提醒
    h.rpc.dispatch('items.toggleDone', { id: c })       // 做完了
    h.db.run('DELETE FROM items WHERE id = ?', d)       // 删了

    const removed = pruneUnanswered(h.db)
    assert.deepEqual(new Set(removed), new Set([a, b, c, d]))
    assert.deepEqual(unansweredIds(h.db), [keep])
    /* 再清一次是空操作——账真的被删了，不是每次读时现过滤 */
    assert.deepEqual(pruneUnanswered(h.db), [])
  })
})
