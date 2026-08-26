import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import {
  businessReminderInstant,
  formatBusinessDateTime,
  normalizeReminderInstant,
  parseReminderInstant,
  reminderInputValue,
} from '../src/domain/date.ts'

describe('提醒 instant 统一解释', () => {
  test('offset、UTC 和无 offset 的业务本地时间指向同一 instant', () => {
    const expected = Date.parse('2026-08-25T01:00:00.000Z')
    assert.equal(parseReminderInstant('2026-08-25T09:00:00+08:00'), expected)
    assert.equal(parseReminderInstant('2026-08-25T01:00:00.000Z'), expected)
    assert.equal(parseReminderInstant('2026-08-25 09:00'), expected)
    assert.equal(normalizeReminderInstant('2026-08-25 09:00'), '2026-08-25T01:00:00.000Z')
  })

  test('非法日期、时刻和尾随垃圾全部拒绝', () => {
    for (const raw of [
      '',
      '2026-02-30 09:00',
      '2026-08-25 25:00',
      '2026-08-25T09:00:00+08:00垃圾',
      '2026-08-25T09:00:00+25:00',
    ]) {
      assert.equal(parseReminderInstant(raw), null, raw)
    }
    assert.throws(() => normalizeReminderInstant('not-a-time'))
  })

  test('picker helper uses business +08:00 for construction and display', () => {
    const iso = businessReminderInstant('2026-08-25', 9, 0)
    assert.equal(iso, '2026-08-25T01:00:00.000Z')
    assert.equal(reminderInputValue(iso), '2026-08-25T09:00')
    assert.equal(formatBusinessDateTime(Date.parse(iso)), '2026/08/25 09:00')
  })
})
