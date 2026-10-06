/* P2 写库路径并进同步 v2：出箱、字段版本、handled 与普通编辑同一套。
 *
 * 不改协议。新建时的安排日和截止仍只在 create 快照里，不另发 my_day / due。
 * 「先做这 3 件」的顺序只在界面偏好里，没有事项列，也没有同步事件。
 */
import { describe, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { makeHarness, type Harness } from './helpers.ts'
import { ingestV2 } from '../src/sync/v2-ingest.ts'
import { snapshot, v2Harness } from './v2-harness.ts'
import type { Item } from '../src/types.ts'

const ai = { opId: 'op-p4-sync', provider: 'test-provider', model: 'test-model' }

function use(t: TestContext, h: Harness = makeHarness()): Harness {
  t.after(() => h.db.close())
  return h
}

function events(h: Harness): string[] {
  return h.db.all<{ event: string }>('SELECT event FROM sync_outbox ORDER BY id').map(r => r.event)
}

function payloads(h: Harness, event: string): Record<string, unknown>[] {
  return h.db.all<{ payload: string }>('SELECT payload FROM sync_outbox WHERE event = ? ORDER BY id', event)
    .map(r => JSON.parse(r.payload) as Record<string, unknown>)
}

function park(h: Harness, id: string, field: string): void {
  h.db.run('INSERT INTO sync_v2_rejections (identity, item_id, field, reason, evidence) VALUES (?,?,?,?,?)',
    `rej:${id}:${field}`, id, field, 'TEST', '{}')
  h.db.run('INSERT INTO sync_v2_conflicts (identity, item_id, field, evidence) VALUES (?,?,?,?)',
    `con:${id}:${field}`, id, field, '{}')
}

function handled(h: Harness, id: string, field: string): number | undefined {
  return h.db.get<{ handled: number }>('SELECT handled FROM sync_v2_rejections WHERE item_id = ? AND field = ?', id, field)?.handled
}

function conflictHandled(h: Harness, id: string, field: string): number | undefined {
  return h.db.get<{ handled: number }>('SELECT handled FROM sync_v2_conflicts WHERE item_id = ? AND field = ?', id, field)?.handled
}

interface UndoResult {
  undone: number
  skipped: { itemId: string; field: string | null; reason: string }[]
}

function undo(h: Harness, opId = ai.opId): UndoResult {
  return h.rpc.dispatch('ai.undo', { opId }) as UndoResult
}

function phone(h: Harness, id: string, patch: Record<string, unknown>, snap: string): void {
  const item = h.svc.get(id)
  const stats = ingestV2(
    { db: h.db, nowMs: () => h.clock.nowMs(), today: () => h.clock.today() },
    snapshot(snap, 'session-original', { items: [{
      id, canonical_type: item.type, canonical_status: item.status, text: item.text,
      business_date: item.businessDate, created_by: item.createdBy, created_at_ms: item.createdAtMs,
      updated_at_ms: item.updatedAtMs, status_updated_at_ms: item.statusUpdatedAtMs,
      photos: item.photos, ...patch,
    }] }),
  )
  assert.equal(stats.malformed.length, 0, JSON.stringify(stats.malformed))
  assert.equal(h.db.get("SELECT 1 FROM edit_log WHERE item_id = ? AND source NOT IN ('ai', 'ui')", id), undefined)
}

describe('P2 写库走同步 v2', () => {
  test('随手记 AI 草稿：出箱和字段版本与手动新建再改归属、提醒一致', t => {
    const input = {
      type: 'WORK_TASK' as const, text: '给监理回电话', domain: 'daily' as const,
      planDate: '2026-02-06', dueAt: '2026-02-10', remindAt: '2026-02-06T09:00:00+08:00',
    }
    const h = use(t)
    const id = (h.rpc.dispatch('items.createDrafts', { drafts: [input], __ai: ai }) as { items: Item[] }).items[0]!.id
    const manual = use(t)
    const made = manual.svc.create({ type: input.type, text: input.text, dueAt: input.dueAt, myDayDate: input.planDate })
    manual.svc.setDomain(made.item.id, input.domain)
    manual.svc.patch(made.item.id, { remindAt: input.remindAt })

    assert.deepEqual(events(h), ['create', 'domain', 'remind'])
    assert.deepEqual(events(h), events(manual))
    const item = h.svc.get(id)
    assert.equal(item.domain, 'daily')
    assert.equal(item.myDayDate, input.planDate)
    assert.ok(item.domainUpdatedAtMs! > 0)
    assert.ok(item.myDayUpdatedAtMs! > 0)
    assert.ok(item.dueUpdatedAtMs! > 0)
    assert.ok(item.remindUpdatedAtMs! > 0)
    assert.equal(item.domainUpdatedBy, 'pc')
    assert.equal(item.myDayUpdatedBy, 'pc')
    assert.equal(item.domainAsserted, 1)
    assert.equal(item.myDayAsserted, 1)
    const domain = payloads(h, 'domain')
    assert.equal(domain[0]!.domain_updated_at_ms, item.domainUpdatedAtMs)
    assert.equal(payloads(h, 'remind')[0]!.remind_updated_at_ms, item.remindUpdatedAtMs)
    assert.equal(events(h).includes('my_day'), false)
    assert.equal(events(h).includes('due'), false)

    const marked = use(t)
    const seedId = marked.seed()
    for (const field of ['domain', 'my_day', 'my_day_date', 'due_at', 'due', 'remind_at', 'remind']) park(marked, seedId, field)
    const saved = (marked.rpc.dispatch('items.createDrafts', {
      drafts: [{ ...input, text: '另一条' }], __ai: { ...ai, opId: 'op-mark' },
    }) as { items: Item[] }).items[0]!
    assert.equal(handled(marked, saved.id, 'domain'), undefined)
    park(marked, saved.id, 'domain')
    park(marked, saved.id, 'remind')
    park(marked, saved.id, 'my_day')
    park(marked, saved.id, 'due_at')
    marked.svc.setDomain(saved.id, 'work')
    assert.equal(handled(marked, saved.id, 'domain'), 1)
    assert.equal(conflictHandled(marked, saved.id, 'domain'), 1)
    assert.equal(handled(marked, saved.id, 'remind'), 0)
    assert.equal(handled(marked, saved.id, 'my_day'), 0)
    assert.equal(handled(marked, saved.id, 'due_at'), 0)
  })

  test('截图读文字确认保存：create 与 remind 出箱，安排日和截止版本在行上', t => {
    const h = use(t)
    const draft = {
      type: 'WORK_TASK' as const, text: '截图里的待办', domain: 'work' as const,
      planDate: '2026-02-07', dueAt: '2026-02-12', remindAt: '2026-02-07T14:00:00+08:00',
    }
    const item = (h.rpc.dispatch('items.createDrafts', { drafts: [draft], __ai: ai }) as { items: Item[] }).items[0]!
    assert.deepEqual(events(h), ['create', 'remind'])
    assert.equal(item.myDayDate, draft.planDate)
    assert.equal(item.dueAt, draft.dueAt)
    assert.ok(item.myDayUpdatedAtMs! > 0)
    assert.ok(item.dueUpdatedAtMs! > 0)
    assert.ok(item.domainUpdatedAtMs! > 0)
    assert.equal(payloads(h, 'remind')[0]!.remind_updated_at_ms, item.remindUpdatedAtMs)
    assert.equal(payloads(h, 'create')[0]!.reason, 'new')
  })

  test('四象限体检确认安排日：my_day 出箱并抬版本，拒收和冲突标 handled', t => {
    const h = use(t)
    const id = h.seed()
    park(h, id, 'my_day')
    park(h, id, 'my_day_date')
    const before = h.svc.get(id).myDayUpdatedAtMs ?? 0
    const item = (h.rpc.dispatch('items.setPlanDate', { id, date: '2026-02-10', __ai: ai }) as { item: Item }).item
    assert.ok(item.myDayUpdatedAtMs! > before)
    assert.equal(item.myDayUpdatedBy, 'pc')
    assert.equal(item.myDayAsserted, 1)
    assert.equal(item.updatedAtMs, 1000)
    const sent = payloads(h, 'my_day')
    assert.equal(sent.length, 1)
    assert.equal(sent[0]!.my_day_date, '2026-02-10')
    assert.equal(sent[0]!.my_day_updated_at_ms, item.myDayUpdatedAtMs)
    assert.equal(sent[0]!.my_day_updated_by, 'pc')
    assert.equal(handled(h, id, 'my_day'), 1)
    assert.equal(handled(h, id, 'my_day_date'), 1)
    assert.equal(conflictHandled(h, id, 'my_day'), 1)
    assert.equal(conflictHandled(h, id, 'my_day_date'), 1)
  })

  test('四象限体检确认重要：priority 不出箱，不抬同步字段版本', t => {
    const h = use(t)
    const id = h.seed({ dueAt: '2026-02-09', myDayDate: '2026-02-04' })
    h.db.run('UPDATE items SET domain_updated_at_ms=11, my_day_updated_at_ms=22, due_updated_at_ms=33, remind_updated_at_ms=44 WHERE id=?', id)
    const before = h.svc.get(id)
    const item = (h.rpc.dispatch('items.patch', { id, priority: 'high', __ai: ai }) as { item: Item }).item
    assert.equal(item.priority, 'high')
    assert.deepEqual(events(h), [])
    assert.equal(item.domainUpdatedAtMs, before.domainUpdatedAtMs)
    assert.equal(item.myDayUpdatedAtMs, before.myDayUpdatedAtMs)
    assert.equal(item.dueUpdatedAtMs, before.dueUpdatedAtMs)
    assert.equal(item.remindUpdatedAtMs, before.remindUpdatedAtMs)
    assert.ok(item.updatedAtMs > before.updatedAtMs)
  })

  test('先做这 3 件的顺序标记不写事项、不出箱、不抬字段版本', t => {
    const h = use(t)
    const id = h.seed({ myDayDate: '2026-02-02' })
    const before = h.db.get('SELECT * FROM items WHERE id = ?', id)
    const cols = h.db.all<{ name: string }>('PRAGMA table_info(items)').map(r => r.name)
    for (const name of ['assist_order', 'myday_order', 'ai_order', 'order']) assert.equal(cols.includes(name), false, name)
    assert.deepEqual(events(h), [])
    assert.deepEqual(h.db.get('SELECT * FROM items WHERE id = ?', id), before)
  })

  test('问答完成事项：close 出箱并抬 status 版本', t => {
    const h = use(t)
    const id = h.seed()
    const before = h.svc.get(id).statusUpdatedAtMs
    const item = (h.rpc.dispatch('items.toggleDone', { id }) as { item: Item }).item
    assert.equal(item.status, 'DONE')
    assert.ok(item.statusUpdatedAtMs > before)
    assert.deepEqual(events(h), ['close'])
    const sent = payloads(h, 'close')[0]!
    assert.equal(sent.status_updated_at_ms, item.statusUpdatedAtMs)
    assert.equal(sent.closed_by, 'pc')
  })

  test('问答撤销完成：status 出箱并再抬 status 版本', t => {
    const h = use(t)
    const id = h.seed()
    h.rpc.dispatch('items.toggleDone', { id })
    const closed = h.svc.get(id).statusUpdatedAtMs
    const item = (h.rpc.dispatch('items.toggleDone', { id }) as { item: Item }).item
    assert.equal(item.status, 'OPEN')
    assert.ok(item.statusUpdatedAtMs > closed)
    assert.deepEqual(events(h), ['close', 'status'])
    assert.equal(payloads(h, 'status')[0]!.canonical_status, 'OPEN')
    assert.equal(payloads(h, 'status')[0]!.status_updated_at_ms, item.statusUpdatedAtMs)
  })

  test('问答加进今天：my_day 出箱、抬版本、标 handled', t => {
    const h = use(t)
    h.clock.setDay('2026-02-02')
    const id = h.seed({ myDayDate: '2026-02-01' })
    park(h, id, 'my_day')
    park(h, id, 'my_day_date')
    const before = h.svc.get(id).myDayUpdatedAtMs ?? 0
    const batch = h.rpc.dispatch('items.batch', { ids: [id], op: 'myDay', __ai: ai }) as { done: string[] }
    assert.deepEqual(batch.done, [id])
    const item = h.svc.get(id)
    assert.equal(item.myDayDate, '2026-02-02')
    assert.ok(item.myDayUpdatedAtMs! > before)
    assert.equal(payloads(h, 'my_day').at(-1)!.my_day_date, '2026-02-02')
    assert.equal(payloads(h, 'my_day').at(-1)!.my_day_updated_at_ms, item.myDayUpdatedAtMs)
    assert.equal(handled(h, id, 'my_day'), 1)
    assert.equal(handled(h, id, 'my_day_date'), 1)
  })

  test('问答撤销加进今天：撤回再发 my_day，版本高于撤回前', t => {
    const h = use(t)
    h.clock.setDay('2026-02-02')
    const id = h.seed()
    h.rpc.dispatch('items.batch', { ids: [id], op: 'myDay', __ai: ai })
    const written = h.svc.get(id).myDayUpdatedAtMs!
    const beforeCount = events(h).length
    h.clock.tick(5000)
    park(h, id, 'my_day')
    assert.deepEqual(undo(h), { undone: 1, skipped: [] })
    const item = h.svc.get(id)
    assert.equal(item.myDayDate, undefined)
    assert.ok(item.myDayUpdatedAtMs! > written)
    assert.equal(events(h).length, beforeCount + 1)
    const sent = payloads(h, 'my_day').at(-1)!
    assert.equal(sent.my_day_date, null)
    assert.equal(sent.my_day_updated_at_ms, item.myDayUpdatedAtMs)
    assert.equal(handled(h, id, 'my_day'), 1)
    const logged = h.db.get<{ new_value: string }>("SELECT new_value FROM edit_log WHERE source = 'ui' AND field = 'myDayUpdatedAtMs'")
    assert.equal(logged?.new_value, String(item.myDayUpdatedAtMs))
  })

  test('线 B 撤回安排日：出箱新版本，不退回旧戳', t => {
    const h = use(t)
    const id = h.seed({ myDayDate: '2026-02-03' })
    h.rpc.dispatch('items.setPlanDate', { id, date: '2026-02-09', __ai: ai })
    const written = h.svc.get(id).myDayUpdatedAtMs!
    h.clock.tick(8000)
    assert.deepEqual(undo(h), { undone: 1, skipped: [] })
    const item = h.svc.get(id)
    assert.equal(item.myDayDate, '2026-02-03')
    assert.ok(item.myDayUpdatedAtMs! > written)
    const sent = payloads(h, 'my_day')
    assert.equal(sent.length, 2)
    assert.equal(sent[1]!.my_day_date, '2026-02-03')
    assert.equal(sent[1]!.my_day_updated_at_ms, item.myDayUpdatedAtMs)
    assert.notEqual(sent[1]!.my_day_updated_at_ms, sent[0]!.my_day_updated_at_ms)
  })

  test('手机同步改安排日后，撤回跳过，不覆盖手机的值', t => {
    const h = use(t, v2Harness())
    const id = h.seed({ myDayDate: '2026-02-03' })
    h.rpc.dispatch('items.setPlanDate', { id, date: '2026-02-09', __ai: ai })
    const written = h.svc.get(id).myDayUpdatedAtMs!
    const before = events(h).length
    phone(h, id, { my_day_date: '2026-02-12', my_day_updated_at_ms: written + 10_000, my_day_updated_by: 'sj' }, 'snap-plan')
    assert.equal(h.svc.get(id).myDayDate, '2026-02-12')
    assert.equal(h.db.get("SELECT 1 FROM edit_log WHERE item_id = ? AND id > (SELECT MAX(id) FROM edit_log WHERE source = 'ai' AND batch_id = ?)", id, ai.opId), undefined)
    const ops = h.rpc.dispatch('ai.ops', {}) as { status: string; reason?: string }[]
    assert.equal(ops[0]!.reason, undefined)
    assert.deepEqual(undo(h), { undone: 0, skipped: [{ itemId: id, field: 'myDayDate', reason: 'value_changed' }] })
    assert.equal(h.svc.get(id).myDayDate, '2026-02-12')
    assert.equal(h.svc.get(id).myDayUpdatedAtMs, written + 10_000)
    assert.equal(events(h).length, before)
  })

  test('手机同步改归属后，新建撤回跳过，事项还在', t => {
    const h = use(t, v2Harness())
    const item = (h.rpc.dispatch('items.createDrafts', {
      drafts: [{ type: 'WORK_TASK', text: '日常草稿', domain: 'daily', planDate: '2026-02-06' }], __ai: ai,
    }) as { items: Item[] }).items[0]!
    const version = item.domainUpdatedAtMs!
    const before = events(h).length
    phone(h, item.id, { domain: 'work', domain_updated_at_ms: version + 10_000, domain_updated_by: 'sj' }, 'snap-domain')
    assert.equal(h.svc.get(item.id).domain, 'work')
    const ops = h.rpc.dispatch('ai.ops', {}) as { status: string; reason?: string; canUndo: boolean }[]
    assert.equal(ops[0]!.reason, undefined)
    assert.equal(ops[0]!.canUndo, false)
    assert.deepEqual(undo(h), { undone: 0, skipped: [{ itemId: item.id, field: null, reason: 'changed_after_create' }] })
    assert.equal(h.svc.get(item.id).text, '日常草稿')
    assert.equal(events(h).length, before)
    assert.equal(h.db.get('SELECT 1 FROM mobile_tombstones WHERE item_id = ?', item.id), undefined)
  })

  test('手机只抬安排日版本、日期相同：按内容仍可撤回，撤回再抬版本出箱', t => {
    const h = use(t, v2Harness())
    const id = h.seed({ myDayDate: '2026-02-03' })
    h.rpc.dispatch('items.setPlanDate', { id, date: '2026-02-09', __ai: ai })
    const written = h.svc.get(id).myDayUpdatedAtMs!
    phone(h, id, { my_day_date: '2026-02-09', my_day_updated_at_ms: written + 10_000, my_day_updated_by: 'sj' }, 'snap-same')
    assert.equal(h.svc.get(id).myDayDate, '2026-02-09')
    h.clock.tick(9000)
    assert.deepEqual(undo(h), { undone: 1, skipped: [] })
    const item = h.svc.get(id)
    assert.equal(item.myDayDate, '2026-02-03')
    assert.ok(item.myDayUpdatedAtMs! > written + 10_000)
    assert.equal(payloads(h, 'my_day').at(-1)!.my_day_updated_at_ms, item.myDayUpdatedAtMs)
    assert.equal(payloads(h, 'my_day').at(-1)!.my_day_date, '2026-02-03')
  })
})
