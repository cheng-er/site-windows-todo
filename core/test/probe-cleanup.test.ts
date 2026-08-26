import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { makeHarness } from './helpers.ts'
import { cleanProbeTraces } from '../src/sync/probe-cleanup.ts'
import { writePendingDownlink } from '../src/sync/pending.ts'

function countOutbox(h: ReturnType<typeof makeHarness>, itemId: string): number {
  return h.db.get<{ n: number }>(
    'SELECT COUNT(*) AS n FROM sync_outbox WHERE item_id = ?', itemId,
  )!.n
}

describe('F6 · 探针清理不许碰待确认批次', () => {
  test('有 pending 时一行不删且出声', () => {
    const h = makeHarness()
    const itemId = h.seed()
    h.db.run(
      "INSERT INTO sync_outbox (at_ms, event, item_id, payload) VALUES (1, 'create', ?, '{}')",
      itemId,
    )
    const rowId = h.db.get<{ id: number }>(
      'SELECT id FROM sync_outbox WHERE item_id = ?', itemId,
    )!.id
    writePendingDownlink(h.db, {
      version: 1,
      deliveryId: 'd-1',
      rowIds: [rowId],
      envelope: {
        schema_version: '1.0',
        protocol_version: '1.1',
        capabilities: {},
        delivery_id: 'd-1',
        generated_at: '2026-08-25T00:00:00.000+08:00',
        events: [{ event: 'create', item_id: itemId, payload: {} }],
      },
      createdAtMs: 1,
      successfulPuts: 1,
      lastPutAtMs: 1,
    })
    const mark = { outbox: 0, timeline: 0, edit: 0 }
    const warnings: string[] = []
    const orig = console.warn
    console.warn = (...args: unknown[]) => { warnings.push(args.map(String).join(' ')) }
    try {
      const r = cleanProbeTraces(h.db, itemId, mark)
      assert.equal(r.skippedPending, true)
      assert.equal(r.cleaned, false)
      assert.equal(countOutbox(h, itemId), 1, '有 pending 时一行都不许删')
      assert.ok(warnings.some(w => w.includes('待确认批次')), warnings.join('｜'))
    } finally {
      console.warn = orig
    }
  })

  test('无 pending 时按原范围删', () => {
    const h = makeHarness()
    const probe = h.seed()
    const other = h.seed()
    h.db.run(
      "INSERT INTO sync_outbox (at_ms, event, item_id, payload) VALUES (1, 'create', ?, '{}')",
      probe,
    )
    const below = h.db.get<{ id: number }>(
      'SELECT id FROM sync_outbox WHERE item_id = ?', probe,
    )!.id
    h.db.run(
      "INSERT INTO sync_outbox (at_ms, event, item_id, payload) VALUES (2, 'status', ?, '{}')",
      probe,
    )
    h.db.run(
      "INSERT INTO sync_outbox (at_ms, event, item_id, payload) VALUES (3, 'status', ?, '{}')",
      other,
    )
    h.db.run(
      "INSERT INTO timeline (item_id, at_ms, action, content) VALUES (?, 1, 'status', '')",
      probe,
    )
    h.db.run(
      "INSERT INTO edit_log (at_ms, source, item_id, field, op) VALUES (1, 'ui', ?, 'status', 'set')",
      probe,
    )
    const r = cleanProbeTraces(h.db, probe, { outbox: below, timeline: 0, edit: 0 })
    assert.equal(r.cleaned, true)
    assert.equal(r.skippedPending, false)
    assert.equal(
      h.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sync_outbox WHERE item_id = ?', probe)!.n,
      1,
      '水位之上、属于探针 item 的 outbox 行才删',
    )
    assert.equal(
      h.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sync_outbox WHERE item_id = ?', other)!.n,
      1,
      '别的 item 一行都不许动',
    )
    assert.equal(
      h.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM timeline WHERE item_id = ?', probe)!.n,
      0,
    )
    assert.equal(
      h.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM edit_log WHERE item_id = ?', probe)!.n,
      0,
    )
  })

  test('没有水位标记时不删', () => {
    const h = makeHarness()
    const itemId = h.seed()
    h.db.run(
      "INSERT INTO sync_outbox (at_ms, event, item_id, payload) VALUES (1, 'create', ?, '{}')",
      itemId,
    )
    const r = cleanProbeTraces(h.db, itemId, null)
    assert.equal(r.cleaned, false)
    assert.equal(r.skippedPending, false)
    assert.equal(countOutbox(h, itemId), 1)
  })
})
