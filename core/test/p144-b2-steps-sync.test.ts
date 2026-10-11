import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeHarness, countRows } from './helpers.ts'
import { newItem } from '../src/domain/item.ts'
import { ingestUplink } from '../src/sync/ingest.ts'
import { buildDownlink } from '../src/sync/export.ts'
import { parseCapabilities } from '../src/sync/protocol.ts'

const localSteps = [{ id: 's1', text: '本地质量复核', done: true }, { id: 's2', text: '通知整改', done: false }]
const NOW = 1_800_000_000_000
const uplink = (id: string, extra: Record<string, unknown> = {}) => ({
  schema_version: '1.0', protocol_version: '1.1',
  capabilities: { canonical_three_types: true, canonical_three_statuses: true, field_presence: true, tombstones: true },
  generated_at: '2026-10-10T12:00:00+08:00', recent_closed: [],
  items: [{ id, canonical_type: 'SITE_ISSUE', canonical_status: 'FOLLOW_UP', text: '手机新标题',
    business_date: '2026-10-10', category: '质量', created_by: 'sj', created_at_ms: 1000,
    updated_at_ms: NOW, status_updated_at_ms: NOW, ...extra }],
})

test('新建：工程待办和问题初始化步骤，记录无步骤', () => {
  for (const type of ['WORK_TASK', 'SITE_ISSUE', 'WORK_NOTE'] as const) {
    const { item } = newItem({ id: type, type, text: '新建' }, { nowMs: NOW, today: '2026-10-10' })
    assert.deepEqual(item.steps, type === 'WORK_NOTE' ? undefined : [])
  }
})

test('带本地步骤的问题收到更晚手机快照，步骤原样保留', () => {
  const h = makeHarness()
  try {
    const id = h.seed({ type: 'SITE_ISSUE', category: '安全' })
    h.svc.patch(id, { steps: localSteps })
    const result = ingestUplink({ db: h.db, nowMs: () => NOW }, uplink(id))
    assert.equal(result.malformed.length, 0)
    assert.equal(h.svc.get(id).text, '手机新标题')
    assert.equal(h.svc.get(id).status, 'FOLLOW_UP')
    assert.deepEqual(h.svc.get(id).steps, localSteps)
  } finally { h.db.close() }
})

test('快照夹带 next_steps 被忽略：已有问题和新问题均不读取', () => {
  const h = makeHarness()
  try {
    const id = h.seed({ type: 'SITE_ISSUE', category: '安全' })
    h.svc.patch(id, { steps: localSteps })
    const injected = JSON.stringify([{ id: 'injected', text: '手机夹带', done: false }])
    for (const itemId of [id, 'mobile-new']) {
      const result = ingestUplink({ db: h.db, nowMs: () => NOW }, uplink(itemId, { next_steps: injected }))
      assert.equal(result.malformed.length, 0)
      assert.equal(h.svc.get(itemId).text, '手机新标题')
      assert.deepEqual(h.svc.get(itemId).steps, itemId === id ? localSteps : [])
    }
  } finally { h.db.close() }
})

test('问题 patch 步骤不产生 outbox；一次排序只新增一条改步骤时间线', () => {
  const h = makeHarness()
  try {
    const id = h.seed({ type: 'SITE_ISSUE', category: '安全' })
    const before = countRows(h.db, 'sync_outbox')
    h.rpc.dispatch('items.patch', { id, steps: localSteps })
    assert.deepEqual(h.svc.get(id).steps, localSteps)
    assert.equal(countRows(h.db, 'sync_outbox'), before)
    const timelineBefore = h.svc.get(id).timeline.length
    h.clock.tick()
    h.rpc.dispatch('items.patch', { id, steps: localSteps.toReversed() })
    const item = h.svc.get(id)
    assert.deepEqual(item.steps, localSteps.toReversed())
    assert.equal(item.timeline.length, timelineBefore + 1)
    assert.equal(item.timeline.at(-1)!.content, '改步骤')
    assert.equal(countRows(h.db, 'sync_outbox'), before)
  } finally { h.db.close() }
})

test('下发手机的各类 payload 都没有步骤键', () => {
  const h = makeHarness()
  try {
    const id = h.seed({ type: 'SITE_ISSUE', category: '安全' })
    h.svc.patch(id, { steps: localSteps })
    h.db.run('UPDATE items SET closed_at_ms=1, result=? WHERE id=?', '整改完成', id)
    for (const event of ['create', 'promote', 'due', 'remind', 'status', 'close', 'delete']) {
      h.db.run('DELETE FROM sync_outbox')
      const payload = event === 'delete' ? JSON.stringify({ deleted_at_ms: NOW, origin: 'pc', last_known_type: 'SITE_ISSUE' }) : '{}'
      h.db.run('INSERT INTO sync_outbox (at_ms, event, item_id, payload) VALUES (1,?,?,?)', event, id, payload)
      const { envelope } = buildDownlink({ db: h.db, nowMs: () => NOW, caps: parseCapabilities({
        canonical_three_types: true, canonical_three_statuses: true, field_presence: true, tombstones: true, downlink_ack_v1: true,
      }) })
      assert.equal(envelope.events.length, 1, event)
      assert.equal(envelope.events[0]!.event, event)
      const json = JSON.stringify(envelope)
      assert.ok(!json.includes('"steps"') && !json.includes('"next_steps"'), event)
      assert.ok(!json.includes('本地质量复核'), event)
    }
  } finally { h.db.close() }
})
