import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeHarness, countRows } from './helpers.ts'
import type { DoneToken, Item, UndoDoneResult } from '../src/types.ts'
import { RpcError } from '../src/rpc.ts'
import { ingestUplink } from '../src/sync/ingest.ts'

type Harness = ReturnType<typeof makeHarness>
const complete = (h: Harness, id: string) => h.rpc.dispatch('items.toggleDone', { id }) as { item: Item; undoToken: DoneToken }
const undo = (h: Harness, id: string, token: DoneToken, restorePrevious = true) =>
  h.rpc.dispatch('items.undoDone', { id, token, restorePrevious }) as UndoDoneResult
const snapshot = (h: Harness, id: string) => ({
  item: h.svc.get(id), revision: h.svc.revision, broadcasts: [...h.broadcasts],
  rows: ['timeline', 'edit_log', 'sync_outbox'].map(table => countRows(h.db, table)),
})

for (const status of ['OPEN', 'FOLLOW_UP'] as const) {
  test(`R1: restorePrevious 从服务端完成审计恢复 ${status}，抬戳并同步`, () => {
    const h = makeHarness()
    try {
      const id = h.seed({ status }), done = complete(h, id)
      h.clock.tick(-100000)
      const restored = undo(h, id, done.undoToken)
      assert.equal(restored.outcome, 'restored')
      assert.equal(restored.item!.status, status)
      assert.ok(restored.item!.statusUpdatedAtMs > done.item.statusUpdatedAtMs)
      assert.equal(restored.item!.closedAtMs, undefined)
      assert.equal(restored.item!.closedBy, undefined)
      const out = h.db.get<{ event: string; payload: string }>('SELECT event,payload FROM sync_outbox ORDER BY id DESC LIMIT 1')!
      assert.equal(out.event, 'status')
      assert.equal(JSON.parse(out.payload).canonical_status, status)
      assert.deepEqual(h.broadcasts, [1, 2])
      ingestUplink({ db: h.db, nowMs: () => h.clock.nowMs() }, {
        schema_version: '1.0', protocol_version: '1.1',
        capabilities: { canonical_three_types: true, canonical_three_statuses: true, field_presence: true, tombstones: true },
        generated_at: '2026-02-02T12:00:00+08:00', recent_closed: [],
        items: [{ id, canonical_type: 'WORK_TASK', canonical_status: 'DONE', text: done.item.text,
          business_date: done.item.businessDate, created_at_ms: done.item.createdAtMs, created_by: 'sj',
          updated_at_ms: done.item.updatedAtMs, status_updated_at_ms: done.item.statusUpdatedAtMs }],
      })
      assert.equal(h.svc.get(id).status, status)
    } finally { h.db.close() }
  })
}

test('R1: 旧调用不传 restorePrevious 或传 false，仍按取消完成回 OPEN', () => {
  const h = makeHarness()
  try {
    for (const restorePrevious of [undefined, false]) {
      const id = h.seed({ status: 'FOLLOW_UP' }), done = complete(h, id)
      const result = h.rpc.dispatch('items.undoDone', { id, token: done.undoToken, restorePrevious }) as UndoDoneResult
      assert.equal(result.item!.status, 'OPEN')
    }
  } finally { h.db.close() }
})

for (const later of ['local', 'sync', 'repeat'] as const) {
  test(`R1: ${later} 后旧令牌冲突，四表和 revision/广播不变`, () => {
    const h = makeHarness()
    try {
      const id = h.seed(), done = complete(h, id)
      if (later === 'local') h.svc.setStatus(id, 'FOLLOW_UP')
      if (later === 'sync') h.db.run("UPDATE items SET text='同步的新正文',updated_at_ms=updated_at_ms+1 WHERE id=?", id)
      if (later === 'repeat') { h.svc.toggleDone(id); h.svc.toggleDone(id) }
      const before = snapshot(h, id)
      assert.equal(undo(h, id, done.undoToken).outcome, 'conflict')
      assert.deepEqual(snapshot(h, id), before)
    } finally { h.db.close() }
  })
}

test('R1: 当前版本缺少可信完成审计时拒绝恢复，不猜 OPEN', () => {
  const h = makeHarness()
  try {
    const id = h.seed({ status: 'DONE' }), token = h.svc.doneToken(id), before = snapshot(h, id)
    assert.equal(undo(h, id, token).outcome, 'conflict')
    assert.deepEqual(snapshot(h, id), before)
  } finally { h.db.close() }
})

test('R1: 完成后编辑正文，再取当前令牌也不能冒充那次完成', () => {
  const h = makeHarness()
  try {
    const id = h.seed({ status: 'FOLLOW_UP' })
    complete(h, id)
    h.svc.patch(id, { text: '之后编辑' })
    const before = snapshot(h, id)
    assert.equal(undo(h, id, h.svc.doneToken(id)).outcome, 'conflict')
    assert.deepEqual(snapshot(h, id), before)
  } finally { h.db.close() }
})

test('R1: restorePrevious 必须为布尔值，失败不写', () => {
  const h = makeHarness()
  try {
    const id = h.seed(), done = complete(h, id), before = snapshot(h, id)
    assert.throws(() => h.rpc.dispatch('items.undoDone', { id, token: done.undoToken, restorePrevious: 'FOLLOW_UP' }),
      (e: unknown) => e instanceof RpcError && e.code === 'BAD_PARAMS')
    assert.deepEqual(snapshot(h, id), before)
  } finally { h.db.close() }
})

test('R1: 恢复原状态的四表写入失败时整笔回滚，不广播成功', () => {
  const h = makeHarness()
  try {
    const id = h.seed({ status: 'FOLLOW_UP' }), done = complete(h, id), before = snapshot(h, id)
    h.db.exec("CREATE TRIGGER fail_undo BEFORE INSERT ON sync_outbox BEGIN SELECT RAISE(ABORT, 'injected failure'); END")
    assert.throws(() => undo(h, id, done.undoToken), (e: unknown) => e instanceof RpcError && e.code === 'INTERNAL')
    assert.deepEqual(snapshot(h, id), before)
  } finally { h.db.close() }
})

test('R1: 恢复 FOLLOW_UP 后同 requestId 再次调用也重新核验并冲突', () => {
  const h = makeHarness()
  try {
    const id = h.seed({ status: 'FOLLOW_UP' }), done = complete(h, id)
    const params = { id, token: done.undoToken, restorePrevious: true }
    assert.equal((h.rpc.dispatch('items.undoDone', params, 'local', 'same-request') as UndoDoneResult).outcome, 'restored')
    const before = snapshot(h, id)
    assert.equal((h.rpc.dispatch('items.undoDone', params, 'local', 'same-request') as UndoDoneResult).outcome, 'conflict')
    assert.deepEqual(snapshot(h, id), before)
  } finally { h.db.close() }
})
