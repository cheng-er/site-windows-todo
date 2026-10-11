import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeHarness, countRows } from './helpers.ts'
import type { ItemPatch } from '../src/domain/item.ts'
import type { Item } from '../src/types.ts'
import { ingestUplink } from '../src/sync/ingest.ts'
import { buildDownlink } from '../src/sync/export.ts'
import { parseCapabilities } from '../src/sync/protocol.ts'
import { findAskItems } from '../src/ask/find.ts'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDb } from '../src/db.ts'
import { ItemService } from '../src/service/items.ts'
import { FakeClock, SeqIds } from './helpers.ts'
import { v2Harness, snapshot as v2Snapshot } from './v2-harness.ts'
import { ingestV2 } from '../src/sync/v2-ingest.ts'
import { askPayload } from '../src/ask/answer.ts'
import { assistQuadCheckup } from '../src/service/assist.ts'
import type { AiGateway } from '../src/service/ai-gateway.ts'

const caps = parseCapabilities({ canonical_three_types: true, canonical_three_statuses: true,
  field_presence: true, tombstones: true, downlink_ack_v1: true })
const steps = [{ id: 's1', text: '本地步骤', done: true }]
const cases: { name: string; type?: Item['type']; daily?: boolean; patch: ItemPatch }[] = [
  { name: '严重度', type: 'SITE_ISSUE', patch: { severity: 'high' } },
  { name: '备注', patch: { note: '本地备注' } },
  { name: '标签', patch: { tags: ['本地标签'] } },
  { name: '优先级', patch: { priority: 'high' } },
  { name: '重复规则', patch: { repeat: { kind: 'daily' } } },
  { name: '问题步骤', type: 'SITE_ISSUE', patch: { steps } },
  { name: '工程待办步骤', patch: { steps } },
  { name: '日常待办步骤', daily: true, patch: { steps } },
  { name: '日常记录备注', type: 'WORK_NOTE', daily: true, patch: { note: '日常备注' } },
]
const snapshot = (item: Item, ms: number, extra: Record<string, unknown> = {}) => ({
  schema_version: '1.0', protocol_version: '1.1', capabilities: {
    canonical_three_types: true, canonical_three_statuses: true, field_presence: true, tombstones: true },
  generated_at: '2026-02-02T12:00:00+08:00', recent_closed: [],
  items: [{ id: item.id, canonical_type: item.type, canonical_status: item.status,
    text: item.text, category: item.category, business_date: item.businessDate,
    created_by: 'sj', created_at_ms: item.createdAtMs, updated_at_ms: ms,
    status_updated_at_ms: item.statusUpdatedAtMs, ...extra }],
})

for (const c of cases) {
  for (const field of ['正文', '照片'] as const) {
    test(`只改${c.name}：t2 本地修改不能拒收 t1 手机${field}，本地数据仍落库且不上行`, t => {
      const h = makeHarness()
      t.after(() => h.db.close())
      const id = h.seed({ type: c.type, category: c.type === 'SITE_ISSUE' ? '安全' : undefined })
      if (c.daily) h.db.run("UPDATE items SET domain='daily' WHERE id=?", id)
      const before = h.svc.get(id)
      const photo = `${before.businessDate}/原图/${id}/mobile.jpg`
      const t1 = h.clock.nowMs() - 1000
      // 照片模拟正文已在 t1 到达，而上传完成后以相同 t1 补传。
      if (field === '照片') {
        assert.deepEqual(ingestUplink({ db: h.db, nowMs: () => h.clock.nowMs() },
          snapshot(before, t1, { text: '手机 t1 正文' })).malformed, [])
      }
      const shared = h.svc.get(id).updatedAtMs
      h.rpc.dispatch('items.patch', { id, ...c.patch })
      const edited = h.svc.get(id)
      const stats = ingestUplink({ db: h.db, nowMs: () => h.clock.nowMs() }, snapshot(before, t1,
        { text: '手机 t1 正文', ...(field === '照片' ? { photos: [photo] } : {}) }))
      assert.deepEqual(stats.malformed, [])
      const after = h.svc.get(id)
      if (field === '正文') assert.equal(after.text, '手机 t1 正文')
      else assert.deepEqual(after.photos, [photo])
      assert.equal(edited.updatedAtMs, shared)
      for (const [key, value] of Object.entries(c.patch)) assert.deepEqual(after[key as keyof Item], value)
      assert.equal(countRows(h.db, 'sync_outbox'), 0)
      assert.ok(countRows(h.db, 'edit_log') > 0)
      assert.equal(countRows(h.db, 'timeline'), 1)
      assert.deepEqual(h.broadcasts, [1])
      assert.deepEqual(buildDownlink({ db: h.db, nowMs: () => h.clock.nowMs(), caps }).envelope.events, [])
    })
  }
  test(`v2：只改${c.name}后仍接收 t1 手机正文和照片`, t => {
    const h = v2Harness()
    t.after(() => h.db.close())
    const id = h.seed({ type: c.type, category: c.type === 'SITE_ISSUE' ? '安全' : undefined })
    if (c.daily) h.db.run("UPDATE items SET domain='daily' WHERE id=?", id)
    const before = h.svc.get(id), t1 = h.clock.nowMs() - 1000
    h.svc.patch(id, c.patch)
    const photo = `${before.businessDate}/原图/${id}/v2.jpg`
    const result = ingestV2({ db: h.db, nowMs: () => h.clock.nowMs(), today: () => h.clock.today() },
      v2Snapshot(`local-${id}`, 'session-original', { items: snapshot(before, t1,
        { text: 'v2 手机正文', photos: [photo] }).items }))
    assert.deepEqual(result.malformed, [])
    assert.equal(h.svc.get(id).text, 'v2 手机正文')
    assert.deepEqual(h.svc.get(id).photos, [photo])
    for (const [key, value] of Object.entries(c.patch)) assert.deepEqual(h.svc.get(id)[key as keyof Item], value)
    assert.equal(countRows(h.db, 'sync_outbox'), 0)
  })
}

test('混合 patch：只有正文/分类/业务日抬共享戳，各类字段产生对应出箱事件', t => {
  const h = makeHarness()
  t.after(() => h.db.close())
  const edits: { patch: ItemPatch; event: string }[] = [
    { patch: { text: '电脑新正文', note: '本地' }, event: 'create' },
    { patch: { category: '质量', severity: 'high' }, event: 'create' },
    { patch: { businessDate: '2026-02-02', tags: ['标签'] }, event: 'create' },
    { patch: { dueAt: '2026-02-04', priority: 'high' }, event: 'due' },
    { patch: { remindAt: '2026-02-03T10:00:00+08:00', steps }, event: 'remind' },
  ]
  for (const { patch, event } of edits) {
    const id = h.seed({ type: 'SITE_ISSUE', category: '安全' })
    const old = h.svc.get(id)
    const { item } = h.svc.patch(id, patch)
    if (event === 'create') assert.ok(item.updatedAtMs > old.updatedAtMs)
    else assert.equal(item.updatedAtMs, old.updatedAtMs)
    assert.equal(item.statusUpdatedAtMs, old.statusUpdatedAtMs)
    assert.equal(h.db.get<{ event: string }>('SELECT event FROM sync_outbox WHERE item_id=?', id)!.event, event)
  }
})

test('本地 patch 带未变化上行字段仍不抬戳；之后正文修改正常抬戳和下发', t => {
  const h = makeHarness()
  t.after(() => h.db.close())
  const id = h.seed(), before = h.svc.get(id)
  h.svc.patch(id, { text: before.text, dueAt: null, note: '先改本地' })
  assert.equal(h.svc.get(id).updatedAtMs, before.updatedAtMs)
  assert.equal(countRows(h.db, 'sync_outbox'), 0)
  h.clock.tick()
  const after = h.svc.patch(id, { text: '随后改正文' }).item
  assert.ok(after.updatedAtMs > before.updatedAtMs)
  const events = buildDownlink({ db: h.db, nowMs: () => h.clock.nowMs(), caps }).envelope.events
  assert.equal(events.length, 1)
  assert.equal(events[0]!.payload.text, after.text)
  assert.equal(events[0]!.payload.updated_at_ms, after.updatedAtMs)
  assert.ok(!JSON.stringify(events).includes('先改本地'))
})

test('AI 批量优先级、撤销与再次应用：共享戳不变，保存/审计/revision 正常', t => {
  const h = makeHarness()
  t.after(() => h.db.close())
  const ids = [h.seed(), h.seed()]
  for (let n = 1; n <= 2; n++) {
    h.clock.tick()
    const origin = { opId: `local-ai-${n}`, provider: 'test', model: 'test' }
    assert.deepEqual(h.svc.batch(ids, 'priority', { priority: 'high' }, origin).done, ids)
    for (const id of ids) {
      assert.equal(h.svc.get(id).priority, 'high')
      assert.equal(h.svc.get(id).updatedAtMs, 1000)
    }
    h.clock.tick()
    assert.equal(h.svc.undoAi(origin.opId).undone, 2)
    for (const id of ids) {
      assert.equal(h.svc.get(id).priority, 'normal')
      assert.equal(h.svc.get(id).updatedAtMs, 1000)
    }
  }
  assert.equal(h.svc.revision, 6)
  assert.equal(countRows(h.db, 'sync_outbox'), 0)
})

test('本地字段恢复旧值再重做仍不抬戳；完成撤销与重做仍铸新生命周期版本', t => {
  const h = makeHarness()
  t.after(() => h.db.close())
  const id = h.seed()
  for (const note of ['修改', '', '修改']) {
    h.clock.tick()
    assert.equal(h.svc.patch(id, { note }).item.updatedAtMs, 1000)
  }
  const done = h.svc.toggleDone(id)
  h.clock.tick(-100000)
  const undone = h.svc.undoDone(id, done.undoToken!)
  assert.equal(undone.outcome, 'restored')
  assert.ok(undone.item!.statusUpdatedAtMs > done.item.statusUpdatedAtMs)
  assert.deepEqual(undone.item!.tags, [])
  const redone = h.svc.toggleDone(id).item
  assert.ok(redone.statusUpdatedAtMs > undone.item!.statusUpdatedAtMs)
})

test('最近更新从审计推导本地戳，list/get/search 与 AI 查询一致，独立于共享内容戳', t => {
  const h = makeHarness()
  t.after(() => h.db.close())
  const older = h.seed({ text: '相同标题' }), newer = h.seed({ text: '相同标题' })
  h.svc.patch(older, { priority: 'high' })
  h.clock.tick()
  h.svc.patch(newer, { note: '最近的本地修改' })
  const ms = h.clock.nowMs()
  assert.equal(h.svc.get(newer).localUpdatedAtMs, ms)
  assert.equal(h.svc.list().find(i => i.id === newer)!.localUpdatedAtMs, ms)
  assert.equal(h.svc.search({ q: '相同标题', domain: 'all', includeDone: true }).hits.find(i => i.item.id === newer)!.item.localUpdatedAtMs, ms)
  for (const keywords of [[], ['相同标题']]) {
    const items = findAskItems(h.svc, { domain: 'all', types: [], status: 'any', keywords,
      dateField: null, from: null, to: null, sort: 'updatedAtMs' }, h.clock.today())
    assert.equal(items[0]!.item.id, newer)
    const payload = askPayload(items, keywords, { title: false, steps: false, note: false, timeline: false }, h.svc, h.clock.today())
    assert.equal(payload.items[0]!.updatedAtMs, ms)
  }
  assert.equal(h.svc.get(newer).updatedAtMs, 1000)
})

test('更新的手机快照夹带本地字段时全部忽略；真正陈旧的正文和照片仍拒收', t => {
  const h = makeHarness()
  t.after(() => h.db.close())
  const id = h.seed({ type: 'SITE_ISSUE', category: '安全' })
  const local: ItemPatch = { severity: 'high', note: '本地备注', tags: ['本地'], priority: 'high',
    repeat: { kind: 'daily' }, steps }
  h.svc.patch(id, local)
  const before = h.svc.get(id), t1 = h.clock.nowMs() + 1000
  const incoming = snapshot(before, t1, { text: '手机新正文', photos: [`${before.businessDate}/原图/${id}/new.jpg`],
    severity: 'low', note: '手机夹带', tags: [], priority: 'normal', repeat_rule: null, next_steps: '[]' })
  assert.deepEqual(ingestUplink({ db: h.db, nowMs: () => h.clock.nowMs() }, incoming).malformed, [])
  const after = h.svc.get(id)
  for (const [key, value] of Object.entries(local)) assert.deepEqual(after[key as keyof Item], value)
  h.clock.tick(2000)
  h.svc.patch(id, { note: '更新的本地备注' })
  assert.deepEqual(ingestUplink({ db: h.db, nowMs: () => h.clock.nowMs() },
    snapshot(before, t1 - 1, { text: '陈旧正文', photos: [] })).malformed, [])
  assert.equal(h.svc.get(id).text, after.text)
  assert.deepEqual(h.svc.get(id).photos, after.photos)
  assert.equal(h.svc.get(id).updatedAtMs, t1)
  assert.equal(countRows(h.db, 'sync_outbox'), 0)
})

test('纯本地修改关闭临时文件库后重开仍保存，撤销清空也持久化', t => {
  const dir = mkdtempSync(join(tmpdir(), 'p144-stamp-'))
  const path = join(dir, 'items.db')
  let db = openDb(path)
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }) })
  db.exec(readFileSync(new URL('../schema/001-init.sql', import.meta.url), 'utf8'))
  const clock = new FakeClock(), ids = new SeqIds()
  let svc = new ItemService({ db, clock, ids })
  const before = svc.create({ type: 'SITE_ISSUE', text: '持久化' }).item
  const outbox = countRows(db, 'sync_outbox')
  clock.tick()
  svc.patch(before.id, { severity: 'high', note: '落盘', tags: ['保存'], steps, repeat: { kind: 'daily' } })
  db.close()
  db = openDb(path)
  svc = new ItemService({ db, clock, ids })
  const after = svc.get(before.id)
  assert.equal(after.updatedAtMs, before.updatedAtMs)
  assert.equal(after.localUpdatedAtMs, clock.nowMs())
  assert.equal(after.note, '落盘')
  assert.equal(after.severity, 'high')
  assert.deepEqual(after.tags, ['保存'])
  assert.deepEqual(after.steps, steps)
  assert.deepEqual(after.repeat, { kind: 'daily' })
  assert.equal(countRows(db, 'sync_outbox'), outbox)
  clock.tick()
  svc.patch(before.id, { note: '', tags: [], steps: [], repeat: null })
  db.close()
  db = openDb(path)
  svc = new ItemService({ db, clock, ids })
  assert.equal(svc.get(before.id).note, '')
  assert.deepEqual(svc.get(before.id).steps, [])
  assert.equal(svc.get(before.id).repeat, undefined)
  assert.equal(svc.get(before.id).updatedAtMs, before.updatedAtMs)
  assert.equal(countRows(db, 'sync_outbox'), outbox)
})

test('AI 最近更新截量与几天没动使用本地审计时间，备注不进入 AI 载荷', async t => {
  const h = makeHarness()
  t.after(() => h.db.close())
  const ids = Array.from({ length: 61 }, () => h.seed())
  const id = ids.at(-1)!
  h.svc.patch(id, { note: '仅本地的敏感备注' })
  let payload: { items: { id: string; idleDays: number }[] } | undefined
  const ai: AiGateway = {
    available: () => true,
    contentScope: () => ({ title: false, steps: false, note: false, timeline: false }),
    complete: async (_purpose, req) => {
      const raw = req.messages[0]!.content
      assert.ok(!raw.includes('敏感备注'))
      payload = JSON.parse(raw)
      return { ok: true, provider: 'test', providerId: 'test', model: 'test', ms: 0, json: { suggestions: [] } }
    },
  }
  const result = await assistQuadCheckup({ items: h.svc, ai }, { day: h.clock.today(), domain: 'all' })
  assert.ok(result.ok)
  assert.equal(payload!.items.length, 60)
  assert.equal(payload!.items[0]!.id, id)
  assert.equal(payload!.items[0]!.idleDays, 0)
  assert.equal(h.svc.get(id).updatedAtMs, 1000)
})
