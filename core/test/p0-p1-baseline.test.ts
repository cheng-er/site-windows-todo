import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { makeHarness, seqDeliveryId } from './helpers.ts'
import { startFakeDav, type FakeDav } from './fake-webdav.ts'
import { runSync, DOWNLINK_FILE, UPLINK_FILE } from '../src/sync/engine.ts'
import { findDueReminders } from '../src/reminders.ts'
import { ingestUplink } from '../src/sync/ingest.ts'
import type { ItemRow } from '../src/service/mapper.ts'

let dav: FakeDav
before(async () => { dav = await startFakeDav() })
after(async () => { await dav.close() })

const NOW = Date.parse('2026-08-25T01:00:00.000Z')
const path = (name: string) => `/sync/${name}`
const fullUplink = (extra: Record<string, unknown> = {}) => JSON.stringify({
  schema_version: '1.0',
  protocol_version: '1.1',
  capabilities: {
    canonical_three_types: true,
    canonical_three_statuses: true,
    field_presence: true,
    tombstones: true,
    downlink_ack_v1: true,
  },
  generated_at: '2026-08-25T09:00:00.000+08:00',
  items: [],
  recent_closed: [],
  ...extra,
})
const makeDeliveryId = seqDeliveryId('p0')
const sync = (h: ReturnType<typeof makeHarness>) => ({
  db: h.db,
  dav: client(),
  nowMs: () => NOW,
  today: () => '2026-08-25',
  makeDeliveryId,
})
const client = () => ({
  writable: true,
  where: 'fake://sync',
  get: async (name: string) => dav.files.get(path(name)) ?? null,
  put: async (name: string, body: string) => { dav.files.set(path(name), body) },
})

describe('任务 A · 原缺陷复现（桌面 core）', () => {
  test('R0：首次 PUT 后未收到手机 ACK 时 outbox 仍应未确认', async () => {
    dav.reset()
    const h = makeHarness()
    dav.files.set(path(UPLINK_FILE), fullUplink())
    const id = h.seed()
    h.db.run("INSERT INTO sync_outbox (at_ms, event, item_id, payload) VALUES (1, 'create', ?, '{}')", id)

    await runSync(sync(h))

    assert.equal(
      h.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sync_outbox WHERE delivered = 0')!.n,
      1,
      'PUT 成功不是手机已确认',
    )
  })

  test('R0：手机未拉取时第二轮应重发同一批而不是空信封', async () => {
    dav.reset()
    const h = makeHarness()
    dav.files.set(path(UPLINK_FILE), fullUplink())
    const id = h.seed()
    h.db.run("INSERT INTO sync_outbox (at_ms, event, item_id, payload) VALUES (1, 'create', ?, '{}')", id)

    const first = await runSync(sync(h))
    const firstEvents = first.downlink?.envelope.events
    const firstEnvelope = dav.files.get(path(DOWNLINK_FILE))
    const second = await runSync(sync(h))

    assert.ok(firstEvents?.length === 1)
    assert.deepEqual(second.downlink?.envelope.events, firstEvents)
    assert.equal(second.downlink?.envelope.events[0]?.item_id, id)
    assert.equal(dav.files.get(path(DOWNLINK_FILE)), firstEnvelope, '重试必须复用同一份精确信封')
  })

  test('R0：mergedRowIds 与 pending 在同一事务结算，真正事件仍等 ACK', async () => {
    dav.reset()
    const h = makeHarness()
    dav.files.set(path(UPLINK_FILE), fullUplink())
    const id = h.seed()
    h.db.run("INSERT INTO sync_outbox (at_ms, event, item_id, payload) VALUES (1, 'status', ?, '{}')", id)
    h.db.run("INSERT INTO sync_outbox (at_ms, event, item_id, payload) VALUES (2, 'status', ?, '{}')", id)

    const first = await runSync(sync(h))
    const pending = JSON.parse(h.db.get<{ v: string }>(
      "SELECT v FROM meta WHERE k = 'sync_pending_downlink_v1'",
    )!.v) as { rowIds: number[] }
    assert.equal(first.downlink?.rowIds.length, 1)
    assert.equal(pending.rowIds.length, 1)
    assert.equal(h.db.get<{ n: number }>(
      'SELECT COUNT(*) AS n FROM sync_outbox WHERE delivered = 1',
    )!.n, 1, '合并掉的行可在 PUT 前结算')
    assert.equal(h.db.get<{ n: number }>(
      'SELECT COUNT(*) AS n FROM sync_outbox WHERE delivered = 0',
    )!.n, 1, '真正进入 events 的行必须等待 ACK')
  })

  test('R0：精确匹配的 durable ACK 才能在一个事务中结算并删除 pending', async () => {
    dav.reset()
    const h = makeHarness()
    dav.files.set(path(UPLINK_FILE), fullUplink())
    const id = h.seed()
    h.db.run("INSERT INTO sync_outbox (at_ms, event, item_id, payload) VALUES (1, 'create', ?, '{}')", id)

    const first = await runSync(sync(h))
    const pending = JSON.parse(h.db.get<{ v: string }>(
      "SELECT v FROM meta WHERE k = 'sync_pending_downlink_v1'",
    )!.v) as { deliveryId: string; envelope: { delivery_id: string } }
    assert.equal(pending.deliveryId, pending.envelope.delivery_id)
    assert.equal(first.pendingDeliveryId, pending.deliveryId)

    dav.files.set(path(UPLINK_FILE), fullUplink({ acked_delivery_id: pending.deliveryId }))
    const second = await runSync(sync(h))

    assert.equal(second.acknowledgedDeliveryId, pending.deliveryId)
    assert.equal(h.db.get<{ n: number }>(
      'SELECT COUNT(*) AS n FROM sync_outbox WHERE delivered = 0',
    )!.n, 0)
    assert.equal(h.db.get<{ n: number }>(
      "SELECT COUNT(*) AS n FROM meta WHERE k = 'sync_pending_downlink_v1'",
    )!.n, 0)
    assert.equal(second.pushed, false, 'ACK 后没有新事件时不得 PUT 空信封')
  })

  test('R0：错误 ACK 只记诊断，pending 与精确信封继续保留', async () => {
    dav.reset()
    const h = makeHarness()
    dav.files.set(path(UPLINK_FILE), fullUplink())
    const id = h.seed()
    h.db.run("INSERT INTO sync_outbox (at_ms, event, item_id, payload) VALUES (1, 'create', ?, '{}')", id)

    await runSync(sync(h))
    const firstEnvelope = dav.files.get(path(DOWNLINK_FILE))
    const pendingBefore = JSON.parse(h.db.get<{ v: string }>(
      "SELECT v FROM meta WHERE k = 'sync_pending_downlink_v1'",
    )!.v) as { deliveryId: string; rowIds: number[]; envelope: unknown; successfulPuts: number }
    dav.files.set(path(UPLINK_FILE), fullUplink({ acked_delivery_id: 'pcd-not-current' }))

    const report = await runSync(sync(h))

    assert.equal(report.outcome, 'PARTIAL')
    assert.ok(report.errors.some(message => message.includes('旧或错误')))
    assert.equal(dav.files.get(path(DOWNLINK_FILE)), firstEnvelope)
    const pendingAfter = JSON.parse(h.db.get<{ v: string }>(
      "SELECT v FROM meta WHERE k = 'sync_pending_downlink_v1'",
    )!.v) as typeof pendingBefore
    assert.equal(pendingAfter.deliveryId, pendingBefore.deliveryId)
    assert.deepEqual(pendingAfter.rowIds, pendingBefore.rowIds)
    assert.deepEqual(pendingAfter.envelope, pendingBefore.envelope)
    assert.equal(pendingAfter.successfulPuts, pendingBefore.successfulPuts + 1)
    assert.equal(h.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sync_outbox WHERE delivered = 0')!.n, 1)
  })

  test('R0：ACK 事务发现 pending 行缺失时整体失败且保留 pending', async () => {
    dav.reset()
    const h = makeHarness()
    dav.files.set(path(UPLINK_FILE), fullUplink())
    const id = h.seed()
    h.db.run("INSERT INTO sync_outbox (at_ms, event, item_id, payload) VALUES (1, 'create', ?, '{}')", id)

    await runSync(sync(h))
    const pending = JSON.parse(h.db.get<{ v: string }>(
      "SELECT v FROM meta WHERE k = 'sync_pending_downlink_v1'",
    )!.v) as { deliveryId: string; rowIds: number[] }
    h.db.run('DELETE FROM sync_outbox WHERE id = ?', pending.rowIds[0]!)
    dav.files.set(path(UPLINK_FILE), fullUplink({ acked_delivery_id: pending.deliveryId }))

    const report = await runSync(sync(h))

    assert.equal(report.outcome, 'FAILURE')
    assert.match(report.errors[0] ?? '', /结算手机 ACK 失败/)
    assert.equal(h.db.get<{ n: number }>(
      "SELECT COUNT(*) AS n FROM meta WHERE k = 'sync_pending_downlink_v1'",
    )!.n, 1)
  })

  test('R0：旧手机缺少 ACK 能力时真实模式明确失败且零 PUT', async () => {
    dav.reset()
    const h = makeHarness()
    dav.files.set(path(UPLINK_FILE), JSON.stringify({
      schema_version: '1.0', protocol_version: '1.1', items: [], recent_closed: [],
    }))
    const id = h.seed()
    h.db.run("INSERT INTO sync_outbox (at_ms, event, item_id, payload) VALUES (1, 'create', ?, '{}')", id)

    const report = await runSync(sync(h))

    assert.equal(report.outcome, 'FAILURE')
    assert.equal(report.pushed, false)
    assert.equal(dav.log.filter(entry => entry.method === 'PUT').length, 0)
    assert.equal(h.db.get<{ n: number }>(
      "SELECT COUNT(*) AS n FROM meta WHERE k = 'sync_pending_downlink_v1'",
    )!.n, 0)
  })

  test('R1：带 +08:00 的已到提醒应按 instant 被找出', () => {
    const h = makeHarness()
    const created = h.rpc.dispatch('items.create', { type: 'WORK_TASK', text: 'offset reminder' }) as { item: { id: string } }
    h.db.run(
      'UPDATE items SET remind_at = ?, remind_updated_at_ms = ? WHERE id = ?',
      '2026-08-25T09:00:00+08:00', NOW, created.item.id,
    )

    const due = findDueReminders(h.db, '2026-08-25T01:00:00.000Z', { nowMs: NOW })
    assert.deepEqual(due.map(item => item.itemId), [created.item.id])
  })

  test('R2：RPC 的 null 应显式清除 due/remind/repeat，normal 应落库 NULL', () => {
    const h = makeHarness()
    const created = h.rpc.dispatch('items.create', {
      type: 'WORK_TASK', text: 'clear fields', dueAt: '2026-08-25',
    }) as { item: { id: string } }
    const id = created.item.id
    h.rpc.dispatch('items.patch', {
      id,
      remindAt: '2026-08-25T09:00:00.000Z',
      repeat: { kind: 'daily' },
      priority: 'high',
    })

    assert.doesNotThrow(() => h.rpc.dispatch('items.patch', {
      id, dueAt: null, remindAt: null, repeat: null, priority: 'normal',
    }))
    const row = h.db.get<ItemRow>('SELECT * FROM items WHERE id = ?', id)!
    assert.equal(row.due_at, null)
    assert.equal(row.remind_at, null)
    assert.equal(row.repeat_rule, null)
    assert.equal(row.priority, null)
  })

  test('R5：同值的新状态戳也必须推进，随后旧值不能倒灌', () => {
    const h = makeHarness()
    const id = h.seed({ status: 'OPEN' })
    h.db.run('UPDATE items SET status_updated_at_ms = 100 WHERE id = ?', id)
    const base = {
      schema_version: '1.0', protocol_version: '1.1',
      capabilities: {
        canonical_three_types: true, canonical_three_statuses: true,
        field_presence: true, tombstones: true,
      },
      generated_at: '2026-08-25T09:00:00.000+08:00', recent_closed: [],
    }
    ingestUplink({ db: h.db, nowMs: () => NOW, today: () => '2026-08-25' }, {
      ...base,
      items: [{
        id, canonical_type: 'WORK_TASK', canonical_status: 'OPEN', text: 'same',
        business_date: '2026-08-25', updated_at_ms: 300, status_updated_at_ms: 300,
      }],
    })
    assert.equal(h.db.get<ItemRow>('SELECT * FROM items WHERE id = ?', id)!.status_updated_at_ms, 300)

    ingestUplink({ db: h.db, nowMs: () => NOW, today: () => '2026-08-25' }, {
      ...base,
      items: [{
        id, canonical_type: 'WORK_TASK', canonical_status: 'FOLLOW_UP', text: 'old',
        business_date: '2026-08-25', updated_at_ms: 200, status_updated_at_ms: 200,
      }],
    })
    const row = h.db.get<ItemRow>('SELECT * FROM items WHERE id = ?', id)!
    assert.equal(row.canonical_status, 'OPEN')
    assert.equal(row.status_updated_at_ms, 300)
  })

  test('R5：事项进入非终态时必须清掉完整闭环元数据', () => {
    const h = makeHarness()
    const id = h.seed({ status: 'DONE' })
    h.db.run(
      "UPDATE items SET result = '旧结果', closed_at_ms = 100, closed_by = 'pc' WHERE id = ?",
      id,
    )
    h.rpc.dispatch('items.setStatus', { id, status: 'OPEN' })
    const row = h.db.get<ItemRow>('SELECT * FROM items WHERE id = ?', id)!
    assert.equal(row.result, null)
    assert.equal(row.closed_at_ms, null)
    assert.equal(row.closed_by, null)
  })

  test('R5：due/remind 同值的新版本推进 register，旧值不能倒灌', () => {
    const h = makeHarness()
    const id = h.seed({ dueAt: '2026-08-25' })
    h.db.run(
      "UPDATE items SET due_updated_at_ms = 100, remind_at = '2026-08-25T01:00:00.000Z', remind_updated_at_ms = 100 WHERE id = ?",
      id,
    )
    const base = {
      schema_version: '1.0', protocol_version: '1.1',
      capabilities: { canonical_three_types: true, canonical_three_statuses: true, field_presence: true, tombstones: true },
      generated_at: '2026-08-25T09:00:00.000+08:00', recent_closed: [],
    }
    ingestUplink({ db: h.db, nowMs: () => NOW, today: () => '2026-08-25' }, {
      ...base,
      items: [{
        id, canonical_type: 'WORK_TASK', canonical_status: 'OPEN', text: 'same',
        business_date: '2026-08-25', updated_at_ms: 300, status_updated_at_ms: 300,
        due_at: '2026-08-25', due_updated_at_ms: 300,
        remind_at: '2025-01-01T00:00:00.000Z', remind_updated_at_ms: 300,
      }],
    })
    const row = h.db.get<ItemRow>('SELECT * FROM items WHERE id = ?', id)!
    assert.equal(row.due_at, '2026-08-25')
    assert.equal(row.due_updated_at_ms, 300)
    assert.equal(row.remind_at, '2025-01-01T00:00:00.000Z')
    assert.equal(row.remind_updated_at_ms, 300)
    ingestUplink({ db: h.db, nowMs: () => NOW, today: () => '2026-08-25' }, {
      ...base,
      items: [{
        id, canonical_type: 'WORK_TASK', canonical_status: 'FOLLOW_UP', text: 'old',
        business_date: '2026-08-25', updated_at_ms: 200, status_updated_at_ms: 200,
        due_at: '2026-09-01', due_updated_at_ms: 200,
        remind_at: '2025-02-01T00:00:00.000Z', remind_updated_at_ms: 200,
      }],
    })
    const after = h.db.get<ItemRow>('SELECT * FROM items WHERE id = ?', id)!
    assert.equal(after.due_at, '2026-08-25')
    assert.equal(after.remind_at, '2025-01-01T00:00:00.000Z')
    assert.equal(after.due_updated_at_ms, 300)
    assert.equal(after.remind_updated_at_ms, 300)
  })
})

describe('任务 A · 原缺陷复现（主进程源码契约）', () => {
  test('R4：数据库失败不能继续使用 Boot | null 进入普通业务树', () => {
    const main = readFileSync(fileURLToPath(new URL('../../main/src/main.ts', import.meta.url)), 'utf8')
    assert.doesNotMatch(main, /function openDatabase\(\): Boot \| null/)
  })

  test('R4：失败树与最小壳 IPC 不挂载业务 RPC，正常关闭才进托盘隐藏', () => {
    const main = readFileSync(fileURLToPath(new URL('../../main/src/main.ts', import.meta.url)), 'utf8')
    const ipc = readFileSync(fileURLToPath(new URL('../../main/src/ipc.ts', import.meta.url)), 'utf8')
    assert.match(main, /openDatabase\(\).*BootResult/s)
    assert.match(main, /startupFailure|startupFailure:/)
    assert.match(main, /canHideToTray: Boolean\(tray && boot\)/)
    const close = readFileSync(fileURLToPath(new URL('../../main/src/main-close.ts', import.meta.url)), 'utf8')
    assert.match(close, /if \(!deps\.canHideToTray\) return/)
    assert.match(main, /app\.on\('second-instance',[\s\S]*showMainWindow\(\)/)
    for (const method of ['app.startupStatus', 'app.openDataDirectory', 'app.openStartupReport', 'app.quit']) {
      assert.match(ipc, new RegExp(method.replace('.', '\\.'), 'g'))
    }
    assert.match(ipc, /rpc: Rpc \| null/)
  })
})
