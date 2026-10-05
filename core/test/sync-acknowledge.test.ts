/* 拒收 / 冲突的「知道了」。
 *
 * handled 只在用户改了同一字段时才会被置上，看过但不改的条目会一直挂着。
 * 确认只把本机行标成 handled=1：不删行、不改库结构、不进同步。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { openDb, type Db } from '../src/db.ts'
import { Rpc, RpcError, METHODS } from '../src/rpc.ts'
import { acknowledgeV2, visibleV2 } from '../src/sync/v2-storage.ts'
import { rejection } from '../src/sync/v2-ingest.ts'
import { ItemService } from '../src/service/items.ts'
import { FilterService } from '../src/service/filters.ts'
import { TemplateService } from '../src/service/templates.ts'
import { FakeClock, SeqIds } from './helpers.ts'
import type { SyncFacade } from '../src/rpc.ts'

const SCHEMA = readFileSync(fileURLToPath(new URL('../schema/001-init.sql', import.meta.url)), 'utf8')

function open(): Db {
  const db = openDb(':memory:')
  db.exec(SCHEMA)
  return db
}

function seedItem(db: Db, id: string, text: string): void {
  db.run(
    `INSERT INTO items (id, canonical_type, canonical_status, text, business_date,
       created_by, created_at_ms, updated_at_ms, status_updated_at_ms)
     VALUES (?, 'WORK_TASK', 'OPEN', ?, '2026-10-01', 'pc', 1000, 1000, 1000)`,
    id, text,
  )
}

function insertRejection(db: Db, identity: string, itemId: string): void {
  db.run(
    'INSERT INTO sync_v2_rejections(identity,item_id,field,reason,evidence) VALUES (?,?,?,?,?)',
    identity, itemId, 'domain', 'ISSUE_MUST_BE_WORK', '{"kept":true}',
  )
}

function insertConflict(db: Db, identity: string, itemId: string): void {
  db.run(
    'INSERT INTO sync_v2_conflicts(identity,item_id,field,evidence) VALUES (?,?,?,?)',
    identity, itemId, 'my_day_date', '{"local":{"value":"2026-10-03"}}',
  )
}

function rpcFor(db: Db): Rpc {
  const sync: SyncFacade = {
    status: () => ({}),
    settings: () => ({}),
    configure: () => ({}),
    runNow: async () => ({}),
    abandonPendingDelivery: () => ({}),
    acknowledge: (input) => acknowledgeV2(db, input),
  }
  return new Rpc({
    items: new ItemService({ db, clock: new FakeClock(), ids: new SeqIds() }),
    filters: new FilterService(db, () => 'f'),
    templates: new TemplateService(db, () => 't'),
    saveFile: null,
    remote: null,
    sync,
  })
}

function expectCode(fn: () => unknown, code: string): void {
  assert.throws(fn, (e: unknown) => {
    assert.ok(e instanceof RpcError, `应抛 RpcError，实际 ${String(e)}`)
    assert.equal(e.code, code)
    return true
  })
}

test('单条确认后不再出现，行还在且 handled=1，另一条不动', () => {
  const db = open()
  try {
    seedItem(db, 'item', '浇筑底板')
    insertRejection(db, 'drop', 'item')
    insertRejection(db, 'keep', 'item')
    insertConflict(db, 'conflict', 'item')
    const beforeOutbox = db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sync_outbox')!.n
    rpcFor(db).dispatch('sync.acknowledge', { kind: 'rejection', identity: 'drop' })
    assert.deepEqual(visibleV2(db).rejections.map(r => r.identity), ['keep'])
    assert.deepEqual(visibleV2(db).conflicts.map(r => r.identity), ['conflict'])
    const row = db.get<{ handled: number; evidence: string; item_id: string }>(
      'SELECT handled, evidence, item_id FROM sync_v2_rejections WHERE identity=?', 'drop',
    )
    assert.ok(row, '确认只标 handled，不删行')
    assert.equal(row.handled, 1)
    assert.equal(row.evidence, '{"kept":true}')
    assert.equal(row.item_id, 'item')
    assert.equal(db.get<{ handled: number }>('SELECT handled FROM sync_v2_rejections WHERE identity=?', 'keep')!.handled, 0)
    assert.equal(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sync_outbox')!.n, beforeOutbox)
  } finally { db.close() }
})

test('all 把两张表都标上，行仍留着', () => {
  const db = open()
  try {
    insertRejection(db, 'r', 'item-r')
    insertConflict(db, 'c', 'item-c')
    const rpc = rpcFor(db)
    rpc.dispatch('sync.acknowledge', { all: true })
    rpc.dispatch('sync.acknowledge', { all: true })
    assert.equal(visibleV2(db).rejections.length, 0)
    assert.equal(visibleV2(db).conflicts.length, 0)
    assert.equal(db.get<{ handled: number }>('SELECT handled FROM sync_v2_rejections WHERE identity=?', 'r')!.handled, 1)
    assert.equal(db.get<{ handled: number }>('SELECT handled FROM sync_v2_conflicts WHERE identity=?', 'c')!.handled, 1)
    assert.equal(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sync_v2_rejections')!.n, 1)
    assert.equal(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sync_v2_conflicts')!.n, 1)
  } finally { db.close() }
})

test('all 的返回值只计 handled=0 的行', () => {
  const db = open()
  try {
    insertRejection(db, 'done', 'item-d')
    insertRejection(db, 'open', 'item-o')
    insertConflict(db, 'done-c', 'item-c')
    db.run('UPDATE sync_v2_rejections SET handled=1 WHERE identity=?', 'done')
    db.run('UPDATE sync_v2_conflicts SET handled=1 WHERE identity=?', 'done-c')
    const result = acknowledgeV2(db, { all: true })
    assert.equal(result.acknowledged, 1)
    assert.equal(db.get<{ handled: number }>('SELECT handled FROM sync_v2_rejections WHERE identity=?', 'done')!.handled, 1)
    assert.equal(db.get<{ handled: number }>('SELECT handled FROM sync_v2_rejections WHERE identity=?', 'open')!.handled, 1)
    assert.equal(db.get<{ handled: number }>('SELECT handled FROM sync_v2_conflicts WHERE identity=?', 'done-c')!.handled, 1)
    assert.equal(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sync_v2_rejections')!.n, 2)
    assert.equal(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sync_v2_conflicts')!.n, 1)
  } finally { db.close() }
})

test('identity 不存在返回 NOT_FOUND，不误伤另一张表', () => {
  const db = open()
  try {
    insertRejection(db, 'r', 'item')
    const rpc = rpcFor(db)
    expectCode(() => rpc.dispatch('sync.acknowledge', { kind: 'rejection', identity: 'missing' }), 'NOT_FOUND')
    expectCode(() => rpc.dispatch('sync.acknowledge', { kind: 'conflict', identity: 'r' }), 'NOT_FOUND')
    assert.equal(db.get<{ handled: number }>('SELECT handled FROM sync_v2_rejections WHERE identity=?', 'r')!.handled, 0)
    assert.equal(visibleV2(db).rejections.length, 1)
  } finally { db.close() }
})

test('多余字段或类型不对一律拒绝，且不改库', () => {
  const db = open()
  try {
    insertRejection(db, 'r', 'item')
    const rpc = rpcFor(db)
    const bad = [
      { all: false },
      { all: 'true' },
      { all: true, extra: 1 },
      { all: true, kind: 'rejection', identity: 'r' },
      { kind: 'rejection', identity: 'r', extra: 1 },
      { kind: 'nope', identity: 'r' },
      { kind: 'rejection', identity: '' },
      { kind: 'rejection', identity: 1 },
      { kind: 1, identity: 'r' },
      { kind: 'rejection' },
      { identity: 'r' },
      {},
      null,
      [],
      'all',
    ]
    for (const params of bad) expectCode(() => rpc.dispatch('sync.acknowledge', params), 'BAD_PARAMS')
    assert.equal(db.get<{ handled: number }>('SELECT handled FROM sync_v2_rejections WHERE identity=?', 'r')!.handled, 0)
  } finally { db.close() }
})

test('sync.acknowledge 是 local-only，远程调用被拒且不改库', () => {
  const db = open()
  try {
    insertRejection(db, 'r', 'item')
    insertConflict(db, 'c', 'item')
    assert.equal(METHODS['sync.acknowledge']?.permission, 'local-only')
    expectCode(() => rpcFor(db).dispatch('sync.acknowledge', { all: true }, 'remote'), 'FORBIDDEN')
    assert.equal(db.get<{ handled: number }>('SELECT handled FROM sync_v2_rejections WHERE identity=?', 'r')!.handled, 0)
    assert.equal(db.get<{ handled: number }>('SELECT handled FROM sync_v2_conflicts WHERE identity=?', 'c')!.handled, 0)
  } finally { db.close() }
})

test('确认之后，手机下次同步进来的新拒收照常出现', () => {
  const db = open()
  try {
    seedItem(db, 'item', '浇筑底板')
    insertRejection(db, 'old', 'item')
    rpcFor(db).dispatch('sync.acknowledge', { kind: 'rejection', identity: 'old' })
    rejection(db, 'new-event', 'item', 'domain', 'VERSION_COLLISION', { event_id: 'e2' })
    assert.deepEqual(visibleV2(db).rejections.map(r => r.identity), ['new-event'])
    const old = db.get<{ handled: number; evidence: string }>(
      'SELECT handled, evidence FROM sync_v2_rejections WHERE identity=?', 'old',
    )
    assert.equal(old?.handled, 1)
    assert.equal(old?.evidence, '{"kept":true}')
  } finally { db.close() }
})

test('视图带 identity 和标题：有标题、退回 id、已删除', () => {
  const db = open()
  try {
    seedItem(db, 'live', '浇筑底板')
    seedItem(db, 'gone', '已拆的模板')
    insertRejection(db, 'r-live', 'live')
    insertRejection(db, 'r-miss', 'missing-id')
    insertConflict(db, 'c-gone', 'gone')
    db.run('DELETE FROM items WHERE id=?', 'gone')
    db.run(
      `INSERT INTO mobile_tombstones (item_id, local_item_id, deleted_at_ms, origin, last_known_type)
       VALUES ('gone', 'gone', 1, 'pc', 'WORK_TASK')`,
    )
    const vis = visibleV2(db)
    const rejectionTitle = Object.fromEntries(vis.rejections.map(r => [r.identity, r.title]))
    assert.equal(rejectionTitle['r-live'], '浇筑底板')
    assert.equal(rejectionTitle['r-miss'], 'missing-id')
    assert.equal(vis.conflicts.find(r => r.identity === 'c-gone')?.title, '（已删除的事项）')
    assert.equal(vis.rejections.find(r => r.identity === 'r-live')?.item_id, 'live')
  } finally { db.close() }
})

test('改安排日、跟随提醒、延期截止、改归属才把对应字段标成已处理', () => {
  const db = open()
  try {
    seedItem(db, 'item', '底板')
    db.run(
      `UPDATE items SET due_at='2026-10-01', due_updated_at_ms=1000, my_day_date='2026-10-01',
         remind_at='2026-10-01T07:00:00.000Z', remind_updated_at_ms=1000 WHERE id='item'`,
    )
    const reject = (identity: string, field: string) => db.run(
      'INSERT INTO sync_v2_rejections(identity,item_id,field,reason,evidence) VALUES (?,?,?,?,?)',
      identity, 'item', field, 'X', '{}',
    )
    reject('r-day', 'my_day_date')
    reject('r-day-alias', 'my_day')
    reject('r-remind', 'remind_at')
    reject('r-due', 'due_at')
    reject('r-domain', 'domain')
    reject('r-text', 'text')
    db.run(
      'INSERT INTO sync_v2_conflicts(identity,item_id,field,evidence) VALUES (?,?,?,?)',
      'c-day', 'item', 'my_day_date', '{}',
    )
    const handled = (identity: string, table = 'sync_v2_rejections') =>
      db.get<{ handled: number }>(`SELECT handled FROM ${table} WHERE identity=?`, identity)!.handled
    const rpc = rpcFor(db)
    rpc.dispatch('items.patch', { id: 'item', text: '改正文' })
    assert.equal(handled('r-text'), 0)
    assert.equal(handled('r-day'), 0)
    rpc.dispatch('items.setPlanDate', { id: 'item', date: '2026-10-06' })
    assert.equal(handled('r-day'), 1)
    assert.equal(handled('r-day-alias'), 1)
    assert.equal(handled('c-day', 'sync_v2_conflicts'), 1)
    assert.equal(handled('r-remind'), 1)
    assert.equal(handled('r-due'), 0)
    assert.equal(handled('r-domain'), 0)
    rpc.dispatch('items.delay', { id: 'item', trigger: 'due', toDue: '2026-10-08', reason: '天气', note: '' })
    assert.equal(handled('r-due'), 1)
    rpc.dispatch('items.setDomain', { id: 'item', domain: 'daily' })
    assert.equal(handled('r-domain'), 1)
    assert.equal(handled('r-text'), 0)
    assert.equal(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sync_v2_rejections')!.n, 6)
    assert.equal(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sync_v2_conflicts')!.n, 1)
  } finally { db.close() }
})
