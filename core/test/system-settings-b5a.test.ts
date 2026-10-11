import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Rpc, RpcError, METHODS } from '../src/rpc.ts'
import { makeHarness } from './helpers.ts'

test('B5a RPC 全部 local-only；远程调用在门面前被拒，UI 偏好不进入远程 registry', () => {
  const h = makeHarness()
  try {
    for (const [method, params] of [
      ['app.autostart.get', {}], ['app.autostart.set', { on: true }],
      ['widget.settings', {}], ['widget.configure', { opacity: 0.6, hoverOpaque: true }],
      ['widget.hover', { inside: true }],
    ] as const) {
      assert.equal(METHODS[method]?.permission, 'local-only')
      assert.throws(() => h.rpc.dispatch(method, params, 'remote'), (e: unknown) => e instanceof RpcError && e.code === 'FORBIDDEN')
    }
    for (const method of ['app.getUiState', 'app.setUiState']) {
      assert.equal(METHODS[method], undefined)
      assert.throws(() => h.rpc.dispatch(method, { closeAction: 'quit' }, 'remote'), (e: unknown) => e instanceof RpcError && e.code === 'UNKNOWN_METHOD')
    }
  } finally { h.db.close() }
})
test('自启异步读写和不透明度参数校验，合法补丁夹取传到同一门面，hover 不广播', async () => {
  const h = makeHarness()
  const calls: unknown[] = [], revisions: number[] = []
  const view = { supported: true, on: false, state: 'off' as const, portable: true }
  const rpc = new Rpc({ items: h.svc, filters: {} as never, templates: {} as never, sync: null, remote: null, saveFile: null,
    autostart: { get: async () => view, set: async input => { calls.push(input); return view } },
    widget: { settings: () => ({ opacity: 1, hoverOpaque: true }), configure: p => { calls.push(p); return p }, record: () => null,
      hover: p => { calls.push(p); return { ok: true } } },
  }, revision => revisions.push(revision))
  try {
    assert.deepEqual(await rpc.dispatch('app.autostart.get', {}), view)
    assert.deepEqual(await rpc.dispatch('app.autostart.set', { on: true }), view)
    assert.deepEqual(calls.pop(), { on: true })
    assert.deepEqual(rpc.dispatch('widget.configure', { opacity: -1, hoverOpaque: false }), { opacity: 0.4, hoverOpaque: false })
    assert.deepEqual(rpc.dispatch('widget.configure', { opacity: 9 }), { opacity: 1 })
    const before = revisions.length
    assert.deepEqual(rpc.dispatch('widget.hover', { inside: false }), { ok: true })
    assert.equal(revisions.length, before)
    for (const [method, params] of [
      ['app.autostart.set', {}], ['app.autostart.set', { on: 'yes' }], ['app.autostart.set', { on: true, path: 'x' }],
      ['widget.configure', { opacity: NaN }], ['widget.configure', { opacity: Infinity }], ['widget.configure', { opacity: '0.4' }],
      ['widget.configure', { hoverOpaque: 1 }], ['widget.hover', {}], ['widget.hover', { inside: 'yes' }],
    ] as const) {
      assert.throws(() => rpc.dispatch(method, params), (e: unknown) => e instanceof RpcError && e.code === 'BAD_PARAMS')
    }
  } finally { h.db.close() }
})
