import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { todayKey, msToNextDay, businessReminderInstant, businessDateTimeParts, localInstant, reminderForPlan, parseReminderInstant } from '../src/domain/date.ts'

const prior = process.env.TZ ?? 'Asia/Shanghai'
afterEach(() => { process.env.TZ = prior })
const bj = 'Asia/Shanghai', la = 'America/Los_Angeles'
test('洛杉矶本机：北京业务日、逾期、换日和提醒落点一致', () => {
  process.env.TZ = la
  const now = Date.parse('2026-10-17T16:00:00Z')
  assert.equal(todayKey(now, bj), '2026-10-18')
  assert.equal('2026-10-17' < todayKey(now, bj), true)
  assert.equal(msToNextDay(now - 1, bj), 1000)
  assert.equal(msToNextDay(now, bj), 86400000)
  assert.equal(businessReminderInstant('2026-10-18', 9, 30, bj), '2026-10-18T01:30:00.000Z')
  assert.deepEqual(businessDateTimeParts(now, bj), { date: '2026-10-18', hour: 0, minute: 0 })
  assert.equal(reminderForPlan('2026-10-18T01:30:00Z', '2026-10-18', '2026-10-19', bj), '2026-10-19T01:30:00.000Z')
  assert.equal(parseReminderInstant('2026-10-18 09:30'), Date.parse('2026-10-18T01:30:00Z'))
})
test('跟随本机保持 1.4.5 的夏令时和换日行为', () => {
  process.env.TZ = la
  for (const [day, h, m] of [['2026-03-08', 2, 30], ['2026-11-01', 1, 30], ['2026-10-18', 9, 0]] as const) {
    assert.equal(localInstant(day, h, m, 0, la), localInstant(day, h, m))
  }
  for (const raw of ['2026-03-08T08:00:00Z', '2026-11-01T07:00:00Z']) {
    const ms = Date.parse(raw)
    assert.equal(msToNextDay(ms, la), msToNextDay(ms))
    assert.equal(todayKey(ms, la), todayKey(ms))
  }
})
