/* P1 批次 4 阶段 B：延期（items.delay）
 *
 * 盯住设计决定（任务单 §3.5 / §5.1）：
 *   · 触发只有两种：改安排日超截止（trigger='plan'）、截止日往后改/清空（'due'）
 *   · 说明纪律：选了快捷选项（非「其他」）可以不写正文；没选或选「其他」必须写
 *   · 一个事务落四样：新截止日、（plan 支路）新安排日和跟随提醒、
 *     timeline 一条 delay、edit_log 照常写且与延期记录共用 batch_id
 *   · 手机看不到延期记录：local-only，同步不带它走；due 本身照常进发件箱
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { businessDateTimeParts, parseReminderInstant } from '../src/domain/date.ts'
import { makeHarness } from './helpers.ts'

const DAY = '2026-09-29'
const DUE = '2026-09-28'
const dt = (ms: number) => new Date(ms).toISOString()
const at = (key: string, hm: string) => Date.parse(`${key}T${hm}:00+08:00`)

interface Tl { id: string; action: string; content: string; event_id: string }
interface ItemLike {
  id: string
  dueAt?: string
  myDayDate?: string
  remindAt?: string
  timeline: Tl[]
}
const itemOf = (r: unknown) => (r as { item: ItemLike }).item
const get = (h: ReturnType<typeof makeHarness>, id: string) =>
  h.rpc.dispatch('items.get', { id }) as ItemLike

function env() {
  const h = makeHarness()
  h.clock.setDay(DAY)
  return h
}
/** 造一件「昨天到期、有提醒」的待办 */
function late(h: ReturnType<typeof makeHarness>) {
  const id = itemOf(h.rpc.dispatch('items.create', { type: 'WORK_TASK', text: '三级教育记录' })).id
  h.db.run(
    `UPDATE items SET due_at = ?, due_updated_at_ms = 1, my_day_date = ?, remind_at = ?, remind_updated_at_ms = 1 WHERE id = ?`,
    DUE, DUE, dt(at(DUE, '15:00')), id)
  return id
}
const delayRows = (h: ReturnType<typeof makeHarness>, id: string) =>
  h.db.all<{ event_id: string }>(`SELECT event_id FROM timeline WHERE item_id = ? AND action = 'delay'`, id)
const batchOf = (h: ReturnType<typeof makeHarness>, id: string, field: string) =>
  h.db.get<{ batch_id: string }>(`SELECT batch_id FROM edit_log WHERE item_id = ? AND field = ?`, id, field)
/* edit_log 存的是领域字段名（camelCase） */
const DUE_FIELD = 'dueAt'

/* ─────────────────────────── 触发与拒绝 ─────────────────────────── */

describe('items.delay：什么情况才算延期', () => {
  it('plan 支路：安排日没超截止日不算延期；due 支路：截止日提前、不变也不算', () => {
    const h = env()
    const id = late(h)
    const base = { toDue: '2026-10-01', planDate: '2026-09-30', reason: '等材料', note: '' }
    assert.throws(
      () => h.rpc.dispatch('items.delay', { id, trigger: 'plan', ...base, planDate: DUE }),
      (e: { code?: string }) => e.code === 'BAD_FIELD')
    assert.throws(
      () => h.rpc.dispatch('items.delay', { id, trigger: 'due', toDue: '2026-09-27', reason: '等材料', note: '' }),
      (e: { code?: string }) => e.code === 'BAD_FIELD')
    assert.throws(
      () => h.rpc.dispatch('items.delay', { id, trigger: 'due', toDue: DUE, reason: '等材料', note: '' }),
      (e: { code?: string }) => e.code === 'BAD_FIELD')
  })

  it('没有截止日谈不上延期；记录没有截止日；已闭环的不再延', () => {
    const h = env()
    const plain = itemOf(h.rpc.dispatch('items.create', { type: 'WORK_TASK', text: 'x' })).id
    const note = itemOf(h.rpc.dispatch('items.create', { type: 'WORK_NOTE', text: 'n' })).id
    const done = itemOf(h.rpc.dispatch('items.create', { type: 'WORK_TASK', text: 'd' })).id
    h.rpc.dispatch('items.setStatus', { id: done, status: 'DONE' })
    h.db.run(`UPDATE items SET due_at = ? WHERE id = ?`, DUE, done)

    for (const [id, msg] of [[plain, /没有截止日/], [note, /记录/], [done, /闭环/]] as const)
      assert.throws(
        () => h.rpc.dispatch('items.delay', { id, trigger: 'due', toDue: '2026-10-01', reason: '等材料', note: '' }),
        (e: { code?: string; message?: string }) => e.code === 'BAD_FIELD' && (msg as RegExp).test(e.message ?? ''))
  })

  it('说明纪律：选了具体原因可以不写正文；选「其他」或不选必须写', () => {
    const h = env()
    const id = late(h)
    for (const reason of ['其他', null])
      assert.throws(
        () => h.rpc.dispatch('items.delay', { id, trigger: 'due', toDue: '2026-10-01', reason, note: '  ' }),
        (e: { code?: string }) => e.code === 'BAD_FIELD')
    /* 快捷原因 + 空正文 → 通过 */
    const ok = itemOf(h.rpc.dispatch('items.delay', { id, trigger: 'due', toDue: '2026-10-01', reason: '等材料', note: '' }))
    assert.equal(ok.dueAt, '2026-10-01')
  })
})

/* ─────────────────────────── 落库结果 ─────────────────────────── */

describe('items.delay：一个事务落四样', () => {
  it('due 支路：新截止日 + delay 时间线 + edit_log，记录内容与字段一致', () => {
    const h = env()
    const id = late(h)
    const after = itemOf(h.rpc.dispatch('items.delay', {
      id, trigger: 'due', toDue: '2026-10-02', reason: '等别人回复', note: '等监理确认',
    }))
    assert.equal(after.dueAt, '2026-10-02')
    /* due 支路不动安排日和提醒 */
    assert.equal(after.myDayDate, DUE)
    assert.equal(after.remindAt, dt(at(DUE, '15:00')))

    const t = after.timeline.at(-1)!
    assert.equal(t.action, 'delay')
    const c = JSON.parse(t.content) as Record<string, unknown>
    assert.deepEqual(c, {
      fromDue: DUE, toDue: '2026-10-02', reason: '等别人回复', note: '等监理确认', trigger: 'due',
    })
    /* edit_log 里 dueAt 照常写，且和延期记录同一个 batch_id */
    const b = batchOf(h, id, DUE_FIELD)
    assert.ok(b)
    assert.equal(delayRows(h, id)[0]!.event_id, b.batch_id)
  })

  it('清空截止日也算延期：toDue 落 null、记录留痕', () => {
    const h = env()
    const id = late(h)
    const after = itemOf(h.rpc.dispatch('items.delay', {
      id, trigger: 'due', toDue: null, reason: null, note: '不用赶了',
    }))
    assert.equal(after.dueAt, undefined)
    const c = JSON.parse(after.timeline.at(-1)!.content) as Record<string, unknown>
    assert.equal(c.toDue, null)
    assert.equal(c.note, '不用赶了')
  })

  it('plan 支路：安排日、截止日一起改；原安排日上的提醒跟着挪', () => {
    const h = env()
    const id = late(h)
    h.db.run('DELETE FROM sync_outbox')   // 清掉 create 事件，只看延期的增量
    const after = itemOf(h.rpc.dispatch('items.delay', {
      id, trigger: 'plan', toDue: '2026-10-01', planDate: '2026-09-30', reason: '天气', note: '',
    }))
    assert.equal(after.myDayDate, '2026-09-30')
    assert.equal(after.dueAt, '2026-10-01')
    const p = businessDateTimeParts(parseReminderInstant(after.remindAt!)!)
    assert.deepEqual(p, { date: '2026-09-30', hour: 15, minute: 0 })
    /* 提醒挪了要进发件箱；due 也进 */
    const events = h.db.all<{ event: string }>(`SELECT event FROM sync_outbox ORDER BY id`).map(r => r.event)
    assert.deepEqual(events, ['due', 'my_day', 'remind'])
  })

  it('plan 支路：新截止日不能早于新安排日', () => {
    const h = env()
    const id = late(h)
    assert.throws(
      () => h.rpc.dispatch('items.delay', {
        id, trigger: 'plan', toDue: '2026-09-29', planDate: '2026-09-30', reason: '天气', note: '',
      }),
      (e: { code?: string; message?: string }) => e.code === 'BAD_FIELD' && /早于/.test(e.message ?? ''))
  })

  it('事务性：发件箱写不进，截止日、安排日、记录全都不留', () => {
    const h = env()
    const id = late(h)
    h.db.exec(`DROP TABLE sync_outbox`)
    assert.throws(() => h.rpc.dispatch('items.delay', {
      id, trigger: 'plan', toDue: '2026-10-01', planDate: '2026-09-30', reason: '天气', note: '',
    }))
    const after = get(h, id)
    assert.equal(after.dueAt, DUE)
    assert.equal(after.myDayDate, DUE)
    assert.equal(after.timeline.filter(t => t.action === 'delay').length, 0)
  })
})

/* ─────────────────────────── 边界 ─────────────────────────── */

describe('items.delay：local-only', () => {
  it('远端不许调；延期记录不进同步下行', async () => {
    const h = env()
    assert.throws(
      () => h.rpc.dispatch('items.delay', { id: 'x', trigger: 'due', toDue: null, reason: null, note: 'x' }, 'remote'),
      (e: { code?: string }) => e.code === 'FORBIDDEN')
    assert.throws(
      () => h.rpc.dispatch('items.delays', {}, 'remote'),
      (e: { code?: string }) => e.code === 'FORBIDDEN')

    const { buildDownlink } = await import('../src/sync/export.ts')
    const { parseCapabilities } = await import('../src/sync/protocol.ts')
    const caps = parseCapabilities({
      canonical_three_types: true, canonical_three_statuses: true,
      field_presence: true, tombstones: true, downlink_ack_v1: true,
    })
    const id = late(h)
    h.db.run('DELETE FROM sync_outbox')
    h.rpc.dispatch('items.delay', { id, trigger: 'due', toDue: '2026-10-01', reason: '等材料', note: '' })
    const { envelope } = buildDownlink({ db: h.db, nowMs: () => 1_800_000_000_000, caps })
    /* 只有 due 字段的常规同步，没有「延期」这个东西本身 */
    assert.equal(envelope.events.length, 1)
    assert.equal(envelope.events[0]!.event, 'due')
    assert.ok(!JSON.stringify(envelope).includes('"trigger"'))
  })

  it('items.delays 把本地延期记录读出来（给详情页和统计页用）', () => {
    const h = env()
    const id = late(h)
    h.rpc.dispatch('items.delay', { id, trigger: 'due', toDue: '2026-10-01', reason: '天气', note: '暴雨' })
    const list = h.rpc.dispatch('items.delays', {}) as { itemId: string; content: string }[]
    assert.equal(list.length, 1)
    assert.equal(list[0]!.itemId, id)
    assert.equal((JSON.parse(list[0]!.content) as { reason: string }).reason, '天气')
  })
})
