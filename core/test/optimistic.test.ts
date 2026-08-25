/* 1d 出口验收：并发乐观更新
 *
 *   「两笔并发乐观 mutation『一成一败』互不误回滚，并用 main 返回的权威 Item 对账」
 *
 * 这里测的是**回滚策略本身**，不是 React 组件。
 * 策略被抽成 `applyOptimistic / rollback / reconcile` 三个纯函数，
 * `app/src/lib/queries.ts` 里的 hook 调的就是它们——
 * 这样这条最容易写错的逻辑能在没有 DOM、没有 Electron 的情况下验完。
 *
 * 为什么值得单独测：**TanStack Query 官方示例的写法在这里是错的**，
 * 见下面第一条用例。
 */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import type { Item } from '../src/types.ts'
import { applyOptimistic, reconcile, rollback } from '../src/optimistic.ts'

const mk = (id: string, text: string, status: Item['status'] = 'OPEN'): Item => ({
  id, type: 'WORK_TASK', status, text,
  businessDate: '2026-02-01', createdBy: 'pc',
  createdAtMs: 1, updatedAtMs: 1, statusUpdatedAtMs: 1,
  photos: [], tags: [], timeline: [],
})

describe('并发：一成一败', () => {
  test('失败的那笔不该抹掉另一笔的成功 —— 官方示例的写法会', () => {
    /* 官方乐观更新示例是「onMutate 存整份快照，onError 整份还原」。
     *
     * A 先发（快照 S0），B 后发（快照 S0+A）。B 成功、A 失败时，
     * A 的 onError 把缓存还原成 S0 —— **B 的成功结果被一起抹掉**。
     * 用户看到的是「我明明改成功了，它自己变回去了」。
     *
     * 下面先演一遍那个错法，再演正确的。 */
    const S0 = [mk('a', 'A'), mk('b', 'B')]

    // A 发起：改 a
    const afterA = applyOptimistic(S0, ['a'], it => ({ ...it, text: 'A-乐观' }))
    // B 发起：改 b（此时缓存里已有 A 的乐观值）
    const afterB = applyOptimistic(afterA, ['b'], it => ({ ...it, text: 'B-乐观' }))
    // B 成功，拿到权威值
    const bDone = reconcile(afterB, [{ ...mk('b', 'B-权威'), updatedAtMs: 9 }])

    // ── 错法：整份快照还原 ──
    const wrong = S0
    assert.equal(wrong.find(i => i.id === 'b')!.text, 'B',
      '整份还原会把 B 的成功抹回原值 —— 这正是要避免的')

    // ── 正确：只回滚 a ──
    const right = rollback(bDone, new Map([['a', S0[0]!]]))
    assert.equal(right.find(i => i.id === 'a')!.text, 'A', 'a 回到原值')
    assert.equal(right.find(i => i.id === 'b')!.text, 'B-权威', 'b 的成功必须保住')
  })

  test('顺序反过来也一样：先发的成功、后发的失败', () => {
    const S0 = [mk('a', 'A'), mk('b', 'B')]
    const o1 = applyOptimistic(S0, ['a'], it => ({ ...it, text: 'A-乐观' }))
    const o2 = applyOptimistic(o1, ['b'], it => ({ ...it, text: 'B-乐观' }))
    const aDone = reconcile(o2, [mk('a', 'A-权威')])
    const final = rollback(aDone, new Map([['b', S0[1]!]]))

    assert.equal(final.find(i => i.id === 'a')!.text, 'A-权威')
    assert.equal(final.find(i => i.id === 'b')!.text, 'B')
  })

  test('三笔并发，中间那笔失败', () => {
    const S0 = [mk('a', 'A'), mk('b', 'B'), mk('c', 'C')]
    let cache = S0
    for (const id of ['a', 'b', 'c']) {
      cache = applyOptimistic(cache, [id], it => ({ ...it, text: `${it.text}-乐观` }))
    }
    cache = reconcile(cache, [mk('a', 'A-权威'), mk('c', 'C-权威')])
    cache = rollback(cache, new Map([['b', S0[1]!]]))

    assert.deepEqual(cache.map(i => i.text), ['A-权威', 'B', 'C-权威'])
  })
})

describe('对账用 main 返回的权威值', () => {
  test('权威值覆盖乐观预测，即使两者不同', () => {
    /* 乐观预测算的版本戳和 main 铸的不是同一个（`01-架构` §3.1 的硬约束）。
     * 界面必须以 main 返回的为准，否则同步侧看到的戳和界面显示的对不上。 */
    const cache = applyOptimistic([mk('a', 'A')], ['a'],
      it => ({ ...it, status: 'DONE', statusUpdatedAtMs: 111 }))
    assert.equal(cache[0]!.statusUpdatedAtMs, 111, '乐观值先上屏')

    const after = reconcile(cache, [{ ...mk('a', 'A', 'DONE'), statusUpdatedAtMs: 999 }])
    assert.equal(after[0]!.statusUpdatedAtMs, 999, '权威戳必须覆盖乐观戳')
  })

  test('对账只碰返回的那些条，别的不动', () => {
    const cache = [mk('a', 'A'), mk('b', 'B')]
    const after = reconcile(cache, [mk('a', 'A-权威')])
    assert.equal(after.find(i => i.id === 'b')!.text, 'B')
  })

  test('对账时缓存里没有那条就忽略，不凭空插入', () => {
    // 那条可能刚被别处删掉了；凭空插回来会让删除看起来失败了
    const cache = [mk('a', 'A')]
    const after = reconcile(cache, [mk('zzz', '不在缓存里')])
    assert.equal(after.length, 1)
  })
})

describe('批量', () => {
  test('批量乐观更新命中全部选中项', () => {
    const cache = [mk('a', 'A'), mk('b', 'B'), mk('c', 'C')]
    const after = applyOptimistic(cache, ['a', 'c'], it => ({ ...it, status: 'DONE' }))
    assert.deepEqual(after.map(i => i.status), ['DONE', 'OPEN', 'DONE'])
  })

  test('批量失败整批回滚，且不碰批外的条目', () => {
    const S0 = [mk('a', 'A'), mk('b', 'B'), mk('c', 'C')]
    let cache = applyOptimistic(S0, ['a', 'c'], it => ({ ...it, status: 'DONE' }))
    cache = applyOptimistic(cache, ['b'], it => ({ ...it, text: 'B-别人改的' }))
    cache = rollback(cache, new Map([['a', S0[0]!], ['c', S0[2]!]]))

    assert.deepEqual(cache.map(i => i.status), ['OPEN', 'OPEN', 'OPEN'])
    assert.equal(cache[1]!.text, 'B-别人改的', '批外的条目不该被碰')
  })
})

describe('边界', () => {
  test('空缓存不炸', () => {
    assert.deepEqual(applyOptimistic([], ['a'], it => it), [])
    assert.deepEqual(rollback([], new Map()), [])
    assert.deepEqual(reconcile([], [mk('a', 'A')]), [])
  })

  test('id 不在缓存里时乐观更新是空操作', () => {
    const cache = [mk('a', 'A')]
    assert.deepEqual(applyOptimistic(cache, ['不存在'], it => ({ ...it, text: 'X' })), cache)
  })
})
