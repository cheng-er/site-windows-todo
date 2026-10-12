/* 1.4.5 · 提醒的「稍后」与早上汇总按本机时区
 *
 * 本文件在太平洋时间下跑（node:test 每个文件独立子进程，顶部赋值只影响本文件）。
 * 关键对照：1.4.4 以前「今天」与钟点都按 +08:00；现在「今天是本机的、钟点也是本机的」，
 * 不能出现「今天是本机的、钟点却按北京拼」的混搭。
 */
process.env.TZ = 'America/Los_Angeles'

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { makeHarness } from './helpers.ts'
import {
  snoozeLabel, resolveSnooze, morningDue, morningSummary, markMorningShown, saveReminderSettings,
} from '../src/reminders.ts'

/** 太平洋本机表面时刻 → 毫秒（夏令时期间 -07:00，冬令时 -08:00，由 Date 自己判断）。 */
const pt = (day: string, hm: string): number => {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number]
  const [hh, mm] = hm.split(':').map(Number) as [number, number]
  return new Date(y, m - 1, d, hh, mm).getTime()
}

describe('稍后：按本机的今天和钟点', () => {
  test('「今晚 20:00」在本机 19:00 时是今天 20:00 PDT', () => {
    const now = pt('2026-10-11', '19:00')
    assert.equal(resolveSnooze({ kind: 'todayAt', hour: 20, minute: 0 }, now), Date.parse('2026-10-12T03:00:00Z'))
    assert.equal(snoozeLabel({ kind: 'todayAt', hour: 20, minute: 0 }, now), '今晚 20:00')
  })

  test('本机钟点已过 → 推到本机明天同一钟点', () => {
    const now = pt('2026-10-11', '21:00')
    assert.equal(resolveSnooze({ kind: 'todayAt', hour: 20, minute: 0 }, now), Date.parse('2026-10-13T03:00:00Z'))
    assert.equal(snoozeLabel({ kind: 'todayAt', hour: 20, minute: 0 }, now), '明晚 20:00')
  })

  test('「明早 9:00」是本机明天 09:00，不是北京 09:00', () => {
    const now = pt('2026-10-11', '10:00')
    assert.equal(resolveSnooze({ kind: 'tomorrowAt', hour: 9, minute: 0 }, now), Date.parse('2026-10-12T16:00:00Z'))
  })

  test('跨夏令时：11-01 前一晚设「明早 9:00」→ 11-01 09:00 PST', () => {
    const now = pt('2026-10-31', '22:00')
    assert.equal(resolveSnooze({ kind: 'tomorrowAt', hour: 9, minute: 0 }, now), Date.parse('2026-11-01T17:00:00Z'))
  })

  test('北京已经跨日（本机 09:30）时「今天 14:30」仍是本机今天', () => {
    const now = pt('2026-10-11', '09:30') // = 北京 10-12 00:30
    assert.equal(resolveSnooze({ kind: 'todayAt', hour: 14, minute: 30 }, now), pt('2026-10-11', '14:30'))
    assert.equal(snoozeLabel({ kind: 'todayAt', hour: 14, minute: 30 }, now), '今天 14:30')
  })
})

describe('早上汇总：本机设定时刻与本机中午', () => {
  test('本机 08:00 到点弹，07:59 不弹，过了本机中午不补', () => {
    const h = makeHarness()
    assert.equal(morningDue(h.db, pt('2026-10-11', '07:59')), false)
    assert.equal(morningDue(h.db, pt('2026-10-11', '08:00')), true)
    assert.equal(morningDue(h.db, pt('2026-10-11', '11:30')), true)
    assert.equal(morningDue(h.db, pt('2026-10-11', '12:30')), false)
  })

  test('北京 08:00（本机前一天 17:00）不弹', () => {
    const h = makeHarness()
    assert.equal(morningDue(h.db, Date.parse('2026-10-11T08:00:00+08:00')), false)
  })

  test('每天一次按本机业务日记账；本机次日照常弹', () => {
    const h = makeHarness()
    markMorningShown(h.db, pt('2026-10-11', '08:00'))
    assert.equal(h.db.get<{ v: string }>("SELECT v FROM meta WHERE k = 'reminder_morning_last'")?.v, '2026-10-11')
    assert.equal(morningDue(h.db, pt('2026-10-11', '09:00')), false)
    assert.equal(morningDue(h.db, pt('2026-10-12', '08:00')), true)
  })

  test('设定在下午：到点那一次照常弹（按本机钟点）', () => {
    const h = makeHarness()
    saveReminderSettings(h.db, { morningAt: '14:00' })
    assert.equal(morningDue(h.db, pt('2026-10-11', '13:59')), false)
    assert.equal(morningDue(h.db, pt('2026-10-11', '14:00')), true)
  })

  test('夏令时开始日（03-08 只有 23 小时）08:00 照常弹', () => {
    const h = makeHarness()
    assert.equal(morningDue(h.db, Date.parse('2026-03-08T15:00:00Z')), true) // 08:00 PDT
    assert.equal(morningDue(h.db, Date.parse('2026-03-08T14:59:00Z')), false)
  })

  test('汇总里的「今天」和提醒钟点按本机', () => {
    const h = makeHarness()
    const a = h.seed({ text: '本机今天安排', myDayDate: '2026-10-11' })
    const b = h.seed({ text: '北京今天安排', myDayDate: '2026-10-12' })
    h.db.run('UPDATE items SET remind_at = ? WHERE id = ?', new Date(pt('2026-10-11', '15:00')).toISOString(), a)
    // 北京 10-11 09:00 设的提醒 = 本机 10-10 18:00，不算本机今天
    h.db.run('UPDATE items SET remind_at = ? WHERE id = ?', '2026-10-11T01:00:00.000Z', b)
    const s = morningSummary(h.db, pt('2026-10-11', '08:00'))
    assert.equal(s.todayCount, 1)
    assert.deepEqual(s.remindTimes, ['15:00'])
  })
})
