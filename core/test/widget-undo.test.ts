import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { makeHarness, countRows } from './helpers.ts'
import type { Item, DoneToken } from '../src/types.ts'
import { ingestUplink } from '../src/sync/ingest.ts'
import { RpcError } from '../src/rpc.ts'

type Token = DoneToken
type Completed = { item: Item; undoToken?: Token }
type Undone = { outcome: 'restored' | 'conflict'; item?: Item }
const complete = (h: ReturnType<typeof makeHarness>, id: string) =>
  h.rpc.dispatch('items.toggleDone', { id }) as Completed
const undo = (h: ReturnType<typeof makeHarness>, id: string, token: Token) =>
  h.rpc.dispatch('items.undoDone', { id, token }) as Undone
const snapshot = (h: ReturnType<typeof makeHarness>, id: string) => ({
  item: h.svc.get(id), revision: h.svc.revision, broadcasts: [...h.broadcasts],
  timeline: countRows(h.db, 'timeline'), edits: countRows(h.db, 'edit_log'),
  outbox: countRows(h.db, 'sync_outbox'),
})

test('条件撤销：匹配完成令牌恢复 OPEN，并广播新 revision', () => {
  const h = makeHarness()
  try {
    const id = h.seed()
    const done = complete(h, id)
    assert.deepEqual(done.undoToken, {
      localEditId: h.db.get<{ n: number }>('SELECT MAX(id) AS n FROM edit_log WHERE item_id=?', id)!.n,
      itemVersion: createHash('sha256').update(JSON.stringify(h.db.get('SELECT * FROM items WHERE id=?', id))).digest('hex'),
    })
    const result = undo(h, id, done.undoToken!)
    assert.equal(result.outcome, 'restored')
    assert.equal(result.item!.status, 'OPEN')
    assert.deepEqual(h.broadcasts, [1, 2])
  } finally { h.db.close() }
})

for (const state of ['OPEN', 'DONE'] as const) {
  test(`条件撤销：同步改成 ${state} 且版本戳不符时，四表与广播均不写`, () => {
    const h = makeHarness()
    try {
      const id = h.seed(), done = complete(h, id)
      h.db.run('UPDATE items SET canonical_status=?,updated_at_ms=updated_at_ms+100,status_updated_at_ms=status_updated_at_ms+100 WHERE id=?', state, id)
      const before = snapshot(h, id)
      assert.equal(undo(h, id, done.undoToken!).outcome, 'conflict')
      assert.deepEqual(snapshot(h, id), before)
    } finally { h.db.close() }
  })
}

test('条件撤销：同一令牌第二次必冲突，不会重新完成', () => {
  const h = makeHarness()
  try {
    const id = h.seed(), done = complete(h, id)
    assert.equal(undo(h, id, done.undoToken!).outcome, 'restored')
    const before = snapshot(h, id)
    assert.equal(undo(h, id, done.undoToken!).outcome, 'conflict')
    assert.deepEqual(snapshot(h, id), before)
  } finally { h.db.close() }
})

test('条件撤销：重复事项仍 OPEN，不返回令牌，伪造当前令牌也冲突', () => {
  const h = makeHarness()
  try {
    const id = h.seed({ dueAt: '2026-02-02', repeat: JSON.stringify({ kind: 'daily' }) })
    const done = complete(h, id)
    assert.equal(done.item.status, 'OPEN')
    assert.equal(done.undoToken, undefined)
    const before = snapshot(h, id)
    assert.equal(undo(h, id, h.svc.doneToken(id)).outcome, 'conflict')
    assert.deepEqual(snapshot(h, id), before)
  } finally { h.db.close() }
})

test('条件撤销：与普通取消完成同一领域写入，倒退时钟仍抬戳并排 status 出站', () => {
  const normal = makeHarness(), guarded = makeHarness()
  try {
    const a = normal.seed({ id: 'same' }), b = guarded.seed({ id: 'same' })
    complete(normal, a)
    const done = complete(guarded, b)
    normal.clock.tick(-100000); guarded.clock.tick(-100000)
    const expected = complete(normal, a)
    const result = undo(guarded, b, done.undoToken!)
    assert.deepEqual(result.item, expected.item)
    assert.ok(result.item!.statusUpdatedAtMs > done.item.statusUpdatedAtMs)
    assert.equal(result.item!.updatedAtMs, done.item.updatedAtMs)
    for (const table of ['timeline', 'edit_log', 'sync_outbox']) {
      assert.deepEqual(guarded.db.all(`SELECT * FROM ${table}`), normal.db.all(`SELECT * FROM ${table}`))
    }
    const outbox = guarded.db.all<{ event: string; payload: string }>('SELECT event,payload FROM sync_outbox')
    assert.equal(outbox.at(-1)!.event, 'status')
    assert.equal(JSON.parse(outbox.at(-1)!.payload).status_updated_at_ms, result.item!.statusUpdatedAtMs)
  } finally { normal.db.close(); guarded.db.close() }
})

test('条件撤销：读校验与写入持同一事务，事务外读取会注入同步 OPEN', () => {
  const h = makeHarness()
  try {
    const id = h.seed(), done = complete(h, id)
    const get = h.db.get.bind(h.db), tx = h.db.tx.bind(h.db)
    let depth = 0, unprotectedReads = 0
    h.db.tx = fn => tx(() => { depth++; try { return fn() } finally { depth-- } })
    h.db.get = (sql, ...params) => {
      const row = get(sql, ...params)
      if (sql === 'SELECT * FROM items WHERE id = ?' && depth === 0) {
        unprotectedReads++
        h.db.run('UPDATE items SET canonical_status=\'OPEN\',updated_at_ms=updated_at_ms+100,status_updated_at_ms=status_updated_at_ms+100 WHERE id=?', id)
      }
      return row as never
    }
    const result = undo(h, id, done.undoToken!)
    assert.equal(result.item!.status, 'OPEN')
    assert.equal(unprotectedReads, 0, '校验必须在持写锁的事务内读取')
  } finally { h.db.close() }
})

test('条件撤销：重复 requestId 也重新核验，同令牌第二次返回冲突', () => {
  const h = makeHarness()
  try {
    const id = h.seed(), done = complete(h, id)
    const params = { id, token: done.undoToken }
    assert.equal((h.rpc.dispatch('items.undoDone', params, 'local', 'retry-undo') as Undone).outcome, 'restored')
    const before = snapshot(h, id)
    assert.equal((h.rpc.dispatch('items.undoDone', params, 'local', 'retry-undo') as Undone).outcome, 'conflict')
    assert.deepEqual(snapshot(h, id), before)
  } finally { h.db.close() }
})

test('条件撤销：旧 DONE 经过真实同步 LWW 摄取也无法盖回 OPEN', () => {
  const h = makeHarness()
  try {
    const id = h.seed({ id: 'sj-undo' }), done = complete(h, id)
    const restored = undo(h, id, done.undoToken!).item!
    const stats = ingestUplink({ db: h.db, nowMs: () => h.clock.nowMs() }, {
      schema_version: '1.0', protocol_version: '1.1',
      capabilities: { canonical_three_types: true, canonical_three_statuses: true, field_presence: true, tombstones: true },
      generated_at: '2026-02-02T12:00:00+08:00', recent_closed: [],
      items: [{ id, canonical_type: 'WORK_TASK', canonical_status: 'DONE', text: done.item.text,
        business_date: done.item.businessDate, created_at_ms: done.item.createdAtMs, created_by: 'sj',
        updated_at_ms: done.item.updatedAtMs, status_updated_at_ms: done.item.statusUpdatedAtMs }],
    })
    assert.deepEqual(stats.malformed, [])
    assert.equal(h.svc.get(id).status, 'OPEN')
    assert.equal(h.svc.get(id).statusUpdatedAtMs, restored.statusUpdatedAtMs)
  } finally { h.db.close() }
})

test('条件撤销：RPC 拒绝缺失或非法令牌及远程调用，拒绝时不写', () => {
  const h = makeHarness()
  try {
    const id = h.seed(), done = complete(h, id), before = snapshot(h, id)
    for (const token of [undefined, null, {}, { updatedAtMs: -1, statusUpdatedAtMs: 1 }, { updatedAtMs: 1, statusUpdatedAtMs: '1' }]) {
      assert.throws(() => h.rpc.dispatch('items.undoDone', { id, token }), (e: unknown) => e instanceof RpcError && e.code === 'BAD_PARAMS')
    }
    assert.throws(() => h.rpc.dispatch('items.undoDone', { id, token: done.undoToken }, 'remote'), (e: unknown) => e instanceof RpcError && e.code === 'FORBIDDEN')
    assert.deepEqual(snapshot(h, id), before)
  } finally { h.db.close() }
})
