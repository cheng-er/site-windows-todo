/* domain 是电脑本地字段，不进同步（P1 批次 2，验收标准第 5 条）
 *
 * 同步的导出和写入逻辑**没有改**：两边都用明确的字段清单。这里只证明两件事：
 *   1. 发给手机的任何负载都不带 domain —— 新建类（create / promote）和更新类
 *      （due / remind / status / close / delete）逐个查，外加走真实服务层的一圈；
 *   2. 手机传来的新条目 domain 取默认值 'work'，就算对端塞了 domain 也不认；
 *      已有条目被手机更新时，本地的 domain 不被碰。
 *
 * `sync-export.test.ts` 里「键集合与金标一致」那组是另一道守卫（期望未改）。
 */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { makeHarness } from './helpers.ts'
import { buildDownlink } from '../src/sync/export.ts'
import { ingestUplink } from '../src/sync/ingest.ts'
import { parseCapabilities } from '../src/sync/protocol.ts'

const NOW = 1_800_000_000_000
const FULL = parseCapabilities({
  canonical_three_types: true, canonical_three_statuses: true,
  field_presence: true, tombstones: true, downlink_ack_v1: true,
})

type H = ReturnType<typeof makeHarness>

const domainOf = (h: H, id: string): string | undefined =>
  h.db.get<{ d: string }>('SELECT domain AS d FROM items WHERE id = ?', id)?.d

/** 负载里任何一层都不许出现 domain 键，也不许出现 'daily' 这个值。 */
function assertNoDomain(payload: unknown, where: string): void {
  const json = JSON.stringify(payload)
  assert.equal(json.includes('"domain"'), false, `${where} 带了 domain：${json}`)
  assert.equal(json.includes('daily'), false, `${where} 带了 daily：${json}`)
}

describe('导出：负载不带 domain', () => {
  for (const ev of ['create', 'promote', 'due', 'remind', 'status', 'close', 'delete'] as const) {
    test(`日常待办的 ${ev} 事件负载没有 domain`, () => {
      const h = makeHarness()
      const id = h.seed({ type: 'WORK_TASK', text: '买菜', dueAt: '2026-09-30' })
      h.db.run(
        `UPDATE items SET domain = 'daily', due_updated_at_ms = 1, remind_at = ?, remind_updated_at_ms = 1,
           closed_at_ms = 1, result = ? WHERE id = ?`,
        '2026-09-30T08:00:00+08:00', '买好了', id,
      )
      assert.equal(domainOf(h, id), 'daily', '前提：这条确实是日常')
      const stored = ev === 'delete'
        ? JSON.stringify({ deleted_at_ms: 123, origin: 'pc', last_known_type: 'WORK_TASK' })
        : '{}'
      h.db.run('INSERT INTO sync_outbox (at_ms, event, item_id, payload) VALUES (1, ?, ?, ?)', ev, id, stored)

      const { envelope } = buildDownlink({ db: h.db, nowMs: () => NOW, caps: FULL })
      assert.equal(envelope.events.length, 1)
      assert.equal(envelope.events[0]!.event, ev)
      assert.equal(Object.hasOwn(envelope.events[0]!.payload, 'domain'), false)
      assertNoDomain(envelope, `${ev} 信封`)
    })
  }

  test('走真实服务层：新建、改正文、改截止、改提醒、改状态、闭环排出的事件都不带 domain', () => {
    const h = makeHarness()
    const { item } = h.svc.create({ type: 'WORK_TASK', text: '接孩子' })
    h.db.run("UPDATE items SET domain = 'daily' WHERE id = ?", item.id)   // 本批没有入口，直接改库模拟
    h.clock.tick(); h.svc.patch(item.id, { text: '接孩子放学' })
    h.clock.tick(); h.svc.patch(item.id, { dueAt: '2026-10-01' })
    h.clock.tick(); h.svc.patch(item.id, { remindAt: '2026-10-01T16:00:00+08:00' })
    h.clock.tick(); h.svc.setStatus(item.id, 'FOLLOW_UP')
    h.clock.tick(); h.svc.setStatus(item.id, 'DONE')
    assert.equal(domainOf(h, item.id), 'daily', '普通编辑不碰 domain')

    const { envelope } = buildDownlink({ db: h.db, nowMs: () => NOW, caps: FULL })
    const events = envelope.events.map(e => e.event).toSorted()
    assert.deepEqual(events, ['close', 'create', 'due', 'remind'], '合并后：create / due / remind / close 各一条')
    for (const e of envelope.events) assertNoDomain(e.payload, `${e.event} 负载`)
    assertNoDomain(envelope, '整个信封')
  })
})

/** 造一份最小上行信封（形态同 sync-ingest.test.ts） */
const uplink = (items: unknown[]) => ({
  schema_version: '1.0',
  protocol_version: '1.1',
  capabilities: {
    canonical_three_types: true, canonical_three_statuses: true,
    field_presence: true, tombstones: true,
  },
  generated_at: '2026-09-28T12:00:00+08:00',
  items, recent_closed: [],
})

const mkItem = (o: Record<string, unknown>) => ({
  canonical_type: 'WORK_TASK', canonical_status: 'OPEN',
  text: '手机来的', business_date: '2026-09-28',
  created_at_ms: 1_790_000_000_000, updated_at_ms: 1_790_000_000_000,
  status_updated_at_ms: 1_790_000_000_000, created_by: 'sj', ...o,
})

describe('写入：手机来的条目', () => {
  const deps = (h: H) => ({ db: h.db, nowMs: () => NOW, today: () => '2026-09-28' })

  test('新条目 domain 取默认值 work；对端塞了 domain: daily 也不认', () => {
    const h = makeHarness()
    const s = ingestUplink(deps(h), uplink([
      mkItem({ id: 'sj-task' }),
      mkItem({ id: 'sj-note', canonical_type: 'WORK_NOTE', domain: 'daily' }),
      mkItem({ id: 'sj-issue', canonical_type: 'SITE_ISSUE', category: '安全', domain: 'daily' }),
    ]))
    assert.equal(s.malformed.length, 0, JSON.stringify(s.malformed))
    assert.equal(s.inserted, 3)
    for (const id of ['sj-task', 'sj-note', 'sj-issue']) assert.equal(domainOf(h, id), 'work', id)
    assert.equal(h.svc.get('sj-note').domain, 'work')
  })

  test('已有条目被手机更新（正文 LWW 赢了）时，本地的 domain 不被碰', () => {
    const h = makeHarness()
    const id = h.seed({ type: 'WORK_TASK', text: '旧正文' })
    h.db.run("UPDATE items SET domain = 'daily' WHERE id = ?", id)
    const s = ingestUplink(deps(h), uplink([
      mkItem({ id, text: '手机改的正文', updated_at_ms: 1_790_000_000_000, domain: 'work' }),
    ]))
    assert.equal(s.updated, 1, JSON.stringify(s))
    assert.equal(h.svc.get(id).text, '手机改的正文')
    assert.equal(domainOf(h, id), 'daily')
  })
})
