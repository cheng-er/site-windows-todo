import { test } from 'node:test'
import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { makeHarness } from './helpers.ts'
import type { Item } from '../src/types.ts'

test('5000 条 DONE 列表用固定数量查询批量生成令牌，等价于详情且可撤销', t => {
  const h = makeHarness()
  t.after(() => h.db.close())
  h.db.tx(() => {
    for (let n = 0; n < 5000; n++) h.seed({ id: `done-${n}`, status: 'DONE' })
  })
  // 混入非零审计序号，防止批量令牌偷偷固定为 0。
  h.svc.patch('done-0', { note: '本地审计' })
  const realAll = h.db.all, realGet = h.db.get
  let queries = 0
  h.db.all = (...args) => { queries++; return realAll(...args) }
  h.db.get = (...args) => { queries++; return realGet(...args) }
  const start = performance.now()
  const items = h.rpc.dispatch('items.list', {}) as Item[]
  const elapsed = performance.now() - start
  h.db.all = realAll; h.db.get = realGet
  console.log(`5000 DONE items.list: ${elapsed.toFixed(1)}ms, ${queries} SQL 查询`)
  assert.equal(items.length, 5000)
  assert.ok(queries <= 2, `列表不应随 DONE 数产生 N+1 查询，实际 ${queries}`)
  for (const id of ['done-0', 'done-1', 'done-4999']) {
    assert.deepEqual(items.find(i => i.id === id)!.doneToken, h.svc.doneToken(id))
  }
  assert.equal(h.svc.undoDone('done-0', items.find(i => i.id === 'done-0')!.doneToken!).outcome, 'restored')
  const open = h.rpc.dispatch('items.list', { status: 'OPEN' }) as Item[]
  assert.equal(open.length, 1)
  assert.equal(open[0]!.doneToken, undefined)
})
