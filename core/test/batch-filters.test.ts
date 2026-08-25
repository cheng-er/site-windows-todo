/* 阶段 2c：批量操作 ＋ 保存的筛选
 *
 * 批量最容易错的三处，各一组用例：
 *   · 「加到今天」用 toggle 还是 set —— 用 toggle 的话，
 *     已经在「我的一天」里的那几条会被**移出去**，正好和用户意图相反；
 *   · 一条失败会不会拖垮其余条；
 *   · 失败了说不说得清是哪几条。
 */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { makeHarness, countRows } from './helpers.ts'
import { RpcError } from '../src/rpc.ts'

interface BatchResult { done: string[]; failed: { id: string; code: string }[] }

describe('批量：加到今天是 set 不是 toggle', () => {
  test('已经在「我的一天」里的不会被移出去', () => {
    /* 这是接线时差点写错的一处：界面上那个按钮叫「加到今天」。
     * 用 toggleMyDay 的话，选中项里凡是已经在里面的都会被踢出来——
     * 用户点「加到今天」，结果一半进去一半出来。 */
    const h = makeHarness()
    const already = h.seed({ myDayDate: h.clock.today() })
    const fresh = h.seed()

    const r = h.rpc.dispatch('items.batch', { ids: [already, fresh], op: 'myDay' }) as BatchResult

    const day = (id: string): string | null =>
      h.db.get<{ v: string | null }>('SELECT my_day_date AS v FROM items WHERE id=?', id)!.v
    assert.equal(day(fresh), h.clock.today(), '没在里面的要加进去')
    assert.equal(day(already), h.clock.today(), '**已经在里面的必须留着**')

    // 已经在里面的那条是 NO_CHANGE，不算成功也不算错
    assert.deepEqual(r.done, [fresh])
    assert.deepEqual(r.failed.map(f => f.code), ['NO_CHANGE'])
  })
})

describe('批量：一条失败不拖垮其余', () => {
  test('记录不能闭环，但同批的待办照常闭环', () => {
    const h = makeHarness()
    const task1 = h.seed({ type: 'WORK_TASK' })
    const note = h.seed({ type: 'WORK_NOTE' })
    const task2 = h.seed({ type: 'WORK_TASK' })

    const r = h.rpc.dispatch('items.batch',
      { ids: [task1, note, task2], op: 'status', status: 'DONE' }) as BatchResult

    assert.deepEqual(r.done.sort(), [task1, task2].sort(), '两条待办都该成')
    assert.deepEqual(r.failed, [{ id: note, code: 'NOT_CLOSABLE' }], '失败要点名到条')

    const st = (id: string): string =>
      h.db.get<{ s: string }>('SELECT canonical_status AS s FROM items WHERE id=?', id)!.s
    assert.equal(st(task1), 'DONE')
    assert.equal(st(task2), 'DONE', '**排在失败项后面的也必须被处理**')
    assert.equal(st(note), 'OPEN')
  })

  test('失败的那条一个字都没写进去', () => {
    // 「不做整批原子」的前提是「每条自己原子」，否则就是脏数据
    const h = makeHarness()
    const note = h.seed({ type: 'WORK_NOTE' })
    h.rpc.dispatch('items.batch', { ids: [note], op: 'status', status: 'DONE' })
    assert.equal(countRows(h.db, 'timeline'), 0)
    assert.equal(countRows(h.db, 'edit_log'), 0)
    assert.equal(countRows(h.db, 'sync_outbox'), 0)
  })

  test('批量删除写齐墓碑', () => {
    const h = makeHarness()
    const ids = [h.seed(), h.seed(), h.seed()]
    const r = h.rpc.dispatch('items.batch', { ids, op: 'delete' }) as BatchResult
    assert.equal(r.done.length, 3)
    assert.equal(countRows(h.db, 'items'), 0)
    assert.equal(countRows(h.db, 'mobile_tombstones'), 3, '一条一个墓碑，少一个手机端就删不掉')
    assert.equal(countRows(h.db, 'sync_outbox'), 3)
  })

  test('批量改优先级', () => {
    const h = makeHarness()
    const ids = [h.seed(), h.seed()]
    h.rpc.dispatch('items.batch', { ids, op: 'priority', priority: 'high' })
    assert.equal(
      h.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM items WHERE priority='high'")!.n, 2)
    assert.equal(countRows(h.db, 'sync_outbox'), 0, '优先级是本地字段，不下行')
  })

  test('一次广播，不是 N 次', () => {
    const h = makeHarness()
    const ids = [h.seed(), h.seed(), h.seed()]
    h.rpc.dispatch('items.batch', { ids, op: 'priority', priority: 'high' })
    assert.equal(h.broadcasts.length, 1, '批量是一个 RPC，只该广播一次')
  })

  test('不存在的 id 只让自己失败', () => {
    const h = makeHarness()
    const ok = h.seed()
    const r = h.rpc.dispatch('items.batch',
      { ids: ['不存在', ok], op: 'priority', priority: 'high' }) as BatchResult
    assert.deepEqual(r.done, [ok])
    assert.deepEqual(r.failed, [{ id: '不存在', code: 'NOT_FOUND' }])
  })

  test('参数校验：op 越界、ids 超量、缺目标状态', () => {
    const h = makeHarness()
    const bad = (p: unknown, code: string) => assert.throws(
      () => h.rpc.dispatch('items.batch', p),
      (e: unknown) => { assert.ok(e instanceof RpcError); assert.equal(e.code, code); return true })

    bad({ ids: ['a'], op: 'drop' }, 'BAD_PARAMS')
    bad({ ids: 'a', op: 'delete' }, 'BAD_PARAMS')
    bad({ ids: Array.from({ length: 501 }, (_, i) => `x${i}`), op: 'delete' }, 'BAD_PARAMS')
    bad({ ids: ['a'], op: 'status', status: '已闭环' }, 'BAD_PARAMS')

    // 缺 status 不是参数错（它是可选的），是领域错，且只影响那一条
    const id = h.seed()
    const r = h.rpc.dispatch('items.batch', { ids: [id], op: 'status' }) as BatchResult
    assert.deepEqual(r.failed, [{ id, code: 'BAD_FIELD' }])
  })
})

describe('保存的筛选', () => {
  test('存了能读回来，重开也在（落的是库不是内存）', () => {
    const h = makeHarness()
    h.rpc.dispatch('filters.save', {
      name: '高优先级未闭环',
      filter: { priority: 'high', statuses: ['OPEN', 'FOLLOW_UP'] },
    })
    const list = h.rpc.dispatch('filters.list', {}) as
      { id: string; name: string; filter: Record<string, unknown> }[]
    assert.equal(list.length, 1)
    assert.equal(list[0]!.name, '高优先级未闭环')
    assert.deepEqual(list[0]!.filter, { priority: 'high', statuses: ['OPEN', 'FOLLOW_UP'] })

    // 直接查表，确认真的进了库
    assert.equal(countRows(h.db, 'saved_filters'), 1)
  })

  test('同 id 再存是更新，不是新增一条', () => {
    const h = makeHarness()
    const a = h.rpc.dispatch('filters.save', { name: '甲', filter: {} }) as { id: string }
    h.rpc.dispatch('filters.save', { id: a.id, name: '乙', filter: { due: 'overdue' } })
    const list = h.rpc.dispatch('filters.list', {}) as { name: string }[]
    assert.equal(list.length, 1)
    assert.equal(list[0]!.name, '乙')
  })

  test('删除', () => {
    const h = makeHarness()
    const a = h.rpc.dispatch('filters.save', { name: '甲', filter: {} }) as { id: string }
    h.rpc.dispatch('filters.delete', { id: a.id })
    assert.equal((h.rpc.dispatch('filters.list', {}) as unknown[]).length, 0)
    assert.throws(() => h.rpc.dispatch('filters.delete', { id: a.id }),
      (e: unknown) => { assert.ok(e instanceof RpcError); assert.equal(e.code, 'NOT_FOUND'); return true })
  })

  test('畸形筛选写不进去', () => {
    /* 写的时候放行、几天后打开应用才崩，是最难查的一类。
     * 所以形状在写入前就卡死。 */
    const h = makeHarness()
    const bad = (f: unknown) => assert.throws(
      () => h.rpc.dispatch('filters.save', { name: 'x', filter: f }),
      (e: unknown) => { assert.ok(e instanceof RpcError); assert.equal(e.code, 'BAD_PARAMS'); return true })

    bad({ types: ['NOT_A_TYPE'] })
    bad({ statuses: 'OPEN' })
    bad({ due: '快到期了' })
    bad({ 未知字段: 1 })
    bad('不是对象')
  })

  test('空名字被拒', () => {
    const h = makeHarness()
    assert.throws(() => h.rpc.dispatch('filters.save', { name: '   ', filter: {} }),
      (e: unknown) => { assert.ok(e instanceof RpcError); assert.equal(e.code, 'BAD_FIELD'); return true })
  })

  test('库里存着坏 JSON 时退化成空筛选，不让整个左栏打不开', () => {
    const h = makeHarness()
    h.db.run("INSERT INTO saved_filters (id, name, filter) VALUES ('x', '坏的', '{不是JSON')")
    const list = h.rpc.dispatch('filters.list', {}) as { filter: unknown }[]
    assert.deepEqual(list[0]!.filter, {}, '一条脏数据不该让整个列表读不出来')
  })
})
