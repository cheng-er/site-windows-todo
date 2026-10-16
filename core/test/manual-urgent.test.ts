/* 四象限 v4 · 手动「紧急」标记（items.manual_urgent）
 *
 * 钉住的行为：
 *   1. 电脑本地字段：patch 不抬任何同步戳、不进发件箱，只记时间线与 edit_log；
 *   2. mapper 双向映射 0/1 ⇄ boolean，新建默认 false；
 *   3. RPC 白名单只收布尔；AI 信封不许写它；记录不能标紧急；
 *   4. 发给手机的任何负载都不带这个字段；手机入站的新建/编辑/闭环/v2 快照都不碰本地标记；
 *   5. 只读检查把 0/1 以外的值报出来；存进库，关库重开仍在。
 */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { testTempDir } from './temp-dir-node.ts'
import { makeHarness, countRows, FakeClock, SeqIds } from './helpers.ts'
import { openDb } from '../src/db.ts'
import { openAppDb } from '../src/open-app-db.ts'
import { ItemService } from '../src/service/items.ts'
import { FIELD_TO_COLUMN, rowToItem, toSqlValue, type ItemRow } from '../src/service/mapper.ts'
import { newItem, DomainError } from '../src/domain/item.ts'
import { RpcError } from '../src/rpc.ts'
import { buildDownlink } from '../src/sync/export.ts'
import { ingestUplink } from '../src/sync/ingest.ts'
import { ingestV2 } from '../src/sync/v2-ingest.ts'
import { parseCapabilities } from '../src/sync/protocol.ts'
import { checkDataFile } from '../src/service/check-data.ts'
import { snapshot, v2Harness } from './v2-harness.ts'

const SCHEMA = readFileSync(new URL('../schema/001-init.sql', import.meta.url), 'utf8')
const FULL = parseCapabilities({
  canonical_three_types: true, canonical_three_statuses: true,
  field_presence: true, tombstones: true, downlink_ack_v1: true,
})
type H = ReturnType<typeof makeHarness>
const column = (h: H, id: string): number =>
  h.db.get<{ v: number }>('SELECT manual_urgent AS v FROM items WHERE id = ?', id)!.v
const stamps = (h: H, id: string) => h.db.get(
  `SELECT updated_at_ms, status_updated_at_ms, due_updated_at_ms, remind_updated_at_ms,
     domain_updated_at_ms, my_day_updated_at_ms FROM items WHERE id = ?`, id)

/** 负载里任何一层都不许出现这个字段（库列名或领域名）。 */
function assertNoManualUrgent(payload: unknown, where: string): void {
  const json = JSON.stringify(payload)
  assert.equal(/manual_?urgent/i.test(json), false, `${where} 带了手动紧急：${json}`)
}

describe('patch manualUrgent：电脑本地，不进同步', () => {
  test('标上与取消：不产生 outbox、不抬任何戳；时间线与 edit_log 照记，库里是 1/0', () => {
    const h = makeHarness()
    const { item } = h.svc.create({ type: 'WORK_TASK', text: '下周三交报审', dueAt: '2026-02-10' })
    const outbox = countRows(h.db, 'sync_outbox')
    const before = stamps(h, item.id)
    h.clock.tick()
    const on = h.svc.patch(item.id, { manualUrgent: true })
    assert.equal(on.item.manualUrgent, true)
    assert.equal(on.item.dueAt, '2026-02-10', '不改截止日')
    assert.equal(column(h, item.id), 1)
    h.clock.tick()
    const off = h.svc.patch(item.id, { manualUrgent: false })
    assert.equal(off.item.manualUrgent, false)
    assert.equal(column(h, item.id), 0)

    assert.equal(countRows(h.db, 'sync_outbox'), outbox, '一条 outbox 事件都不许多')
    assert.deepEqual(stamps(h, item.id), before, '六个同步戳原样不动')
    const log = h.db.all<{ field: string; old_value: string | null; new_value: string }>(
      "SELECT field, old_value, new_value FROM edit_log WHERE item_id = ? AND op = 'set' ORDER BY id", item.id)
    assert.deepEqual(log.map(r => ({ ...r })), [
      { field: 'manualUrgent', old_value: 'false', new_value: 'true' },
      { field: 'manualUrgent', old_value: 'true', new_value: 'false' },
    ])
    const timeline = h.svc.get(item.id).timeline.map(t => t.content)
    assert.ok(timeline.includes('标为紧急'), timeline.join('|'))
    assert.ok(timeline.includes('取消紧急'), timeline.join('|'))
    h.db.close()
  })

  test('和优先级一起改：一次 patch 两列都落，仍然零 outbox', () => {
    const h = makeHarness()
    const id = h.seed()
    h.svc.patch(id, { priority: 'high', manualUrgent: true })
    const it = h.svc.get(id)
    assert.equal(it.priority, 'high')
    assert.equal(it.manualUrgent, true)
    assert.equal(countRows(h.db, 'sync_outbox'), 0)
    h.db.close()
  })

  test('值没变 → NO_CHANGE；记录不能标紧急，取消照放', () => {
    const h = makeHarness()
    const id = h.seed()
    assert.throws(() => h.svc.patch(id, { manualUrgent: false }), (e: unknown) => e instanceof DomainError && e.code === 'NO_CHANGE')
    const note = h.seed({ type: 'WORK_NOTE' })
    assert.throws(() => h.svc.patch(note, { manualUrgent: true }), (e: unknown) => e instanceof DomainError && e.code === 'BAD_FIELD')
    assert.equal(column(h, note), 0)
    h.db.run('UPDATE items SET manual_urgent = 1 WHERE id = ?', note)
    h.svc.patch(note, { manualUrgent: false })
    assert.equal(column(h, note), 0)
    h.db.close()
  })

  test('RPC：只收布尔；AI 信封带 manualUrgent 一律 FORBIDDEN 且不落库', () => {
    const h = makeHarness()
    const id = h.seed()
    const r = h.rpc.dispatch('items.patch', { id, manualUrgent: true }) as { item: { manualUrgent: boolean } }
    assert.equal(r.item.manualUrgent, true)
    for (const bad of [1, 'true', null]) {
      assert.throws(() => h.rpc.dispatch('items.patch', { id, manualUrgent: bad }),
        (e: unknown) => e instanceof RpcError && e.code === 'BAD_PARAMS', String(bad))
    }
    const ai = { opId: 'ai-urgent-1', provider: 'p', model: 'm' }
    assert.throws(() => h.rpc.dispatch('items.patch', { id, manualUrgent: false, __ai: ai }),
      (e: unknown) => e instanceof RpcError && e.code === 'FORBIDDEN')
    assert.throws(() => h.rpc.dispatch('items.patch', { id, priority: 'high', manualUrgent: false, __ai: ai }),
      (e: unknown) => e instanceof RpcError && e.code === 'FORBIDDEN')
    assert.equal(column(h, id), 1)
    assert.equal(countRows(h.db, 'sync_outbox'), 0)
    h.db.close()
  })
})

describe('mapper 往返', () => {
  test('库 0/1 ⇄ 领域 boolean；列映射；新建默认 false 且显式写 0', () => {
    assert.equal(FIELD_TO_COLUMN['manualUrgent'], 'manual_urgent')
    assert.equal(toSqlValue('manualUrgent', true), 1)
    assert.equal(toSqlValue('manualUrgent', false), 0)
    assert.throws(() => toSqlValue('manualUrgent', 'yes'))
    const h = makeHarness()
    const id = h.seed()
    const row = h.db.get<ItemRow>('SELECT * FROM items WHERE id = ?', id)!
    assert.equal(row.manual_urgent, 0)
    assert.equal(rowToItem(row).manualUrgent, false)
    assert.equal(rowToItem({ ...row, manual_urgent: 1 }).manualUrgent, true)
    // 往返：领域值写库再读回
    h.db.run('UPDATE items SET manual_urgent = ? WHERE id = ?', toSqlValue('manualUrgent', true), id)
    assert.equal(h.svc.get(id).manualUrgent, true)
    assert.equal(newItem({ id: 'n', type: 'WORK_TASK', text: '新' }, { nowMs: 1, today: '2026-02-02' }).item.manualUrgent, false)
    const { item } = h.svc.create({ type: 'SITE_ISSUE', text: '新问题' })
    assert.equal(item.manualUrgent, false)
    assert.equal(column(h, item.id), 0)
    h.db.close()
  })
})

/** 最小 1.1 上行信封（形态同 sync-ingest.test.ts） */
const up = (items: unknown[], recent: unknown[] = []) => ({ schema_version: '1.0', protocol_version: '1.1',
  capabilities: { canonical_three_types: true, canonical_three_statuses: true, field_presence: true, tombstones: true },
  generated_at: '2026-02-02T12:00:00+08:00', items, recent_closed: recent })

describe('同步：导出不带、入站不碰', () => {
  test('手动标紧急后新建/改正文/截止/提醒/状态/闭环排出的事件都不带这个字段', () => {
    const h = makeHarness()
    const { item } = h.svc.create({ type: 'WORK_TASK', text: '标紧急的待办' })
    h.clock.tick(); h.svc.patch(item.id, { manualUrgent: true })
    h.clock.tick(); h.svc.patch(item.id, { text: '标紧急的待办（改）' })
    h.clock.tick(); h.svc.patch(item.id, { dueAt: '2026-02-20' })
    h.clock.tick(); h.svc.patch(item.id, { remindAt: '2026-02-20T09:00:00+08:00' })
    h.clock.tick(); h.svc.setStatus(item.id, 'FOLLOW_UP')
    h.clock.tick(); h.svc.setStatus(item.id, 'DONE')
    assert.equal(column(h, item.id), 1)
    const { envelope } = buildDownlink({ db: h.db, nowMs: () => 1_800_000_000_000, caps: FULL })
    assert.ok(envelope.events.length > 0)
    for (const e of envelope.events) assertNoManualUrgent(e.payload, `${e.event} 负载`)
    assertNoManualUrgent(envelope, '整个信封')
    h.db.close()
  })

  test('手机入站：编辑（LWW 赢）、闭环、再开都不清本地标记；新条目默认 0', () => {
    const h = makeHarness()
    const id = h.seed({ text: '旧正文' })
    h.db.run('UPDATE items SET manual_urgent = 1 WHERE id = ?', id)
    const deps = { db: h.db, nowMs: () => 1_800_000_000_000, today: () => '2026-02-02' }
    const mk = (o: Record<string, unknown>) => ({ id, canonical_type: 'WORK_TASK', canonical_status: 'OPEN',
      text: '手机改的正文', business_date: '2026-02-01', created_at_ms: 1000, updated_at_ms: 5000,
      status_updated_at_ms: 1000, created_by: 'pc', manual_urgent: 0, manualUrgent: false, ...o })
    let s = ingestUplink(deps, up([mk({ due_at: '2026-02-09', due_updated_at_ms: 6000 })]))
    assert.equal(s.updated, 1, JSON.stringify(s))
    assert.equal(h.svc.get(id).text, '手机改的正文')
    assert.equal(column(h, id), 1, '入站编辑不清标记')

    const closed = mk({ canonical_status: 'DONE', status_updated_at_ms: 7000, closed_at_ms: 7000, closed_at: '2026-02-02T13:00:00+08:00', result: '办完' })
    ingestUplink(deps, up([], [closed]))
    assert.equal(h.svc.get(id).status, 'DONE')
    assert.equal(column(h, id), 1, '入站闭环不清标记')
    ingestUplink(deps, up([mk({ canonical_status: 'OPEN', status_updated_at_ms: 8000 })]))
    assert.equal(h.svc.get(id).status, 'OPEN')
    assert.equal(column(h, id), 1, '入站再开不清标记')

    s = ingestUplink(deps, up([mk({ id: 'sj-new', manual_urgent: 1, manualUrgent: true })]))
    assert.equal(s.inserted, 1)
    assert.equal(column(h, 'sj-new'), 0, '对端塞了字段也不认，新条目一律从 0 开始')
    h.db.close()
  })

  test('v2 快照入站：正文、归属、安排日都改了，本地标记仍在', () => {
    const h = v2Harness(), id = h.seed()
    h.db.run('UPDATE items SET manual_urgent = 1 WHERE id = ?', id)
    ingestV2({ db: h.db, nowMs: () => 1790812860000, today: () => '2026-10-01' }, snapshot('mu-v2', 'session-original', { items: [{
      id, canonical_type: 'WORK_TASK', canonical_status: 'OPEN', business_date: '2026-10-01', text: '手机 v2 正文',
      updated_at_ms: 5000, status_updated_at_ms: 1000, manual_urgent: 0,
      domain: 'daily', domain_updated_at_ms: 2000, domain_updated_by: 'sj',
      my_day_date: '2026-10-08', my_day_updated_at_ms: 3000, my_day_updated_by: 'sj',
    }] }))
    const it = h.svc.get(id)
    assert.equal(it.text, '手机 v2 正文')
    assert.equal(it.domain, 'daily')
    assert.equal(it.manualUrgent, true)
    h.db.close()
  })
})

describe('存储', () => {
  test('只读检查：0/1 以外的值报「标记必须为 0 或 1」', () => {
    const dir = testTempDir(join(tmpdir(), 'mu-check-')), path = join(dir, 'data.db')
    const db = openDb(path)
    try {
      db.exec(SCHEMA)
      db.run("INSERT INTO items(id,canonical_type,canonical_status,business_date,created_at_ms,updated_at_ms,status_updated_at_ms) VALUES ('ok','WORK_TASK','OPEN','2026-10-07',1,1,1)")
      assert.equal(checkDataFile(path).ok, true)
      db.exec('PRAGMA ignore_check_constraints=ON')
      db.run("UPDATE items SET manual_urgent = 2 WHERE id = 'ok'")
    } finally { db.close() }
    const r = checkDataFile(path)
    assert.equal(r.ok, false)
    assert.ok(r.issues.some(i => i.table === 'items' && i.field === 'manual_urgent' && i.reason === '标记必须为 0 或 1'), JSON.stringify(r.issues))
  })

  test('存进库：关库重开（模拟重启）标记仍在', () => {
    const dir = testTempDir(join(tmpdir(), 'mu-restart-')), path = join(dir, 'data.db')
    const first = openAppDb(path, SCHEMA)
    let id: string
    try {
      const svc = new ItemService({ db: first.db, clock: new FakeClock(), ids: new SeqIds() })
      id = svc.create({ type: 'WORK_TASK', text: '重启后还紧急' }).item.id
      svc.patch(id, { manualUrgent: true })
    } finally { first.db.close() }
    const again = openAppDb(path, SCHEMA)
    try {
      assert.equal(again.fresh, false)
      const svc = new ItemService({ db: again.db, clock: new FakeClock(), ids: new SeqIds() })
      assert.equal(svc.get(id).manualUrgent, true)
    } finally { again.db.close() }
  })
})
