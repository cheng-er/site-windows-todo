/* N2 · dry-run 持续漂移：`record-4f50b65c-…|status`
 *
 * 浸泡存档 2026-08-23 23:22:54 首次出现「只有新版要发」这条 status，
 * 之后 114/118 轮都在。本文件是可重跑的因果链，不是对那份生产库的写入。
 *
 * 结论钉在断言里：
 *   1. 摄取手机快照**不会**把 status 写入 outbox（不是回声）。
 *   2. 桌面端改生命周期才会写 status；组装出的 payload 时间戳是桌面铸造的。
 *   3. dry-run 不标 delivered，所以同一条会每轮都出现在拟发信封里。
 */

import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { makeHarness, seqDeliveryId } from './helpers.ts'
import { startFakeDav, type FakeDav } from './fake-webdav.ts'
import { createWebdavClient, readOnlyClient } from '../src/sync/webdav.ts'
import { ingestUplink } from '../src/sync/ingest.ts'
import { buildDownlink } from '../src/sync/export.ts'
import { runSync, DOWNLINK_FILE, UPLINK_FILE } from '../src/sync/engine.ts'
import type { ItemRow } from '../src/service/mapper.ts'
import type { PeerCapabilities } from '../src/sync/protocol.ts'

const ID = 'record-4f50b65c-e79b-4658-8eca-d831bcb8a3be'
/** 手机创建这条问题的原始戳；与现库只读查询一致。 */
const PHONE_STAMP = 1_787_104_514_178
/** 存档里那条拟发 status 的 `status_updated_at_ms`——桌面 `stamp()` 的墙钟。 */
const DESKTOP_STAMP = 1_787_552_569_366

const CAPS: PeerCapabilities = {
  canonicalThreeTypes: true,
  canonicalThreeStatuses: true,
  fieldPresence: true,
  tombstones: true,
  downlinkAckV1: true,
  legacy: false,
}

const phoneItem = (status: 'OPEN' | 'FOLLOW_UP' | 'DONE', stamp = PHONE_STAMP) => ({
  id: ID,
  canonical_type: 'SITE_ISSUE',
  canonical_status: status,
  category: '质量',
  text: '2号机蜗壳底部环向锚固长度不够。',
  business_date: '2026-08-19',
  created_by: 'sj',
  created_at_ms: PHONE_STAMP,
  updated_at_ms: stamp,
  status_updated_at_ms: stamp,
})

const uplink = (items: unknown[], extra: Record<string, unknown> = {}) => ({
  schema_version: '1.0',
  protocol_version: '1.1',
  capabilities: {
    canonical_three_types: true,
    canonical_three_statuses: true,
    field_presence: true,
    tombstones: true,
    downlink_ack_v1: true,
  },
  generated_at: '2026-08-23T12:00:00+08:00',
  items,
  recent_closed: [],
  tombstones: [],
  ...extra,
})

const ingestDeps = (h: ReturnType<typeof makeHarness>, nowMs: number) => ({
  db: h.db,
  nowMs: () => nowMs,
  today: () => '2026-08-23',
})

const outboxOf = (h: ReturnType<typeof makeHarness>) =>
  h.db.all<{ event: string; payload: string; delivered: number }>(
    'SELECT event, payload, delivered FROM sync_outbox WHERE item_id = ? ORDER BY id', ID)

const keysOf = (r: { downlink?: { envelope: { events: { item_id: string; event: string }[] } } | null }) =>
  (r.downlink?.envelope.events ?? []).map(e => `${e.item_id}|${e.event}`)

let dav: FakeDav
before(async () => { dav = await startFakeDav() })
after(async () => { await dav.close() })

const DIR = 'n2-status'
// 非超时用例沿用产品默认时限，避免并行启动争用把 HTTP 提前取消。
const client = () => createWebdavClient({
  baseUrl: dav.baseUrl, user: 'u', password: 'p', dir: DIR, retries: 0,
})
const davPath = (name: string) => `/${DIR}/${name}`

describe('N2 · 手机来源 SITE_ISSUE 的 status 不是摄取回声', () => {
  test('摄取 OPEN 快照：items 落地，outbox 一条 status 都没有', () => {
    const h = makeHarness()
    const s = ingestUplink(ingestDeps(h, PHONE_STAMP + 1), uplink([phoneItem('OPEN')]))
    assert.equal(s.malformed.length, 0)
    assert.equal(s.inserted, 1)
    const row = h.db.get<ItemRow>('SELECT * FROM items WHERE id = ?', ID)!
    assert.equal(row.canonical_status, 'OPEN')
    assert.equal(row.status_updated_at_ms, PHONE_STAMP)
    assert.deepEqual(outboxOf(h).map(e => e.event), [],
      '快照应用不得回写 status——否则就是把手机的状态再发给手机')
  })

  test('摄取把状态改成 FOLLOW_UP：只改行，仍不进 outbox', () => {
    const h = makeHarness()
    ingestUplink(ingestDeps(h, PHONE_STAMP + 1), uplink([phoneItem('OPEN')]))
    const s = ingestUplink(
      ingestDeps(h, PHONE_STAMP + 5_000),
      uplink([phoneItem('FOLLOW_UP', PHONE_STAMP + 4_000)]),
    )
    assert.equal(s.updated, 1)
    assert.equal(h.db.get<ItemRow>('SELECT * FROM items WHERE id = ?', ID)!.canonical_status, 'FOLLOW_UP')
    assert.deepEqual(outboxOf(h).map(e => e.event), [],
      'LWW 赢了也只写 items。回声的定义就是这一步误写了 outbox')
  })

  test('桌面撤销闭环：outbox 出现 status，戳是桌面铸造的，组装结果与存档同构', () => {
    const h = makeHarness()
    ingestUplink(ingestDeps(h, PHONE_STAMP + 1), uplink([phoneItem('OPEN')]))
    h.clock.tick(DESKTOP_STAMP - h.clock.nowMs())

    h.rpc.dispatch('items.toggleDone', { id: ID })
    h.clock.tick(1)
    h.rpc.dispatch('items.toggleDone', { id: ID })

    const events = outboxOf(h)
    assert.ok(events.some(e => e.event === 'close'), '先闭环会排 close')
    const status = events.filter(e => e.event === 'status')
    assert.equal(status.length, 1, '撤销排一条 status')
    const payload = JSON.parse(status[0]!.payload) as { canonical_status: string; status_updated_at_ms: number }
    assert.equal(payload.canonical_status, 'OPEN')
    assert.equal(payload.status_updated_at_ms, h.clock.nowMs(),
      '这个戳必须是桌面 stamp()，不能是手机那份 1787104514178')
    assert.ok(payload.status_updated_at_ms > PHONE_STAMP)

    const built = buildDownlink({ db: h.db, nowMs: () => h.clock.nowMs(), caps: CAPS })
    const keys = built.envelope.events.map(e => `${e.item_id}|${e.event}`)
    assert.ok(keys.includes(`${ID}|status`), 'close/status 互斥，合并后留下最后的 status')
    assert.equal(keys.includes(`${ID}|close`), false)
    const sent = built.envelope.events.find(e => e.event === 'status' && e.item_id === ID)!
    assert.equal(sent.payload['canonical_status'], 'OPEN')
    assert.equal(sent.payload['status'], '未处理')
    assert.equal(sent.payload['status_updated_at_ms'], h.clock.nowMs())
  })

  test('再摄取手机仍是旧戳 OPEN：LWW 不让改，也不追加第二条 status', () => {
    const h = makeHarness()
    ingestUplink(ingestDeps(h, PHONE_STAMP + 1), uplink([phoneItem('OPEN')]))
    h.clock.tick(DESKTOP_STAMP - h.clock.nowMs())
    h.rpc.dispatch('items.toggleDone', { id: ID })
    h.clock.tick(1)
    h.rpc.dispatch('items.toggleDone', { id: ID })
    const beforeCount = outboxOf(h).length

    const s = ingestUplink(ingestDeps(h, h.clock.nowMs()), uplink([phoneItem('OPEN')]))
    assert.equal(s.updated, 0)
    assert.ok((s.skipReasons['本地更新：LWW 不让改'] ?? 0) >= 1)
    assert.equal(outboxOf(h).length, beforeCount, '二次摄取不得再写 outbox')
  })

  test('dry-run 两轮都还拟发同一条，且云盘上没有 PUT', async () => {
    dav.reset()
    const h = makeHarness()
    ingestUplink(ingestDeps(h, PHONE_STAMP + 1), uplink([phoneItem('OPEN')]))
    h.clock.tick(DESKTOP_STAMP - h.clock.nowMs())
    h.rpc.dispatch('items.toggleDone', { id: ID })
    h.clock.tick(1)
    h.rpc.dispatch('items.toggleDone', { id: ID })

    dav.files.set(davPath(UPLINK_FILE), JSON.stringify(uplink([phoneItem('OPEN')])))
    const deps = {
      db: h.db,
      dav: readOnlyClient(client()),
      nowMs: () => h.clock.nowMs(),
      today: () => '2026-08-23',
      makeDeliveryId: seqDeliveryId(),
    }

    const first = await runSync(deps)
    const second = await runSync(deps)
    const key = `${ID}|status`

    assert.equal(first.outcome, 'SUCCESS', JSON.stringify(first.errors))
    assert.equal(second.outcome, 'SUCCESS', JSON.stringify(second.errors))
    assert.ok(keysOf(first).includes(key))
    assert.ok(keysOf(second).includes(key), 'dry-run 不标 delivered，所以下一轮还在')
    assert.equal(first.pushed, false)
    assert.equal(second.pushed, false)
    assert.equal(dav.log.filter(l => l.method === 'PUT').length, 0)
    assert.ok(!dav.files.has(davPath(DOWNLINK_FILE)))
    assert.ok(outboxOf(h).some(e => e.event === 'status' && e.delivered === 0))
  })
})
