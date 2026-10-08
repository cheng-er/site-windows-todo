/* P1 批次 4：安排日（setPlanDate）与归属（setDomain）
 *
 * 盯住设计决定（任务单 §3.2 / §3.4）：
 *   · 安排日就是 my_day_date，可以是未来哪天；「不安排」是正当状态
 *   · 改安排日时：提醒在原安排日那天的，挪到新日、钟点不变；
 *     提醒在别的日子的不动；清空哪天做时提醒一起取消
 *   · 安排日、提醒跟随、时间线落笔在同一个事务里——一处失败全不留
 *   · 归属 work/daily 可以切；问题一律归工程（库约束同）
 *   · 这两个 RPC 仍是 local-only：远端不许直接调用。
 *     安排日和归属在同步 v2 里各有独立版本和出箱事件。
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { businessDateTimeParts, parseReminderInstant } from '../src/domain/date.ts'
import { makeHarness, countRows } from './helpers.ts'

const DAY = '2026-09-29'
const dt = (ms: number) => new Date(ms).toISOString()
const at = (key: string, hm: string) => Date.parse(`${key}T${hm}:00+08:00`)

function env() {
  const h = makeHarness()
  h.clock.setDay(DAY)
  return h
}

interface ItemLike {
  id: string
  myDayDate?: string
  domain?: string
  remindAt?: string
  timeline: { action: string; content: string }[]
}
const itemOf = (r: unknown) => (r as { item: ItemLike }).item

/* ─────────────────────────────── 安排日 ─────────────────────────────── */

describe('items.setPlanDate：安排日是普通日期，不是开关', () => {
  it('可以安排在未来哪天，也可以改为不安排', () => {
    const h = env()
    const id = itemOf(h.rpc.dispatch('items.create', { type: 'WORK_TASK', text: '检修' })).id

    const tomorrow = itemOf(h.rpc.dispatch('items.setPlanDate', { id, date: '2026-09-30' }))
    assert.equal(tomorrow.myDayDate, '2026-09-30')
    /* 下周三也行——安排日不再有「次日自动失效」的说法 */
    const later = itemOf(h.rpc.dispatch('items.setPlanDate', { id, date: '2026-10-07' }))
    assert.equal(later.myDayDate, '2026-10-07')

    const cleared = itemOf(h.rpc.dispatch('items.setPlanDate', { id, date: null }))
    assert.equal(cleared.myDayDate, undefined)
  })

  it('排同一天是 NO_CHANGE；非法日期是 BAD_FIELD', () => {
    const h = env()
    const id = itemOf(h.rpc.dispatch('items.create', { type: 'WORK_TASK', text: 'x' })).id
    h.rpc.dispatch('items.setPlanDate', { id, date: '2026-09-30' })

    assert.throws(
      () => h.rpc.dispatch('items.setPlanDate', { id, date: '2026-09-30' }),
      (e: { code?: string }) => e.code === 'NO_CHANGE')
    /* 2026-02-30 过得了格式校验，domain 要兜住 */
    assert.throws(
      () => h.rpc.dispatch('items.setPlanDate', { id, date: '2026-02-30' }),
      (e: { code?: string }) => e.code === 'BAD_FIELD')
  })

  it('安排日变化会写时间线，方便以后查', () => {
    const h = env()
    const id = itemOf(h.rpc.dispatch('items.create', { type: 'WORK_TASK', text: 'x' })).id
    const after = itemOf(h.rpc.dispatch('items.setPlanDate', { id, date: '2026-10-01' }))
    const last = after.timeline.at(-1)!
    assert.equal(last.action, 'note')
    assert.match(last.content, /哪天做改为 2026-10-01/)
  })
})

describe('items.setPlanDate：提醒跟着安排日走', () => {
  /* 造一个带提醒的事项：安排日 DAY、提醒 DAY 15:00（绕过服务层直接落行） */
  function withReminder() {
    const h = env()
    const id = itemOf(h.rpc.dispatch('items.create', { type: 'WORK_TASK', text: '回电话' })).id
    const remindAt = dt(at(DAY, '15:00'))
    h.db.run(
      `UPDATE items SET remind_at = ?, remind_updated_at_ms = ?, my_day_date = ? WHERE id = ?`,
      remindAt, 1_700_000_000_000, DAY, id)
    return { h, id, remindAt }
  }

  it('提醒在原安排日那天的，挪到新的一天、钟点不变', () => {
    const { h, id } = withReminder()
    const moved = itemOf(h.rpc.dispatch('items.setPlanDate', { id, date: '2026-10-01' }))
    assert.equal(moved.myDayDate, '2026-10-01')
    const inst = parseReminderInstant(moved.remindAt!)
    assert.ok(inst !== null)
    const p = businessDateTimeParts(inst)
    assert.deepEqual(p, { date: '2026-10-01', hour: 15, minute: 0 })

    /* 提醒是会同步的字段——跟着挪了就要进发件箱 */
    const ev = h.db.all<{ event: string; payload: string }>(
      `SELECT event, payload FROM sync_outbox ORDER BY id`)
    const reminds = ev.filter(x => x.event === 'remind')
    assert.equal(reminds.length, 1)
    const payload = JSON.parse(reminds[0]!.payload) as { remind_at: string; remind_updated_at_ms: number }
    assert.equal(payload.remind_at, moved.remindAt)
    assert.ok(payload.remind_updated_at_ms > 1_700_000_000_000)
  })

  it('提醒在别的日子的：不动', () => {
    const { h, id } = withReminder()
    const other = dt(at('2026-10-05', '09:30'))
    h.db.run(`UPDATE items SET remind_at = ? WHERE id = ?`, other, id)
    const moved = itemOf(h.rpc.dispatch('items.setPlanDate', { id, date: '2026-10-01' }))
    assert.equal(moved.remindAt, other)
    const ev = h.db.all<{ event: string }>(`SELECT event FROM sync_outbox`)
    assert.equal(ev.filter(x => x.event === 'remind').length, 0)
  })

  it('清空哪天做，提醒一起取消', () => {
    const { h, id } = withReminder()
    const cleared = itemOf(h.rpc.dispatch('items.setPlanDate', { id, date: null }))
    assert.equal(cleared.myDayDate, undefined)
    assert.equal(cleared.remindAt, undefined)
  })

  it('挪提醒和改安排日在同一个事务：发件箱写不进，就谁也不留', () => {
    const { h, id } = withReminder()
    h.db.exec(`DROP TABLE sync_outbox`)
    assert.throws(() => h.rpc.dispatch('items.setPlanDate', { id, date: '2026-10-01' }))
    const row = h.db.get<{ my_day_date: string; remind_at: string }>(
      `SELECT my_day_date, remind_at FROM items WHERE id = ?`, id)!
    assert.equal(row.my_day_date, DAY)
    assert.equal(row.remind_at, dt(at(DAY, '15:00')))
  })
})

/* ─────────────────────────────── 归属 ─────────────────────────────── */

describe('items.setDomain：工程 / 日常', () => {
  it('待办和记录两边都能去，问题不行', () => {
    const h = env()
    const mk = (type: string) =>
      itemOf(h.rpc.dispatch('items.create', { type, text: 'x' }))
    const task = mk('WORK_TASK'), note = mk('WORK_NOTE'), issue = mk('SITE_ISSUE')
    assert.equal(task.domain, 'work')
    assert.equal(note.domain, 'work')
    assert.equal(issue.domain, 'work')

    for (const rec of [task, note]) {
      assert.equal(itemOf(h.rpc.dispatch('items.setDomain', { id: rec.id, domain: 'daily' })).domain, 'daily')
      assert.equal(itemOf(h.rpc.dispatch('items.setDomain', { id: rec.id, domain: 'work' })).domain, 'work')
    }

    assert.throws(
      () => h.rpc.dispatch('items.setDomain', { id: issue.id, domain: 'daily' }),
      (e: { code?: string; message?: string }) => e.code === 'BAD_FIELD' && /问题/.test(e.message ?? ''))
    /* 没改成：库里还是 work */
    const got = h.rpc.dispatch('items.get', { id: issue.id }) as ItemLike
    assert.equal(got.domain, 'work')
  })

  it('同一个归属再设一次是 NO_CHANGE', () => {
    const h = env()
    const id = itemOf(h.rpc.dispatch('items.create', { type: 'WORK_TASK', text: 'x' })).id
    assert.throws(
      () => h.rpc.dispatch('items.setDomain', { id, domain: 'work' }),
      (e: { code?: string }) => e.code === 'NO_CHANGE')
  })

  it('归属独立事件进入发件箱，1.1 导出仍门控', () => {
    const h = env()
    const id = itemOf(h.rpc.dispatch('items.create', { type: 'WORK_TASK', text: 'x' })).id
    const before = countRows(h.db, 'sync_outbox')
    h.rpc.dispatch('items.setDomain', { id, domain: 'daily' })
    assert.equal(countRows(h.db, 'sync_outbox'), before + 1)
  })
})

/* ─────────────────────────────── 远程边界 ─────────────────────────────── */

describe('安排日 / 归属是 local-only', () => {
  it('远端调它们一律 FORBIDDEN，参数都不用合法', () => {
    const h = env()
    for (const m of ['items.setPlanDate', 'items.setDomain']) {
      assert.throws(
        () => h.rpc.dispatch(m, {}, 'remote'),
        (e: { code?: string }) => e.code === 'FORBIDDEN')
    }
  })
})

/* ─────────────────── toggleMyDay / 批量加到今天 ─────────────────── */

describe('items.toggleMyDay：开关语义换了，提醒规则不换', () => {
  it('没安排或排在别的日子→设今天；已是今天→清空；提醒跟着走', () => {
    const h = env()
    const id = itemOf(h.rpc.dispatch('items.create', { type: 'WORK_TASK', text: 'x' })).id
    const remindAt = dt(at('2026-09-30', '15:00'))
    h.db.run(
      `UPDATE items SET remind_at = ?, remind_updated_at_ms = ?, my_day_date = ? WHERE id = ?`,
      remindAt, 1_700_000_000_000, '2026-09-30', id)

    /* 排在明天 → 点一下改到今天；提醒在原安排日那天，跟着挪、钟点不变 */
    const on = itemOf(h.rpc.dispatch('items.toggleMyDay', { id }))
    assert.equal(on.myDayDate, DAY)
    const p = businessDateTimeParts(parseReminderInstant(on.remindAt!)!)
    assert.deepEqual(p, { date: DAY, hour: 15, minute: 0 })

    /* 已是今天 → 再点清空；提醒一起取消 */
    const off = itemOf(h.rpc.dispatch('items.toggleMyDay', { id }))
    assert.equal(off.myDayDate, undefined)
    assert.equal(off.remindAt, undefined)
  })
})

describe('items.batch myDay：批量「加到今天」和 setPlanDate 同一条规则', () => {
  it('安排日设今天、提醒在原安排日的跟着挪；已在今天的算 NO_CHANGE', () => {
    const h = env()
    const id = itemOf(h.rpc.dispatch('items.create', { type: 'WORK_TASK', text: 'x' })).id
    h.db.run(
      `UPDATE items SET remind_at = ?, remind_updated_at_ms = ?, my_day_date = ? WHERE id = ?`,
      dt(at('2026-10-05', '09:00')), 1_700_000_000_000, '2026-10-05', id)
    const already = itemOf(h.rpc.dispatch('items.create', { type: 'WORK_TASK', text: 'y' })).id
    h.db.run(`UPDATE items SET my_day_date = ? WHERE id = ?`, DAY, already)

    const r = h.rpc.dispatch('items.batch', { ids: [id, already], op: 'myDay' }) as
      { done: string[]; failed: { id: string; code: string }[] }
    assert.deepEqual(r.done, [id])
    assert.deepEqual(r.failed, [{ id: already, code: 'NO_CHANGE' }])

    const after = h.rpc.dispatch('items.get', { id }) as ItemLike
    assert.equal(after.myDayDate, DAY)
    const p = businessDateTimeParts(parseReminderInstant(after.remindAt!)!)
    assert.deepEqual(p, { date: DAY, hour: 9, minute: 0 })
  })
})

/* ─────────────────────────── 同步不带它们 ─────────────────────────── */

describe('同步边界：domain / 安排日 / toggleMyDay 一个都不进下行', () => {
  it('setDomain、setPlanDate、toggleMyDay 都不产生下行事件', async () => {
    const { buildDownlink } = await import('../src/sync/export.ts')
    const { parseCapabilities } = await import('../src/sync/protocol.ts')
    const caps = parseCapabilities({
      canonical_three_types: true, canonical_three_statuses: true,
      field_presence: true, tombstones: true, downlink_ack_v1: true,
    })
    const h = env()
    const id = itemOf(h.rpc.dispatch('items.create', { type: 'WORK_TASK', text: 'x' })).id
    h.db.run('DELETE FROM sync_outbox')

    h.rpc.dispatch('items.setDomain', { id, domain: 'daily' })
    h.rpc.dispatch('items.setPlanDate', { id, date: '2026-10-01' })
    h.rpc.dispatch('items.toggleMyDay', { id })

    const { envelope } = buildDownlink({ db: h.db, nowMs: () => 1_800_000_000_000, caps })
    assert.equal(envelope.events.length, 0)
  })

  it('就算发 create，payload 里也没有 domain 和 my_day_date', async () => {
    const { buildDownlink } = await import('../src/sync/export.ts')
    const { parseCapabilities } = await import('../src/sync/protocol.ts')
    const caps = parseCapabilities({
      canonical_three_types: true, canonical_three_statuses: true,
      field_presence: true, tombstones: true, downlink_ack_v1: true,
    })
    const h = env()
    const id = itemOf(h.rpc.dispatch('items.create', { type: 'WORK_TASK', text: 'x' })).id
    h.db.run('DELETE FROM sync_outbox')
    h.db.run(`UPDATE items SET domain = 'daily', my_day_date = ? WHERE id = ?`, DAY, id)
    h.db.run("INSERT INTO sync_outbox (at_ms, event, item_id, payload) VALUES (1, 'create', ?, '{}')", id)

    const { envelope } = buildDownlink({ db: h.db, nowMs: () => 1_800_000_000_000, caps })
    assert.equal(envelope.events.length, 1)
    assert.ok(!('domain' in envelope.events[0]!.payload))
    assert.ok(!('my_day_date' in envelope.events[0]!.payload))
  })
})
