import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeHarness } from './helpers.ts'
import { FilterService } from '../src/service/filters.ts'
import { TemplateService } from '../src/service/templates.ts'
import { METHODS, RpcError } from '../src/rpc.ts'

test('早上汇总 RPC 接受打开全部事项，拒绝已删除页面的动作，仍仅限本机', () => {
  const method = METHODS['reminders.act']!
  assert.equal(method.permission, 'local-only')
  assert.deepEqual(method.parse({ cardId: 'morning', action: 'openAll' }), { cardId: 'morning', action: 'openAll' })
  assert.throws(() => method.parse({ cardId: 'morning', action: 'openMyDay' }))
})

test('1.6 清单与模板 RPC 拒绝调用，历史数据和数据库结构不变', t => {
  const h = makeHarness()
  t.after(() => h.db.close())
  const id = h.seed({ text: '保留的事项' })
  h.db.run('UPDATE items SET manual_urgent = 1 WHERE id = ?', id)
  new FilterService(h.db, () => 'old-filter').save({ name: '旧清单', filter: { types: ['WORK_TASK'] } })
  new TemplateService(h.db, () => 'old-template').save({ name: '旧模板', rows: [{ type: 'WORK_TASK', text: '旧条目' }] })
  const snapshot = () => JSON.stringify([
    h.db.all("SELECT type,name,sql FROM sqlite_master ORDER BY name"),
    ...['items', 'timeline', 'edit_log', 'sync_outbox', 'meta', 'saved_filters']
      .map(table => h.db.all(`SELECT * FROM ${table} ORDER BY rowid`)),
  ])
  const before = snapshot()
  for (const method of ['filters.list', 'filters.save', 'filters.delete', 'templates.list',
    'templates.save', 'templates.delete', 'templates.apply']) {
    assert.equal(METHODS[method], undefined)
    for (const caller of ['local', 'remote'] as const) {
      assert.throws(() => h.rpc.dispatch(method, {}, caller),
        (e: unknown) => e instanceof RpcError && e.code === 'UNKNOWN_METHOD')
    }
  }
  assert.equal(snapshot(), before)
  assert.ok(METHODS['ai.undo'])
  assert.ok(METHODS['ai.ops'])
})
