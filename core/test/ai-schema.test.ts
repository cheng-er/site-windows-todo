/* AI 接口层 · JSON Schema 子集校验与 JSON 提取（P2 第 1 条）
 *
 * 只支持任务单列出的子集：type、properties、required、items、enum、additionalProperties: false。
 * 这里是纯函数单元测试，不起服务器。
 */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { validateJson, extractJson, type JsonSchema } from '../src/ai/schema.ts'

describe('validateJson · type', () => {
  const cases: [JsonSchema['type'], unknown, boolean][] = [
    ['string', 'a', true], ['string', 1, false],
    ['number', 1.5, true], ['number', '1', false], ['number', Number.NaN, false],
    ['integer', 2, true], ['integer', 2.5, false],
    ['boolean', false, true], ['boolean', 0, false],
    ['null', null, true], ['null', undefined, false],
    ['array', [], true], ['array', {}, false],
    ['object', {}, true], ['object', [], false], ['object', null, false],
  ]
  for (const [type, value, ok] of cases) {
    test(`${String(type)} ← ${JSON.stringify(value) ?? 'undefined'} → ${ok ? '合格' : '不合格'}`, () => {
      assert.equal(validateJson({ type }, value).length === 0, ok)
    })
  }

  test('type 可以是数组（联合类型）', () => {
    const s: JsonSchema = { type: ['string', 'null'] }
    assert.deepEqual(validateJson(s, null), [])
    assert.deepEqual(validateJson(s, 'x'), [])
    assert.equal(validateJson(s, 1).length, 1)
  })

  test('没写 type 的 schema 不限制类型', () => {
    assert.deepEqual(validateJson({}, 123), [])
  })
})

describe('validateJson · object', () => {
  const schema: JsonSchema = {
    type: 'object',
    properties: {
      title: { type: 'string' },
      kind: { enum: ['task', 'note'] },
      tags: { type: 'array', items: { type: 'string' } },
    },
    required: ['title', 'kind'],
    additionalProperties: false,
  }

  test('合格对象没有错误', () => {
    assert.deepEqual(validateJson(schema, { title: 'a', kind: 'task', tags: ['x'] }), [])
  })

  test('缺 required 字段报出字段名', () => {
    const errs = validateJson(schema, { title: 'a' })
    assert.equal(errs.length, 1)
    assert.match(errs[0]!, /kind/)
  })

  test('additionalProperties: false 拦多余字段', () => {
    const errs = validateJson(schema, { title: 'a', kind: 'note', extra: 1 })
    assert.equal(errs.length, 1)
    assert.match(errs[0]!, /extra/)
  })

  test('没写 additionalProperties 时多余字段放行', () => {
    const loose: JsonSchema = { type: 'object', properties: { a: { type: 'string' } } }
    assert.deepEqual(validateJson(loose, { a: 'x', b: 2 }), [])
  })

  test('enum 不在列表里报错', () => {
    const errs = validateJson(schema, { title: 'a', kind: 'bug' })
    assert.equal(errs.length, 1)
    assert.match(errs[0]!, /kind/)
  })

  test('items 逐个校验，错误里带下标路径', () => {
    const errs = validateJson(schema, { title: 'a', kind: 'task', tags: ['ok', 3] })
    assert.equal(errs.length, 1)
    assert.match(errs[0]!, /tags\[1\]/)
  })

  test('嵌套对象的错误带完整路径', () => {
    const nested: JsonSchema = {
      type: 'object',
      properties: { items: { type: 'array', items: {
        type: 'object', properties: { due: { type: 'string' } }, required: ['due'],
      } } },
    }
    const errs = validateJson(nested, { items: [{ due: '2026-01-01' }, {}] })
    assert.equal(errs.length, 1)
    assert.match(errs[0]!, /items\[1\]/)
    assert.match(errs[0]!, /due/)
  })

  test('多处错误全部列出', () => {
    const errs = validateJson(schema, { kind: 'bug', extra: true })
    assert.equal(errs.length, 3)
  })

  test('enum 用于非字符串值', () => {
    assert.deepEqual(validateJson({ enum: [1, 2, null] }, null), [])
    assert.equal(validateJson({ enum: [1, 2] }, 3).length, 1)
  })
})

describe('返工 r2 · enum 按 JSON 值相等比较', () => {
  test('对象成员顺序不同算相等', () => {
    assert.deepEqual(validateJson({ enum: [{ a: 1, b: 2 }] }, { b: 2, a: 1 }), [])
  })

  test('嵌套对象换序也相等', () => {
    const s: JsonSchema = { enum: [{ x: { a: 1, b: [1, { c: 2, d: 3 }] } }] }
    assert.deepEqual(validateJson(s, { x: { b: [1, { d: 3, c: 2 }], a: 1 } }), [])
  })

  test('数组仍比较顺序', () => {
    assert.equal(validateJson({ enum: [[1, 2]] }, [2, 1]).length, 1)
    assert.deepEqual(validateJson({ enum: [[1, 2]] }, [1, 2]), [])
  })

  test('真正的键或值不同要拒绝', () => {
    assert.equal(validateJson({ enum: [{ a: 1, b: 2 }] }, { a: 1, b: 3 }).length, 1)
    assert.equal(validateJson({ enum: [{ a: 1, b: 2 }] }, { a: 1, c: 2 }).length, 1)
    assert.equal(validateJson({ enum: [{ a: 1, b: 2 }] }, { a: 1, b: 2, c: 3 }).length, 1)
    assert.equal(validateJson({ enum: [{ a: 1 }] }, { a: 1, b: undefined }).length, 1)
  })

  test('类型不同不相等：对象与数组、null 与对象、数字与字符串', () => {
    assert.equal(validateJson({ enum: [{}] }, []).length, 1)
    assert.equal(validateJson({ enum: [{}] }, null).length, 1)
    assert.equal(validateJson({ enum: [1] }, '1').length, 1)
  })

  test('标量 enum 保持原行为', () => {
    assert.deepEqual(validateJson({ enum: ['a', 1, null, true] }, true), [])
    assert.equal(validateJson({ enum: ['a', 1, null, true] }, false).length, 1)
  })
})

describe('返工 r2 · 校验错误不截断取值（截断会让打码失效）', () => {
  test('错误说明里保留完整取值，由出口函数统一打码后再截断', () => {
    const long = 'Z'.repeat(100)
    const errs = validateJson({ enum: ['ok'] }, long)
    assert.equal(errs.length, 1)
    assert.ok(errs[0]!.includes(long))
  })
})

describe('extractJson', () => {
  test('整段就是 JSON', () => {
    assert.deepEqual(extractJson('{"a":1}'), { ok: true, value: { a: 1 } })
  })

  test('前后有空白', () => {
    assert.deepEqual(extractJson('\n  [1,2]  \n'), { ok: true, value: [1, 2] })
  })

  test('```json 代码块包裹', () => {
    const text = '好的，结果如下：\n```json\n{"title": "买菜"}\n```\n希望有帮助。'
    assert.deepEqual(extractJson(text), { ok: true, value: { title: '买菜' } })
  })

  test('不带语言标注的代码块', () => {
    assert.deepEqual(extractJson('```\n{"a": true}\n```'), { ok: true, value: { a: true } })
  })

  test('前后夹着说明文字、没有代码块', () => {
    assert.deepEqual(extractJson('结果是 {"a": {"b": [1]}} 以上。'), { ok: true, value: { a: { b: [1] } } })
  })

  test('字符串里的括号不打乱配对', () => {
    assert.deepEqual(extractJson('x {"s": "a}b{c"} y'), { ok: true, value: { s: 'a}b{c' } })
  })

  test('根本不是 JSON 时给出失败说明', () => {
    const r = extractJson('我不知道')
    assert.equal(r.ok, false)
  })

  test('JSON 残缺时失败', () => {
    const r = extractJson('```json\n{"a": 1,\n```')
    assert.equal(r.ok, false)
  })
})
