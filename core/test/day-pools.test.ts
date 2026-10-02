import { test } from 'node:test'
import assert from 'node:assert/strict'
import { inDayTodo, inDayCarried, type DayItem } from '../src/domain/day-pools.ts'

const TODAY = '2026-10-02'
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
