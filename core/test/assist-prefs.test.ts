/* assist 偏好解析（P2 线 D1 返工 r2）
 *
 * 钉住的行为：
 *   · 集合只记「条数 + 排序后 id 串的哈希」（sig），不落完整 id 列表——
 *     500 条以上的集合缓存照样能写能读；
 *   · 解析时非当天的槽整批丢，坏槽独立丢不连坐（R1-I2 / 复验 P2）；
 *   · 槽键必须和内容 day|domain 一致。
 */

import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { parseAssistPrefs } from '../src/domain/assist-prefs.ts'

const DAY = '2026-02-02'
const OLD = '2026-02-01'

const sig = (n = 3) => ({ n, h: 'abc123' })

const savedMy = (day: string, domain: 'work' | 'daily' | 'all' = 'work') => ({
  day, domain, sig: sig(),
  first: [{ id: 'a', reason: '先做' }],
  addToday: [{ id: 'x', reason: '排进今天' }],
  provider: 'P', model: 'M', order: ['a', 'b'], dismissed: false,
})

const savedQuad = (day: string, domain: 'work' | 'daily' | 'all' = 'work') => ({
  day, domain, sig: sig(),
  suggestions: [{ kind: 'up', id: 'a', reason: '提' }],
  provider: 'P', model: 'M',
})

describe('parseAssistPrefs（r2：sig + 按天丢）', () => {
  test('今天的槽照常解析；sig 进结果，完整 ids 不再是合法形状', () => {
    const p = parseAssistPrefs({
      myday: { [`${DAY}|work`]: savedMy(DAY) },
      quad: { [`${DAY}|daily`]: savedQuad(DAY, 'daily') },
    }, DAY)
    assert.ok(p)
    const m = p!.myday![`${DAY}|work`]!
    assert.deepEqual(m.sig, { n: 3, h: 'abc123' })
    assert.equal((m as Record<string, unknown>)['ids'], undefined, '不许还原出 ids')
    assert.equal(m.order.join(','), 'a,b')
    const q = p!.quad![`${DAY}|daily`]!
    assert.deepEqual(q.sig, { n: 3, h: 'abc123' })
  })

  test('非当天的槽整批丢：myday、quad 一样对待（R1-I2）', () => {
    const p = parseAssistPrefs({
      myday: {
        [`${OLD}|work`]: savedMy(OLD),
        [`${DAY}|daily`]: savedMy(DAY, 'daily'),
      },
      quad: {
        [`${OLD}|all`]: savedQuad(OLD, 'all'),
        [`${DAY}|work`]: savedQuad(DAY),
      },
    }, DAY)
    assert.deepEqual(Object.keys(p!.myday!), [`${DAY}|daily`])
    assert.deepEqual(Object.keys(p!.quad!), [`${DAY}|work`])
  })

  test('全是旧槽：整个 myday/quad 都丢，不留空壳', () => {
    const p = parseAssistPrefs({
      myday: { [`${OLD}|work`]: savedMy(OLD) },
    }, DAY)
    assert.equal(p, undefined, '唯一内容是旧槽时按没有处理')
  })

  test('坏槽独立丢：一条坏了不连坐同侧好槽', () => {
    const p = parseAssistPrefs({
      myday: {
        [`${DAY}|work`]: { bad: true },
        [`${DAY}|daily`]: savedMy(DAY, 'daily'),
      },
    }, DAY)
    assert.deepEqual(Object.keys(p!.myday!), [`${DAY}|daily`])
  })

  test('槽键和内容 day|domain 对不上就丢', () => {
    const p = parseAssistPrefs({
      myday: { [`${DAY}|all`]: savedMy(DAY, 'work') },   // 键说 all，内容说 work
    }, DAY)
    assert.equal(p, undefined)
  })

  test('sig 缺字段/坏形状整条丢；n=501 的集合照常落（M-9）', () => {
    const p = parseAssistPrefs({
      myday: {
        [`${DAY}|work`]: { ...savedMy(DAY), sig: { n: 'x' } },
        [`${DAY}|all`]: { ...savedMy(DAY, 'all'), sig: { n: 501, h: 'deadbeef' } },
      },
    }, DAY)
    assert.deepEqual(Object.keys(p!.myday!), [`${DAY}|all`])
    assert.equal(p!.myday![`${DAY}|all`]!.sig.n, 501)
  })

  test('旧格式的完整 ids 列表不再被接受（M-9：只存签名）', () => {
    const legacy = { ...savedMy(DAY), ids: ['a', 'b'] }
    delete (legacy as Record<string, unknown>)['sig']
    const p = parseAssistPrefs({ myday: { [`${DAY}|work`]: legacy } }, DAY)
    assert.equal(p, undefined, '带 ids 没 sig 的旧形状按坏槽处理')
  })
})
