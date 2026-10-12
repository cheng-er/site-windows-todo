/* 业务日跟随本机时区（1.4.5 起）
 *
 * 1.4.4 及以前这里断言的是「业务日固定 +08:00、与机器时区无关」；1.4.5 起规则反过来：
 * 「今天」「几点」按本机时区，线上格式与无偏移串的解析兜底仍是 +08:00。
 * 本文件在几个时区之间显式切换，验证两类来源各走各的，互不串。
 *
 * 切换时区只用显式赋值，结束时还原成之前的显式值（不能 delete，不能设成 ''）。
 */

import { test, describe, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import {
  todayKey, WIRE_TZ_OFFSET_MIN, addDays, toKey, parse, parseReminderInstant, businessDateTimeParts,
} from '../src/domain/date.ts'
import { isoOf } from '../src/sync/protocol.ts'

const ORIGINAL_TZ = process.env.TZ ?? 'Asia/Shanghai'
function useTz(zone: string): void { process.env.TZ = zone }
afterEach(() => { process.env.TZ = ORIGINAL_TZ })

describe('todayKey：时刻 → 本机业务日', () => {
  test('东八区：跨日边界在北京零点', () => {
    useTz('Asia/Shanghai')
    assert.equal(todayKey(Date.parse('2026-08-24T15:59:59Z')), '2026-08-24')
    assert.equal(todayKey(Date.parse('2026-08-24T16:00:00Z')), '2026-08-25')
  })

  test('太平洋时间：北京零点（本机 09:00）不换日，本机零点才换日', () => {
    useTz('America/Los_Angeles')
    // 2026-08-24T16:47Z = 太平洋 09:47，北京已是 08-25 00:47
    assert.equal(todayKey(Date.parse('2026-08-24T16:47:00Z')), '2026-08-24')
    // 太平洋 23:59:59 → 当天；再过一秒 → 次日
    assert.equal(todayKey(Date.parse('2026-08-25T06:59:59Z')), '2026-08-24')
    assert.equal(todayKey(Date.parse('2026-08-25T07:00:00Z')), '2026-08-25')
  })

  test('同一时刻在不同本机时区落到不同的业务日', () => {
    const ms = Date.parse('2026-08-24T20:00:00Z')
    useTz('Asia/Shanghai')
    assert.equal(todayKey(ms), '2026-08-25', '北京 04:00 次日')
    useTz('America/Los_Angeles')
    assert.equal(todayKey(ms), '2026-08-24', '太平洋 13:00 当天')
    useTz('UTC')
    assert.equal(todayKey(ms), '2026-08-24', 'UTC 20:00 当天')
  })

  test('businessDateTimeParts 与 todayKey 同一口径', () => {
    useTz('America/Los_Angeles')
    const ms = Date.parse('2026-08-24T16:47:00Z')
    assert.deepEqual(businessDateTimeParts(ms), { date: todayKey(ms), hour: 9, minute: 47 })
  })
})

describe('线上锚点仍是 +08:00，不跟本机走', () => {
  test('锚点常量是 480 分钟', () => {
    assert.equal(WIRE_TZ_OFFSET_MIN, 480)
  })

  test('太平洋时间下 isoOf 的字节不变', () => {
    const ms = Date.parse('2026-08-24T16:00:00Z')
    useTz('Asia/Shanghai')
    const beijing = isoOf(ms)
    useTz('America/Los_Angeles')
    assert.equal(isoOf(ms), beijing)
    assert.equal(isoOf(ms), '2026-08-25T00:00:00.000+08:00')
  })

  test('太平洋时间下无偏移串仍按北京时间解析', () => {
    useTz('America/Los_Angeles')
    assert.equal(parseReminderInstant('2026-08-25 09:00'), Date.parse('2026-08-25T01:00:00Z'))
  })
})

describe('键上的算术与时区无关（所以那部分不用改）', () => {
  test('parse 与 toKey 对称，转一圈还是自己（含夏令时切换日）', () => {
    for (const zone of ['Asia/Shanghai', 'America/Los_Angeles', 'America/Santiago']) {
      useTz(zone)
      for (const k of ['2026-01-01', '2026-03-08', '2026-08-24', '2026-09-06', '2026-11-01', '2026-12-31', '2026-02-28']) {
        assert.equal(toKey(parse(k)), k, `${zone} ${k}`)
      }
    }
  })

  test('加减天数只在键上做，不经过「现在」', () => {
    useTz('America/Los_Angeles')
    assert.equal(addDays('2026-08-24', 1), '2026-08-25')
    assert.equal(addDays('2026-12-31', 1), '2027-01-01')
    assert.equal(addDays('2026-08-24', -1), '2026-08-23')
    assert.equal(addDays('2026-03-07', 2), '2026-03-09')
    assert.equal(addDays('2026-11-01', 1), '2026-11-02')
  })
})
