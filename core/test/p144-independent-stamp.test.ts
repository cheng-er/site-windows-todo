import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeHarness } from './helpers.ts'
import { ingestUplink } from '../src/sync/ingest.ts'
import { toJson } from '../src/service/export-file.ts'
import { buildDownlink } from '../src/sync/export.ts'
import { parseCapabilities } from '../src/sync/protocol.ts'
import { v2Harness, snapshot as v2Snapshot } from './v2-harness.ts'
import { ingestV2 } from '../src/sync/v2-ingest.ts'

const snapshot = (id: string, ms: number, extra: Record<string, unknown> = {}) => ({
  schema_version: '1.0', protocol_version: '1.1',
  capabilities: { canonical_three_types: true, canonical_three_statuses: true, field_presence: true, tombstones: true },
  items: [{ id, canonical_type: 'WORK_TASK', canonical_status: 'OPEN', text: '手机正文',
    business_date: '2026-02-01', created_at_ms: 1000, updated_at_ms: ms, status_updated_at_ms: 1000, ...extra }],
  recent_closed: [],
})

for (const op of ['截止', '提醒', '完成', '状态', '延期', '电脑重复推进', '手机重复推进'] as const) {
  for (const content of ['正文', '等戳照片'] as const) {
    test(`${op} t2 单独修改：仍接收手机 t1 ${content}`, t => {
      const h = makeHarness()
      t.after(() => h.db.close())
      const id = h.seed({ dueAt: '2026-02-03', ...(op.includes('重复') ? { repeat: '{"kind":"daily"}' } : {}) })
      const t1 = h.clock.nowMs() - 1000
      if (content === '等戳照片') ingestUplink({ db: h.db, nowMs: () => h.clock.nowMs(), today: () => h.clock.today() }, snapshot(id, t1))
      const before = h.svc.get(id)
      if (op === '截止') h.svc.patch(id, { dueAt: '2026-02-04' })
      if (op === '提醒') h.svc.patch(id, { remindAt: '2026-02-03T10:00:00+08:00' })
      if (op === '完成' || op === '电脑重复推进') h.svc.toggleDone(id)
      if (op === '状态') h.svc.setStatus(id, 'FOLLOW_UP')
      if (op === '延期') h.svc.delay(id, { trigger: 'due', toDue: '2026-02-05', reason: '其他', note: '延期说明' })
      if (op === '手机重复推进') ingestUplink({ db: h.db, nowMs: () => h.clock.nowMs(), today: () => h.clock.today() }, {
        ...snapshot(id, 1000), items: [], recent_closed: [{ id, status_updated_at_ms: t1, closed_at_ms: t1 }],
      })
      const changed = h.svc.get(id)
      const photo = `2026-02-01/原图/${id}/phone.jpg`
      const stats = ingestUplink({ db: h.db, nowMs: () => h.clock.nowMs(), today: () => h.clock.today() },
        snapshot(id, t1, { photos: [photo] }))
      assert.deepEqual(stats.malformed, [])
      assert.equal(h.svc.get(id).text, '手机正文')
      assert.deepEqual(h.svc.get(id).photos, [photo])
      assert.equal(changed.updatedAtMs, before.updatedAtMs)
      assert.equal(h.svc.get(id).dueAt, changed.dueAt)
      assert.equal(h.svc.get(id).status, changed.status)
      assert.equal(h.svc.get(id).remindAt, changed.remindAt)
      const events = buildDownlink({ db: h.db, nowMs: () => h.clock.nowMs(), caps: parseCapabilities({ canonical_three_types: true,
        canonical_three_statuses: true, field_presence: true, tombstones: true }) }).envelope.events
      assert.ok(events.length > 0)
      assert.ok(events.every(e => e.event !== 'create' && !('updated_at_ms' in e.payload)))
    })
  }
}

for (const op of ['截止', '提醒', '完成', '延期'] as const) {
  test(`v2：${op}独立修改后手机正文和照片仍被接收`, t => {
    const h = v2Harness()
    t.after(() => h.db.close())
    const id = h.seed({ dueAt: '2026-02-03' }), t1 = h.clock.nowMs() - 1000
    if (op === '截止') h.svc.patch(id, { dueAt: '2026-02-04' })
    if (op === '提醒') h.svc.patch(id, { remindAt: '2026-02-03T10:00:00+08:00' })
    if (op === '完成') h.svc.toggleDone(id)
    if (op === '延期') h.svc.delay(id, { trigger: 'due', toDue: '2026-02-05', reason: '其他', note: '延期说明' })
    const photo = `2026-02-01/原图/${id}/v2.jpg`
    const result = ingestV2({ db: h.db, nowMs: () => h.clock.nowMs(), today: () => h.clock.today() },
      v2Snapshot(`independent-${id}`, 'session-original', { items: snapshot(id, t1, { photos: [photo] }).items }))
    assert.deepEqual(result.malformed, [])
    assert.equal(h.svc.get(id).text, '手机正文')
    assert.deepEqual(h.svc.get(id).photos, [photo])
    assert.equal(h.svc.get(id).updatedAtMs, t1)
  })
}

test('DONE 列表和详情携带权威撤销令牌；JSON 保留本地时间而不导出临时令牌', t => {
  const h = makeHarness()
  t.after(() => h.db.close())
  const id = h.seed(), done = h.svc.toggleDone(id)
  const listed = h.rpc.dispatch('items.list', {}) as typeof done.item[]
  const detail = h.rpc.dispatch('items.get', { id }) as typeof done.item
  assert.deepEqual(listed[0]!.doneToken, done.undoToken)
  assert.deepEqual(detail.doneToken, done.undoToken)
  assert.ok(!done.undoToken!.itemVersion.includes(detail.text))
  const exported = JSON.parse(toJson([detail]))[0]
  assert.equal(exported.localUpdatedAtMs, detail.localUpdatedAtMs)
  assert.equal(exported.updatedAtMs, 1000)
  assert.equal('doneToken' in exported, false)
  h.svc.remove(id)
  assert.equal(h.svc.undoDone(id, done.undoToken!).outcome, 'conflict')
})

test('本地编辑后恢复原值，同毫秒审计仍使完成令牌失效', t => {
  const h = makeHarness()
  t.after(() => h.db.close())
  const id = h.seed(), done = h.svc.toggleDone(id)
  h.svc.patch(id, { note: '临时值' })
  h.svc.patch(id, { note: '' })
  assert.equal(h.svc.get(id).updatedAtMs, 1000)
  assert.equal(h.svc.undoDone(id, done.undoToken!).outcome, 'conflict')
})

for (const op of ['本地同毫秒修改', '本地时钟回拨', '截止', '提醒', '安排日', '归属', '照片等戳补传'] as const) {
  test(`完成令牌：${op}使条件撤销失效`, t => {
    const h = makeHarness()
    t.after(() => h.db.close())
    const id = h.seed(), done = h.svc.toggleDone(id)
    if (op === '本地时钟回拨') h.clock.tick(-100000)
    if (op.startsWith('本地')) h.svc.patch(id, { note: '中间修改' })
    if (op === '截止') h.svc.patch(id, { dueAt: '2026-02-04' })
    if (op === '提醒') h.svc.patch(id, { remindAt: '2026-02-03T10:00:00+08:00' })
    if (op === '安排日') h.svc.setPlanDate(id, '2026-02-04')
    if (op === '归属') h.svc.setDomain(id, 'daily')
    if (op === '照片等戳补传') ingestUplink({ db: h.db, nowMs: () => h.clock.nowMs(), today: () => h.clock.today() },
      snapshot(id, done.item.updatedAtMs, { photos: [`2026-02-01/原图/${id}/late.jpg`] }))
    assert.equal(h.svc.undoDone(id, done.undoToken!).outcome, 'conflict')
  })
}
