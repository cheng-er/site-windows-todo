import { describe, expect, test } from 'vitest'
import { changePlan, dateDraft, normalizeTime, reminderException } from '../src/lib/date-model'

describe('日期改版 §2、§3、Q2/Q3', () => {
  const original = { myDayDate: '2026-10-03', remindAt: '2026-10-03T09:30:00+08:00', dueAt: '2026-10-04' }
  test.each([
    [original, '2026-10-06', '2026-10-06T09:30:00+08:00'],
    [{ ...original, remindAt: undefined }, '2026-10-06', null],
    [{ ...original, remindAt: '2026-10-05T09:30:00+08:00' }, '2026-10-06', '2026-10-05T09:30:00+08:00'],
    [{ ...original, myDayDate: undefined }, '2026-10-06', original.remindAt],
    [original, null, null],
  ])('改哪天做保持截止；正常提醒跟随，例外保持，取消一起清', (item, plan, reminder) => {
    const next = changePlan(dateDraft(item), plan)
    expect(next.planDate).toBe(plan)
    expect(next.remindAt && Date.parse(next.remindAt)).toBe(reminder && Date.parse(reminder))
    expect(next.dueAt).toBe(original.dueAt)
  })
  test.each([
    [original, null],
    [{ ...original, remindAt: undefined }, null],
    [{ ...original, remindAt: '2026-10-05T09:30:00+08:00' }, 'off-plan'],
    [{ ...original, myDayDate: undefined }, 'no-plan'],
  ])('例外正反例', (item, kind) => expect(reminderException(dateDraft(item))).toBe(kind))
  test.each([['930', '09:30'], ['9:30', '09:30'], ['09:30', '09:30'], ['1830', '18:30'], ['24:00', null], ['9:70', null], ['abc', null]])('规范钟点 %s', (raw, value) => expect(normalizeTime(raw)).toBe(value))
})
