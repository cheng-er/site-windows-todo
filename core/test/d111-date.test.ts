import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { makeHarness } from './helpers.ts'
import { buildDownlink } from '../src/sync/export.ts'
import { ingestUplink } from '../src/sync/ingest.ts'
import { parseCapabilities } from '../src/sync/protocol.ts'
import type { ExportResult } from '../src/service/export-file.ts'

const DAY = '2026-10-02'
const REMINDER = '2026-10-02T06:00:00.000Z'
const caps = parseCapabilities({ canonical_three_types: true, canonical_three_statuses: true,
  field_presence: true, tombstones: true, downlink_ack_v1: true })

function planned() {
  const h = makeHarness()
  const id = h.seed({ myDayDate: DAY, dueAt: '2026-10-09' })
  h.svc.patch(id, { remindAt: REMINDER })
  h.db.run('DELETE FROM sync_outbox')
  return { h, id }
}

describe('d111 S1 核心取消提醒与数据边界', () => {
  it('S1 清空哪天做的提醒清空事件可导出并按字段版本合并到对端', () => {
    const { h, id } = planned()
    const peer = makeHarness()
    try {
      h.svc.setPlanDate(id, null)
      const { envelope } = buildDownlink({ db: h.db, nowMs: () => h.clock.nowMs(), caps })
      assert.equal(envelope.events.length, 1)
      const event = envelope.events[0]!
      assert.equal(event.event, 'remind')
      assert.equal(event.payload['remind_at'], '')
      assert.ok(Number(event.payload['remind_updated_at_ms']) > h.clock.nowMs())
      assert.ok(!('my_day_date' in event.payload))
      // 在内存库用真实接收端摄取规则验证清空；不连接任何同步服务。
      const base = { id: 'peer-item', canonical_type: 'WORK_TASK', canonical_status: 'OPEN',
        text: '对端事项', business_date: DAY, created_by: 'sj', created_at_ms: 1,
        updated_at_ms: 1, status_updated_at_ms: 1, remind_at: REMINDER,
        remind_updated_at_ms: h.clock.nowMs() }
      const uplink = (item: object) => ({ schema_version: '1.0', protocol_version: '1.1',
        capabilities: { field_presence: true, canonical_three_types: true, canonical_three_statuses: true },
        generated_at: DAY + 'T10:00:00+08:00', items: [item], recent_closed: [] })
      const deps = { db: peer.db, nowMs: () => h.clock.nowMs() + 1000 }
      assert.equal(ingestUplink(deps, uplink(base)).malformed.length, 0)
      const merged = ingestUplink(deps, uplink({ ...base, ...event.payload }))
      assert.equal(merged.malformed.length, 0)
      assert.equal(peer.svc.get('peer-item').remindAt, undefined)
      assert.equal(peer.svc.get('peer-item').text, base.text)
      // 反例：旧版本带值再次到达不能恢复已取消的提醒。
      ingestUplink(deps, uplink(base))
      assert.equal(peer.svc.get('peer-item').remindAt, undefined)
    } finally { peer.db.close(); h.db.close() }
  })

  it('S1 / A1 真实导出 RPC 清空后不残留提醒和计划，截止保留，JSON 时间线维持空数组', () => {
    const { h, id } = planned()
    try {
      const build = (format: 'csv' | 'markdown' | 'json') => h.rpc.dispatch('export.build', { format, today: DAY }) as ExportResult
      const before = JSON.parse(build('json').content)[0]
      assert.equal(before.myDayDate, DAY)
      assert.equal(before.remindAt, REMINDER)
      h.svc.setPlanDate(id, null)
      assert.ok(h.svc.get(id).timeline.length > 0)
      for (const format of ['csv', 'markdown', 'json'] as const) {
        const result = build(format)
        assert.ok(result.content.includes('2026-10-09'))
      }
      const json = JSON.parse(build('json').content)
      assert.equal(json[0].myDayDate, null)
      assert.equal(json[0].remindAt, undefined)
      assert.equal(json[0].dueAt, '2026-10-09')
      assert.deepEqual(json[0].timeline, [])
      assert.ok(build('markdown').content.includes('哪天做 未安排'))
      const csv = build('csv').content.split('\r\n')[1]!.split(',')
      assert.equal(csv[6], '')
      assert.equal(csv[16], '')
    } finally { h.db.close() }
  })

  it('S1 取消提醒写入失败时事务撤销，哪天做与提醒一起回来', () => {
    const { h, id } = planned()
    try {
      h.db.exec("CREATE TRIGGER reject_remind BEFORE INSERT ON sync_outbox WHEN NEW.event = 'remind' BEGIN SELECT RAISE(ABORT, 'test failure'); END")
      const before = h.svc.get(id)
      assert.throws(() => h.svc.setPlanDate(id, null), /test failure/)
      assert.deepEqual(h.svc.get(id), before)
    } finally { h.db.close() }
  })

  it('S1 反例：清空无提醒计划不产生提醒事件；移动计划保留异日提醒', () => {
    const h = makeHarness()
    try {
      const id = h.seed({ myDayDate: DAY })
      h.svc.setPlanDate(id, null)
      assert.deepEqual(h.db.all<{ event: string }>('SELECT event FROM sync_outbox ORDER BY id').map(r => r.event), ['my_day'])
      h.svc.patch(id, { remindAt: REMINDER })
      h.svc.setPlanDate(id, '2026-10-05')
      assert.equal(h.svc.get(id).remindAt, REMINDER)
    } finally { h.db.close() }
  })

  it('S1 孤立提醒的哪天做已经为空，明确清空仍取消提醒；再清空报 NO_CHANGE', () => {
    const { h, id } = planned()
    try {
      h.db.run('UPDATE items SET my_day_date = NULL WHERE id = ?', id)
      assert.equal(h.svc.setPlanDate(id, null).item.remindAt, undefined)
      assert.throws(() => h.svc.setPlanDate(id, null), (e: { code?: string }) => e.code === 'NO_CHANGE')
    } finally { h.db.close() }
  })

  it('S1 清空哪天做也取消异日例外提醒，截止不变且两字段审计属于同一批次', () => {
    const { h, id } = planned()
    try {
      h.svc.patch(id, { remindAt: '2026-10-05T06:00:00.000Z' })
      const cleared = h.svc.setPlanDate(id, null).item
      assert.equal(cleared.myDayDate, undefined)
      assert.equal(cleared.remindAt, undefined)
      assert.equal(cleared.dueAt, '2026-10-09')
      const rows = h.db.all<{ field: string; batch_id: string }>(
        "SELECT field, batch_id FROM edit_log WHERE item_id = ? AND batch_id = (SELECT batch_id FROM edit_log WHERE item_id = ? ORDER BY id DESC LIMIT 1)", id, id)
      assert.ok(rows.some(r => r.field === 'myDayDate'))
      assert.ok(rows.some(r => r.field === 'remindAt'))
      assert.equal(new Set(rows.map(r => r.batch_id)).size, 1)
    } finally { h.db.close() }
  })
})

describe('d111 S3 延期来源', () => {
  it('S3 新调用不能产生 plan 延期，拒绝时不改计划、提醒、截止及时间线', () => {
    const { h, id } = planned()
    try {
      const before = h.svc.get(id)
      assert.throws(() => h.rpc.dispatch('items.delay', { id, trigger: 'plan',
        toDue: '2026-10-12', planDate: '2026-10-10', reason: '天气', note: '' }),
      (e: { code?: string }) => e.code === 'BAD_FIELD')
      assert.deepEqual(h.svc.get(id), before)
      assert.equal(h.svc.delays().length, 0)
    } finally { h.db.close() }
  })

  it('S3 反例：旧 plan 延期记录仍可从 items.get 与 items.delays 原样读取', () => {
    const { h, id } = planned()
    try {
      const content = JSON.stringify({ fromDue: '2026-09-28', toDue: '2026-10-09',
        reason: '天气', note: '暴雨停工', trigger: 'plan' })
      h.db.run("INSERT INTO timeline (item_id, at_ms, action, content, event_id) VALUES (?, ?, 'delay', ?, 'legacy-plan')", id, h.clock.nowMs(), content)
      assert.deepEqual(h.rpc.dispatch('items.get', { id }, 'remote'), h.svc.get(id))
      assert.equal(h.svc.get(id).timeline.at(-1)!.content, content)
      assert.deepEqual(h.rpc.dispatch('items.delays', {}), [{ itemId: id, atMs: h.clock.nowMs(), content }])
      const exported = h.rpc.dispatch('export.build', { format: 'json', today: DAY }) as ExportResult
      assert.deepEqual(JSON.parse(exported.content)[0].timeline, [])
      assert.equal(h.svc.delay(id, { trigger: 'due', toDue: '2026-10-12', reason: '等材料', note: '' }).item.myDayDate, DAY)
      assert.equal(h.svc.delays().length, 2)
    } finally { h.db.close() }
  })
})
