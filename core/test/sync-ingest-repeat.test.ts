/* repeat B ── 手机端不知道重复规则；发过来的 close 事件由电脑端重解释为
 * 「完成一次」→ 推进 due ＋ 回 OPEN ＋ 抬两个版本戳 ＋ 下发 status/due
 * 两条事件让手机翻回来（`00-总体规划` §四「手机看得到结果、看不到规则」，
 * `01-架构` §3.4 复核批注定案）。 */

import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { makeHarness } from './helpers.ts'
import { ingestUplink } from '../src/sync/ingest.ts'
import type { ItemRow } from '../src/service/mapper.ts'

const NOW = 2_000_000_000_000
const TODAY = '2026-08-23'
const deps = (h: ReturnType<typeof makeHarness>) => ({
  db: h.db, nowMs: () => NOW, today: () => TODAY,
})

const uplink = (recentClosed: Record<string, unknown>[], items: Record<string, unknown>[] = []) => ({
  schema_version: '1.0', protocol_version: '1.1',
  capabilities: { canonical_three_types: true, canonical_three_statuses: true,
    field_presence: true, tombstones: true },
  generated_at: '2026-08-23T12:00:00+08:00',
  items, recent_closed: recentClosed, tombstones: [],
})

const close = (id: string, statusMs: number, extra: Record<string, unknown> = {}) => ({
  id, canonical_status: 'DONE', result: '',
  closed_at: '2026-08-23T10:00:00+08:00', closed_at_ms: statusMs,
  status_updated_at_ms: statusMs, ...extra,
})

const row = (h: ReturnType<typeof makeHarness>, id: string) =>
  h.db.get<ItemRow>('SELECT * FROM items WHERE id = ?', id)!

const outbox = (h: ReturnType<typeof makeHarness>, id: string) =>
  h.db.all<{ event: string; payload: string; at_ms: number }>(
    'SELECT event, payload, at_ms FROM sync_outbox WHERE item_id = ? ORDER BY id', id)

describe('repeat B：手机 close 一个带 repeat_rule 的待办', () => {
  test('WORK_TASK + weekly：推进 due、回 OPEN、发 status+due 两条', () => {
    const h = makeHarness()
    h.seed({ id: 'pc-w', type: 'WORK_TASK', status: 'OPEN',
      dueAt: '2026-08-20', repeat: JSON.stringify({ kind: 'weekly' }) })
    // 手机端戳大于本地 1000
    const s = ingestUplink(deps(h), uplink([close('pc-w', 1_800_000_000_000)]))
    assert.equal(s.malformed.length, 0)
    assert.equal(s.updated, 1)

    const r = row(h, 'pc-w')
    assert.equal(r.canonical_status, 'OPEN', '带 repeat 的 WORK_TASK 不应落 DONE')
    // 基准是「已到期的那一天和今天里较晚的一个」：2026-08-20 已过，今天赢
    assert.equal(r.due_at, '2026-08-30', '应从今天 2026-08-23 推进一周')
    assert.equal(r.result, null)
    assert.equal(r.closed_at_ms, null)

    // 版本戳：都要严格大于对端戳 + 严格大于本地旧戳
    assert.ok(r.status_updated_at_ms > 1_800_000_000_000, 'status 戳要抬到对端之上')
    assert.ok(r.due_updated_at_ms! >= r.status_updated_at_ms,
      'due 戳不小于 status 戳（下行两条到手机时任一 LWW 都能赢）')

    // 两条 outbox
    const evs = outbox(h, 'pc-w')
    assert.deepEqual(evs.map(e => e.event).sort(), ['due', 'status'])
    const statusEv = JSON.parse(evs.find(e => e.event === 'status')!.payload)
    const dueEv = JSON.parse(evs.find(e => e.event === 'due')!.payload)
    assert.equal(statusEv.canonical_status, 'OPEN')
    assert.equal(statusEv.status_updated_at_ms, r.status_updated_at_ms)
    assert.equal(dueEv.due_at, '2026-08-30')
    assert.equal(dueEv.due_updated_at_ms, r.due_updated_at_ms)
  })

  test('due 在未来：基准是 due，不是今天', () => {
    const h = makeHarness()
    h.seed({ id: 'pc-w2', type: 'WORK_TASK', status: 'OPEN',
      dueAt: '2026-09-01', repeat: JSON.stringify({ kind: 'daily' }) })
    ingestUplink(deps(h), uplink([close('pc-w2', 1_800_000_000_000)]))
    assert.equal(row(h, 'pc-w2').due_at, '2026-09-02', '未来 due 加一天')
  })

  test('custom everyDays', () => {
    const h = makeHarness()
    h.seed({ id: 'pc-c', type: 'WORK_TASK', status: 'OPEN',
      repeat: JSON.stringify({ kind: 'custom', everyDays: 3 }) })
    ingestUplink(deps(h), uplink([close('pc-c', 1_800_000_000_000)]))
    assert.equal(row(h, 'pc-c').due_at, '2026-08-26', '从今天 +3 天')
  })

  test('LWW：对端戳更旧则整条 skip，不推进也不发事件', () => {
    const h = makeHarness()
    h.seed({ id: 'pc-lww', type: 'WORK_TASK', status: 'OPEN',
      dueAt: '2026-08-20', repeat: JSON.stringify({ kind: 'weekly' }) })
    // 本地 status_updated_at_ms 是 1000（helpers.ts seed）；用 500 让对端更旧
    const s = ingestUplink(deps(h), uplink([close('pc-lww', 500)]))
    assert.equal(s.updated, 0)
    assert.equal(s.skipped, 1)
    assert.equal(row(h, 'pc-lww').due_at, '2026-08-20', 'due 不该动')
    assert.equal(outbox(h, 'pc-lww').length, 0, '被 skip 的不该发事件')
  })
})

describe('repeat B：不该生效的路径仍走普通闭环', () => {
  test('SITE_ISSUE 带 repeat_rule（非法数据）→ 落 DONE', () => {
    const h = makeHarness()
    h.seed({ id: 'pc-i', type: 'SITE_ISSUE', status: 'OPEN', category: '安全',
      repeat: JSON.stringify({ kind: 'weekly' }) })
    ingestUplink(deps(h), uplink([close('pc-i', 1_800_000_000_000)]))
    assert.equal(row(h, 'pc-i').canonical_status, 'DONE')
    assert.equal(outbox(h, 'pc-i').length, 0, '普通闭环不发翻转事件')
  })

  test('WORK_TASK 无 repeat_rule → 落 DONE', () => {
    const h = makeHarness()
    h.seed({ id: 'pc-p', type: 'WORK_TASK', status: 'OPEN' })
    ingestUplink(deps(h), uplink([close('pc-p', 1_800_000_000_000)]))
    assert.equal(row(h, 'pc-p').canonical_status, 'DONE')
  })

  test('repeat_rule JSON 坏了 → 降级为普通闭环，不 malformed', () => {
    const h = makeHarness()
    h.seed({ id: 'pc-bad', type: 'WORK_TASK', status: 'OPEN',
      repeat: '{"kind":"nonsense"}' })
    const s = ingestUplink(deps(h), uplink([close('pc-bad', 1_800_000_000_000)]))
    assert.equal(s.malformed.length, 0,
      '单条坏数据不该把整轮判 PARTIAL——那是信封级判据')
    assert.equal(row(h, 'pc-bad').canonical_status, 'DONE')
  })
})
