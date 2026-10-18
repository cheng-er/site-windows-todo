import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as rules from '../src/domain/item-types.ts'
import type { CanonicalType } from '../src/types.ts'

test('DNI-4 typesForSide 顺序与不可变选项', () => {
  assert.deepEqual(rules.typesForSide('daily'), ['WORK_TASK', 'WORK_NOTE'])
  for (const side of ['work', 'all'] as const) {
    assert.deepEqual(rules.typesForSide(side), ['WORK_TASK', 'SITE_ISSUE', 'WORK_NOTE'])
  }
  assert.equal(Object.isFrozen(rules.typesForSide('daily')), true)
  assert.equal(Object.isFrozen(rules.typesForSide('all')), true)
})

const effective = (selected: readonly CanonicalType[] | undefined, side: rules.ItemSide) => {
  const normalize = Reflect.get(rules, 'effectiveTypesForSide')
  assert.equal(typeof normalize, 'function', '公共生效类型规范化函数必须存在')
  return normalize(selected, side) as CanonicalType[] | undefined
}

test('DNI-R1-1 不可用类型交集为空时不按类型筛选', () => {
  assert.equal(effective(['SITE_ISSUE'], 'daily'), undefined)
  assert.equal(effective([], 'daily'), undefined)
  assert.equal(effective(undefined, 'daily'), undefined)
})

test('DNI-R1-2 混合筛选只保留当前可用类型且不改原条件', () => {
  const selected = Object.freeze<CanonicalType[]>(['SITE_ISSUE', 'WORK_NOTE'])
  assert.deepEqual(effective(selected, 'daily'), ['WORK_NOTE'])
  assert.deepEqual(selected, ['SITE_ISSUE', 'WORK_NOTE'])
  assert.deepEqual(effective(selected, 'work'), ['SITE_ISSUE', 'WORK_NOTE'])
})

test('DNI-R1-3 工程与全部不收窄生效类型', () => {
  for (const side of ['work', 'all'] as const) {
    assert.deepEqual(effective(['SITE_ISSUE'], side), ['SITE_ISSUE'])
    assert.deepEqual(effective(['WORK_NOTE', 'WORK_TASK'], side), ['WORK_NOTE', 'WORK_TASK'])
  }
})
