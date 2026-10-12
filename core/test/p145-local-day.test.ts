/* 1.4.5 业务日跟随本机时区：core/src/domain/date.ts 的接口
 *
 * 本文件默认在太平洋时间下跑（node:test 每个文件独立子进程，顶部赋值只影响本文件）。
 * 个别用例临时切到智利、加德满都，结束后还原成太平洋（不能 delete，不能设成 ''）。
 *
 * 太平洋 2026 年：03-08 02:00 进入夏令时（当天 23 小时），11-01 02:00 退出（当天 25 小时）。
 * 智利 2026-09-06 00:00 直接跳到 01:00（午夜不存在）。
 */
process.env.TZ = 'America/Los_Angeles'

import { test, describe, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import {
  todayKey, businessDateTimeParts, localInstant, nextDayStartMs, msToNextDay,
  localZoneName, localOffsetText, parseReminderInstant, normalizeReminderInstant,
  businessReminderInstant, reminderInputValue, formatBusinessDateTime, reminderForPlan,
  WIRE_TZ_OFFSET_MIN,
} from '../src/domain/date.ts'

const PACIFIC = 'America/Los_Angeles'
afterEach(() => { process.env.TZ = PACIFIC })
const HOUR = 3_600_000

describe('todayKey：太平洋本机零点换日，09:00（北京零点）不换', () => {
  test('本机 23:59:59 → 当天，00:00 → 次日', () => {
    assert.equal(todayKey(Date.parse('2026-10-11T06:59:59.999Z')), '2026-10-10')
    assert.equal(todayKey(Date.parse('2026-10-11T07:00:00.000Z')), '2026-10-11')
  })

  test('本机 08:59 与 09:00 同属一天（北京在这一刻跨日）', () => {
    assert.equal(todayKey(Date.parse('2026-10-11T15:59:00Z')), '2026-10-11')
    assert.equal(todayKey(Date.parse('2026-10-11T16:00:00Z')), '2026-10-11')
  })

  test('businessDateTimeParts 给本机日期与钟点', () => {
    assert.deepEqual(businessDateTimeParts(Date.parse('2026-10-11T16:05:00Z')), { date: '2026-10-11', hour: 9, minute: 5 })
    assert.deepEqual(businessDateTimeParts(Date.parse('2026-01-15T07:30:00Z')), { date: '2026-01-14', hour: 23, minute: 30 })
  })
})

describe('localInstant：本机墙上时间 → 毫秒', () => {
  test('普通日子', () => {
    assert.equal(localInstant('2026-10-11', 9, 0), Date.parse('2026-10-11T16:00:00Z'))
    assert.equal(localInstant('2026-01-15', 9, 0, 30), Date.parse('2026-01-15T17:00:30Z'))
  })

  test('03-08 不存在的 02:30 往后推到 03:30 PDT', () => {
    const ms = localInstant('2026-03-08', 2, 30)
    assert.equal(ms, Date.parse('2026-03-08T10:30:00Z'))
    assert.deepEqual(businessDateTimeParts(ms), { date: '2026-03-08', hour: 3, minute: 30 })
    assert.equal(localInstant('2026-03-08', 1, 59), Date.parse('2026-03-08T09:59:00Z'))
    assert.equal(localInstant('2026-03-08', 3, 0), Date.parse('2026-03-08T10:00:00Z'))
  })

  test('11-01 重复的 01:30 取较早那次（PDT）', () => {
    assert.equal(localInstant('2026-11-01', 1, 30), Date.parse('2026-11-01T08:30:00Z'))
    assert.equal(localInstant('2026-11-01', 2, 0), Date.parse('2026-11-01T10:00:00Z'))
  })

  test('智利 09-06 午夜不存在，00:00 落在当天 01:00', () => {
    process.env.TZ = 'America/Santiago'
    const ms = localInstant('2026-09-06', 0, 0)
    assert.equal(ms, Date.parse('2026-09-06T04:00:00Z'))
    assert.equal(todayKey(ms), '2026-09-06')
    assert.equal(todayKey(ms - 1), '2026-09-05')
  })

  test('不合法的日期或钟点抛 RangeError', () => {
    for (const [d, h, m, s] of [
      ['2026-02-30', 9, 0, 0], ['2026-10-11T09', 9, 0, 0], ['', 9, 0, 0],
      ['2026-10-11', 24, 0, 0], ['2026-10-11', -1, 0, 0], ['2026-10-11', 9, 60, 0],
      ['2026-10-11', 9, 0, 60], ['2026-10-11', 9.5, 0, 0], ['2026-10-11', Number.NaN, 0, 0],
    ] as const) {
      assert.throws(() => localInstant(d, h, m, s), RangeError, `${d} ${h}:${m}:${s}`)
    }
  })
})

describe('nextDayStartMs / msToNextDay：下一个本机午夜', () => {
  test('普通日子：落在下一个本机 00:00', () => {
    const now = Date.parse('2026-10-11T16:00:00Z') // 太平洋 09:00
    assert.equal(nextDayStartMs(now), Date.parse('2026-10-12T07:00:00Z'))
    assert.equal(msToNextDay(now), 15 * HOUR)
  })

  test('03-08 当天只有 23 小时', () => {
    const start = localInstant('2026-03-08', 0, 0)
    assert.equal(msToNextDay(start), 23 * HOUR)
    assert.equal(todayKey(nextDayStartMs(start)), '2026-03-09')
  })

  test('11-01 当天有 25 小时', () => {
    const start = localInstant('2026-11-01', 0, 0)
    assert.equal(msToNextDay(start), 25 * HOUR)
    assert.equal(todayKey(nextDayStartMs(start)), '2026-11-02')
  })

  test('智利 09-05 → 09-06：午夜不存在，落在 09-06 01:00', () => {
    process.env.TZ = 'America/Santiago'
    const now = localInstant('2026-09-05', 12, 0)
    assert.equal(nextDayStartMs(now), Date.parse('2026-09-06T04:00:00Z'))
    assert.equal(msToNextDay(now), 12 * HOUR)
  })

  test('至少 1 秒；结果总在 now 之后', () => {
    const justBefore = Date.parse('2026-10-12T06:59:59.700Z')
    assert.equal(msToNextDay(justBefore), 1000)
    assert.ok(nextDayStartMs(justBefore) > justBefore)
    const atMidnight = Date.parse('2026-10-12T07:00:00Z')
    assert.equal(msToNextDay(atMidnight), 24 * HOUR)
  })
})

describe('localZoneName / localOffsetText', () => {
  test('时区名跟着 TZ 走', () => {
    assert.equal(localZoneName(), PACIFIC)
    process.env.TZ = 'Asia/Shanghai'
    assert.equal(localZoneName(), 'Asia/Shanghai')
  })

  test('偏移串：夏令时 -07:00，冬令时 -08:00，半刻钟时区 +05:45', () => {
    assert.equal(localOffsetText(Date.parse('2026-10-06T18:00:00Z')), '-07:00')
    assert.equal(localOffsetText(Date.parse('2026-12-01T00:00:00Z')), '-08:00')
    process.env.TZ = 'Asia/Kathmandu'
    assert.equal(localOffsetText(Date.parse('2026-10-06T18:00:00Z')), '+05:45')
    process.env.TZ = 'Asia/Shanghai'
    assert.equal(localOffsetText(Date.parse('2026-10-06T18:00:00Z')), '+08:00')
  })
})

describe('**线上格式守护**：无偏移串仍按 +08:00，与本机时区无关', () => {
  test("parseReminderInstant('2026-10-11 09:00') 在太平洋时区下仍是 01:00Z", () => {
    assert.equal(parseReminderInstant('2026-10-11 09:00'), Date.parse('2026-10-11T01:00:00Z'))
    assert.equal(parseReminderInstant('2026-10-11T09:00:00'), Date.parse('2026-10-11T01:00:00Z'))
    assert.equal(normalizeReminderInstant('2026-10-11 09:00'), '2026-10-11T01:00:00.000Z')
    assert.equal(WIRE_TZ_OFFSET_MIN, 480)
  })

  test('带偏移或 Z 的串按自带偏移', () => {
    assert.equal(parseReminderInstant('2026-10-11T09:00:00-07:00'), Date.parse('2026-10-11T16:00:00Z'))
    assert.equal(parseReminderInstant('2026-10-11T16:00:00.000Z'), Date.parse('2026-10-11T16:00:00Z'))
  })

  test('换到任何本机时区结果都一样', () => {
    const expected = Date.parse('2026-03-08T02:30:00Z') // 北京 10:30，太平洋夏令时切换日
    for (const zone of [PACIFIC, 'Asia/Shanghai', 'America/Santiago', 'UTC', 'Asia/Kathmandu']) {
      process.env.TZ = zone
      assert.equal(parseReminderInstant('2026-03-08 10:30'), expected, zone)
    }
  })
})

describe('本机拼时刻与显示改为本机时区', () => {
  test('businessReminderInstant 按本机钟点', () => {
    assert.equal(businessReminderInstant('2026-10-11', 9, 0), '2026-10-11T16:00:00.000Z')
    assert.equal(businessReminderInstant('2026-03-08', 2, 30), '2026-03-08T10:30:00.000Z')
    assert.throws(() => businessReminderInstant('2026-02-30', 9, 0), RangeError)
  })

  test('已有提醒（北京 09:00 设的）按绝对时刻换算成本机钟点显示', () => {
    const stored = '2026-10-11T01:00:00.000Z' // 北京 10-11 09:00
    assert.equal(reminderInputValue(stored), '2026-10-10T18:00')
    assert.equal(formatBusinessDateTime(Date.parse(stored)), '2026/10/10 18:00')
  })

  test('reminderForPlan：「同日」按本机日期判断，平移保留本机钟点', () => {
    const remind = businessReminderInstant('2026-10-11', 20, 0) // 太平洋 10-11 20:00 = 北京 10-12 11:00
    assert.equal(reminderForPlan(remind, '2026-10-11', '2026-10-13'), businessReminderInstant('2026-10-13', 20, 0))
    assert.equal(reminderForPlan(remind, '2026-10-12', '2026-10-13'), remind, '本机不是同一天，保留')
    // 跨夏令时平移：本机钟点不变，绝对间隔差一小时
    const before = businessReminderInstant('2026-10-31', 9, 0)
    const after = reminderForPlan(before, '2026-10-31', '2026-11-02')
    assert.equal(after, '2026-11-02T17:00:00.000Z')
  })
})

describe('随手记 AI：告诉模型的时区与今天按本机', () => {
  test('太平洋时间下 timezone 是本机 IANA 名，today 是本机日期', async (t) => {
    const { setup } = await import('./capture-ai-fixture.ts')
    const { calls, run } = setup(t) // Date.now = 2026-10-04T10:00+08:00 = 太平洋 10-03 19:00
    await run('明天联系监理')
    const content = JSON.parse(String(calls[0]!.messages[0]!.content)) as { timezone: string; today: string; weekday: string }
    assert.equal(content.timezone, PACIFIC)
    assert.equal(content.today, '2026-10-03')
    assert.equal(content.weekday, '星期六')
  })
})
