import { test } from 'node:test'
import assert from 'node:assert/strict'
import { validateFieldValue, applyPropsPatch, buildFieldView } from '../src/notes/props.ts'
import type { NoteTemplateField } from '../src/notes/template-types.ts'

const field = (type: NoteTemplateField['type'], key = 'value'): NoteTemplateField => ({ key, label: '值', type, options: [{ key: 'yes', label: '是' }], default: null })

for (const [type, good, bad] of [
  ['text', '内容', ''], ['date', '2024-02-29', '2026-02-29'],
  ['datetime', '2026-10-22T23:59', '2026-10-22T23:59Z'], ['select', 'yes', 'no'],
  ['multiselect', ['yes', 'yes'], ['no']], ['people', ['小王'], ['x'.repeat(41)]],
  ['tags', ['标签'], Array.from({ length: 11 }, (_, n) => `t${n}`)],
  ['number', 1.5, NaN], ['checkbox', false, 'false'], ['url', 'https://example.com', 'file:///a'],
] as const) test(`字段值 ${type}：合法值、非法值和清空`, () => {
  const f = field(type)
  assert.deepEqual(validateFieldValue(f, good), type === 'multiselect' ? ['yes'] : good)
  assert.throws(() => validateFieldValue(f, bad))
  assert.equal(validateFieldValue(f, null), null)
})

test('补丁设置、清空、缺键保留旧值（孤儿和类型不符）、未知键拒绝、受限 discard', () => {
  const defs = [field('number', 'value')], snapshot = [field('text', 'value'), field('text', 'old')]
  const props = { value: '旧类型', old: '孤儿' }
  assert.deepEqual(applyPropsPatch(defs, snapshot, props, {}, { allowDiscard: false }), props)
  assert.deepEqual(applyPropsPatch(defs, snapshot, props, { value: 3 }, { allowDiscard: false }), { value: 3, old: '孤儿' })
  assert.deepEqual(applyPropsPatch(defs, snapshot, props, { value: null }, { allowDiscard: false }), { value: null, old: '孤儿' })
  assert.throws(() => applyPropsPatch(defs, snapshot, props, { unknown: 3 }, { allowDiscard: true }))
  assert.throws(() => applyPropsPatch(defs, snapshot, props, { old: { $discard: true } }, { allowDiscard: false }))
  assert.deepEqual(applyPropsPatch(defs, snapshot, props, { old: { $discard: true } }, { allowDiscard: true }), { value: '旧类型' })
  assert.deepEqual(props, { value: '旧类型', old: '孤儿' })
})

test('字段视图按当前定义排序、label 按稳定标识对应、orphan 用快照、mismatch 阻止自动采纳', () => {
  const snapshot = { fields: [field('text'), field('text', 'old')] }
  const current = { fields: [{ ...field('number'), label: '新名称' }] }
  const a = buildFieldView(current, snapshot, { value: '旧值', old: '保留' })
  assert.deepEqual(a.fields.map(f => [f.key, f.label, f.state]), [['value', '新名称', 'type_mismatch'], ['old', '值', 'orphan']])
  assert.equal(a.canAutoAdopt, false)
  assert.equal(buildFieldView(current, snapshot, { value: null, old: '保留' }).canAutoAdopt, true)
  assert.equal(buildFieldView({ fields: [{ ...field('text'), label: '新名称' }] }, snapshot, { value: '旧值' }).fields[0]?.state, 'ok')
  assert.equal(buildFieldView(null, snapshot, { value: '旧值' }).canAutoAdopt, false)
})

test('数组去重保序且不修改原值，空数组允许，稀疏数组与超长/超数量数组拒绝', () => {
  const people = field('people'), tags = field('tags')
  const value = ['乙', '甲', '乙']
  assert.deepEqual(validateFieldValue(people, value), ['乙', '甲']); assert.deepEqual(value, ['乙', '甲', '乙'])
  assert.deepEqual(validateFieldValue(tags, []), [])
  const sparse: unknown[] = []; sparse.length = 2
  assert.throws(() => validateFieldValue(people, sparse))
  assert.throws(() => validateFieldValue(people, Array.from({ length: 51 }, (_, n) => String(n))))
  assert.throws(() => validateFieldValue(tags, ['字'.repeat(21)]))
  assert.throws(() => validateFieldValue(field('number'), Infinity))
  for (const invalid of ['2026-04-31', '2026-2-01']) assert.throws(() => validateFieldValue(field('date'), invalid))
  for (const invalid of ['2026-10-22 12:00', '2026-10-22T24:00', '2026-02-30T12:00', '2026-10-22T12:00:00']) assert.throws(() => validateFieldValue(field('datetime'), invalid))
})

test('补丁采用快照校验孤儿、优先当前类型、拒绝非对象和非法 discard，失败不改变 props', () => {
  const props = { value: '旧类型', old: '孤儿', untouched: ['保留'] }
  const defs = [field('number')], snapshot = [field('text'), field('text', 'old')]
  assert.deepEqual(applyPropsPatch(defs, snapshot, props, { old: '更新' }, { allowDiscard: false }), { ...props, old: '更新' })
  assert.throws(() => applyPropsPatch(defs, snapshot, props, { value: '不转型' }, { allowDiscard: false }))
  for (const patch of [null, [], 'bad', { old: { $discard: true, extra: 1 } }]) assert.throws(() => applyPropsPatch(defs, snapshot, props, patch, { allowDiscard: true }))
  assert.deepEqual(props, { value: '旧类型', old: '孤儿', untouched: ['保留'] })
})

test('快照回退仍校验已有字段；缺键/清空为 ok，不展示未填写的已删字段', () => {
  const snapshot = { fields: [field('number'), field('text', 'old')] }
  const unavailable = buildFieldView(null, snapshot, { value: 'bad' })
  assert.equal(unavailable.fields[0]!.state, 'type_mismatch'); assert.equal(unavailable.canAutoAdopt, false)
  const current = { fields: [field('number')] }
  assert.equal(buildFieldView(current, snapshot, {}).fields.length, 1)
  assert.equal(buildFieldView(current, snapshot, { value: null }).canAutoAdopt, true)
})

test('discard 仅允许丢弃孤儿，当前字段即使允许 discard 也拒绝且不改原值', () => {
  const current = field('text'), old = field('text', 'old'), props = { value: '当前', old: '孤儿' }
  assert.throws(() => applyPropsPatch([current], [current, old], props, { value: { $discard: true } }, { allowDiscard: true }), /孤儿/)
  assert.throws(() => applyPropsPatch([current], [old], props, { value: { $discard: true } }, { allowDiscard: true }), /孤儿/)
  assert.deepEqual(applyPropsPatch([current], [current, old], props, { old: { $discard: true } }, { allowDiscard: true }), { value: '当前' })
  assert.deepEqual(props, { value: '当前', old: '孤儿' })
})

test('people 和 tags 先去重保序再判数量上限', () => {
  for (const [type, max] of [['people', 50], ['tags', 10]] as const) {
    const unique = Array.from({ length: max }, (_, n) => `v${n}`), input = [...unique, unique[0]!]
    assert.deepEqual(validateFieldValue(field(type), input), unique)
    assert.deepEqual(input, [...unique, unique[0]!])
    assert.throws(() => validateFieldValue(field(type), [...input, 'new']))
  }
})

test('url 拒绝首尾空白、简写协议和不可解析地址，合法完整 http/https 原样保留', () => {
  const f = field('url')
  for (const invalid of [' https://a.com', 'https://a.com ', '\thttps://a.com', 'https://a.com\n', 'http:foo', 'https:a.com', 'ftp://a.com', 'https://']) {
    assert.throws(() => validateFieldValue(f, invalid), invalid)
  }
  for (const valid of ['http://a.com', 'https://a.com/path?q=1', 'HTTPS://A.COM']) assert.equal(validateFieldValue(f, valid), valid)
})
