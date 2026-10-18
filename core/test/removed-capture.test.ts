import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeHarness } from './helpers.ts'
import { METHODS, RpcError } from '../src/rpc.ts'

test('1.6 随手记与问模式入口拒绝本机及远程调用，历史元数据和事项不变', t => {
  const h = makeHarness()
  t.after(() => h.db.close())
  h.seed({ text: '必须保留的事项' })
  for (const [key, value] of Object.entries({
    capture_state: '{"text":"旧草稿"}', capture_settings: '{"defaultSide":"work"}',
    capture_batches: '["old-batch"]', capture_shortcut: 'Ctrl+Alt+Space',
  })) h.db.run('INSERT INTO meta(k,v) VALUES (?,?)', key, value)
  const snapshot = () => JSON.stringify(['items', 'timeline', 'edit_log', 'sync_outbox', 'meta']
    .map(table => h.db.all(`SELECT * FROM ${table} ORDER BY rowid`)))
  const before = snapshot()
  const methods = ['capture.settings', 'capture.configure', 'capture.record', 'capture.state',
    'capture.saveState', 'capture.hide', 'capture.recognize', 'ask.run']
  assert.deepEqual(Object.keys(METHODS).filter(name => name.startsWith('capture.') || name.startsWith('ask.')), [])
  for (const method of methods) for (const caller of ['local', 'remote'] as const) {
    assert.throws(() => h.rpc.dispatch(method, {}, caller),
      (error: unknown) => error instanceof RpcError && error.code === 'UNKNOWN_METHOD')
  }
  assert.equal(snapshot(), before)
  assert.deepEqual(h.broadcasts, [])
  for (const method of ['ai.undo', 'ai.ops', 'items.createDrafts']) assert.ok(METHODS[method])
})
