import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseCapture } from '../src/capture/parse.ts'

const context = { today: '2026-10-01', now: '10:00' }
const hint = '日常一边不记问题，要记问题请切到工程'

test('DNI-1 日常问题词归待办，保留日常并提示', () => {
  const [row] = parseCapture('明天给家里修漏水', { ...context, side: 'daily' })
  assert.equal(row!.type, 'WORK_TASK')
  assert.equal(row!.domain, 'daily')
  assert.equal(row!.domainLocked, false)
  assert.equal(row!.category, undefined)
  assert.equal(Reflect.get(row!, 'typeHint'), hint)
  assert.equal(row!.planDate, '2026-10-02')
})

test('DNI-2 全部和工程保持问题分类与工程锁定', () => {
  for (const side of ['all', 'work'] as const) {
    const [row] = parseCapture('外架安全网破损', { ...context, side })
    assert.equal(row!.type, 'SITE_ISSUE')
    assert.equal(row!.domain, 'work')
    assert.equal(row!.category, '安全')
    assert.equal(row!.domainLocked, true)
    assert.equal(Reflect.get(row!, 'typeHint'), undefined)
  }
})

test('DNI-3 日常旧手选问题降为待办，手选记录仍保留', () => {
  const [issue] = parseCapture('漏水', { ...context, side: 'daily', type: 'SITE_ISSUE', typeManual: true })
  assert.equal(issue!.type, 'WORK_TASK')
  assert.equal(Reflect.get(issue!, 'typeHint'), hint)
  const [note] = parseCapture('漏水已修好', { ...context, side: 'daily', type: 'WORK_NOTE', typeManual: true })
  assert.equal(note!.type, 'WORK_NOTE')
  assert.equal(Reflect.get(note!, 'typeHint'), undefined)
})

test('DNI-4 typesForSide 顺序与不可变选项', async () => {
  const { typesForSide } = await import('../src/domain/item-types.ts')
  assert.deepEqual(typesForSide('daily'), ['WORK_TASK', 'WORK_NOTE'])
  for (const side of ['work', 'all'] as const) {
    assert.deepEqual(typesForSide(side), ['WORK_TASK', 'SITE_ISSUE', 'WORK_NOTE'])
  }
  assert.equal(Object.isFrozen(typesForSide('daily')), true)
  assert.equal(Object.isFrozen(typesForSide('all')), true)
})
