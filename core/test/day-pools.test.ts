import { test } from 'node:test'
import assert from 'node:assert/strict'
import { inDayTodo, inDayCarried, inDayFresh, inDayDone, type DayItem } from '../src/domain/day-pools.ts'
import { localInstant } from '../src/domain/date.ts'

const TODAY = '2026-10-02'
const YESTERDAY = '2026-10-01'
const TOMORROW = '2026-10-03'
const row = (patch: Partial<DayItem> = {}): DayItem => ({ type: 'WORK_TASK', status: 'OPEN', ...patch })
test('1 今天要做：计划今天或截止≤今天；排除记录、已完成、仅旧计划和未来截止', () => {
  for (const patch of [{ myDayDate: TODAY }, { dueAt: TODAY }, { dueAt: '2026-10-01', myDayDate: '2026-10-05' }, { type: 'SITE_ISSUE', status: 'FOLLOW_UP', dueAt: TODAY }]) {
    assert.equal(inDayTodo(row(patch), TODAY, TODAY), true)
  }
  for (const patch of [{ type: 'WORK_NOTE', myDayDate: TODAY, dueAt: TODAY }, { status: 'DONE', myDayDate: TODAY }, { myDayDate: '2026-10-01' }, { dueAt: '2026-10-03' }, {}]) {
    assert.equal(inDayTodo(row(patch), TODAY, TODAY), false)
  }
})
test('1 旧安排便签只含未完成、非记录、计划早于今天且尚未到截止的事项', () => {
  assert.equal(inDayCarried(row({ myDayDate: '2026-10-01' }), TODAY), true)
  assert.equal(inDayCarried(row({ myDayDate: '2026-10-01', dueAt: '2026-10-03' }), TODAY), true)
  for (const patch of [{ dueAt: TODAY }, { dueAt: '2026-10-01' }, { type: 'WORK_NOTE' }, { status: 'DONE' }, { myDayDate: TODAY }]) {
    assert.equal(inDayCarried(row({ myDayDate: '2026-10-01', ...patch }), TODAY), false)
  }
})
test('1 历史与未来规则保留：历史不补截止，未来只补当天截止', () => {
  assert.equal(inDayTodo(row({ myDayDate: '2026-10-01' }), '2026-10-01', TODAY), true)
  assert.equal(inDayTodo(row({ dueAt: '2026-10-01' }), '2026-10-01', TODAY), false)
  assert.equal(inDayTodo(row({ dueAt: '2026-10-03' }), '2026-10-03', TODAY), true)
  assert.equal(inDayTodo(row({ dueAt: TODAY }), '2026-10-03', TODAY), false)
})

test('1 今天新记：今天建、没安排日、未完成、不是记录且截止不早于今天', () => {
  for (const patch of [
    { businessDate: TODAY },
    { businessDate: TODAY, type: 'SITE_ISSUE', status: 'FOLLOW_UP' },
    { businessDate: TODAY, dueAt: TOMORROW },
  ]) {
    assert.equal(inDayFresh(row(patch), TODAY), true)
  }
  for (const patch of [
    { businessDate: TODAY, dueAt: TODAY },
    { businessDate: TODAY, dueAt: YESTERDAY },
    { businessDate: TODAY, myDayDate: TODAY },
    { businessDate: TODAY, myDayDate: YESTERDAY },
    { businessDate: TODAY, type: 'WORK_NOTE' },
    { businessDate: TODAY, status: 'DONE' },
    { businessDate: YESTERDAY },
    {},
  ]) {
    assert.equal(inDayFresh(row(patch), TODAY), false)
  }
})

test('1 今天做完的：安排在今天的已完成，或今天关掉且截止不晚于今天', () => {
  const closedToday = localInstant(TODAY, 10, 30)
  const closedYesterday = localInstant(YESTERDAY, 10, 30)
  assert.equal(inDayDone(row({ status: 'DONE', myDayDate: TODAY }), TODAY), true)
  assert.equal(inDayDone(row({ status: 'DONE', dueAt: TODAY, statusUpdatedAtMs: closedToday }), TODAY), true)
  assert.equal(inDayDone(row({ status: 'DONE', dueAt: YESTERDAY, statusUpdatedAtMs: closedToday }), TODAY), true)
  // 安排在昨天、昨天关掉：不算今天做完的
  assert.equal(inDayDone(row({ status: 'DONE', dueAt: TODAY, statusUpdatedAtMs: closedYesterday }), TODAY), false)
  // 没有截止日也没有安排日：关在今天也不进「今天做完的」
  assert.equal(inDayDone(row({ status: 'DONE', statusUpdatedAtMs: closedToday }), TODAY), false)
  assert.equal(inDayDone(row({ status: 'DONE', myDayDate: YESTERDAY, dueAt: TOMORROW, statusUpdatedAtMs: closedToday }), TODAY), false)
  for (const patch of [
    { status: 'OPEN', myDayDate: TODAY },
    { status: 'DONE', myDayDate: TODAY, type: 'WORK_NOTE' },
  ]) {
    assert.equal(inDayDone(row(patch), TODAY), false)
  }
})
