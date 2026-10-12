/* 阶段 3c：下行导出
 *
 * 两块重点：
 *   · **线格式与金标对得上**（legacy 投影 ＋ canonical 两套、ISO ＋ ms 两份、空值是 "" 和 0）
 *   · **事件合并**——阶段 2 留下的待解问题，规则在 export.ts 的注释里
 */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { makeHarness } from './helpers.ts'
import { buildDownlink } from '../src/sync/export.ts'
import { parseCapabilities } from '../src/sync/protocol.ts'

const NOW = 1_800_000_000_000
const FULL = parseCapabilities({
  canonical_three_types: true, canonical_three_statuses: true,
  field_presence: true, tombstones: true, downlink_ack_v1: true,
})
const LEGACY = parseCapabilities(null)

const deps = (h: ReturnType<typeof makeHarness>, caps = FULL) =>
  ({ db: h.db, nowMs: () => NOW, caps })

const goldenDownlink = JSON.parse(readFileSync(
  fileURLToPath(new URL('./fixtures/下行-全事件.json', import.meta.url)), 'utf8')) as
  { events: { event: string; payload: Record<string, unknown> }[] }

describe('线格式与金标同构', () => {
  test('信封字段齐全', () => {
    const h = makeHarness()
    const { envelope } = buildDownlink(deps(h))
    assert.equal(envelope.schema_version, '1.0')
    assert.equal(envelope.protocol_version, '1.1')
    assert.deepEqual(Object.keys(envelope.capabilities).sort(),
      ['canonical_three_statuses', 'canonical_three_types', 'downlink_ack_v1', 'field_presence', 'tombstones'])
    assert.ok(envelope.generated_at.includes('+08:00'), 'generated_at 要带时区')
  })

  test('dry-run delivery_id 不含 generated_at，重复输入产生稳定 hash', () => {
    const h = makeHarness()
    const id = h.seed({ type: 'WORK_TASK', text: '稳定 ID' })
    h.db.run("INSERT INTO sync_outbox (at_ms, event, item_id, payload) VALUES (1, 'create', ?, '{}')", id)
    const first = buildDownlink({ ...deps(h), nowMs: () => NOW }).envelope.delivery_id
    const second = buildDownlink({ ...deps(h), nowMs: () => NOW + 86_400_000 }).envelope.delivery_id
    assert.equal(first, second)
  })

  test('create 的 payload 键集合与金标一致', () => {
    /* 少一个键，手机那边可能就读不到某个字段而不报错——
     * 那种「少了但不报错」最难查，所以逐键比。 */
    const h = makeHarness()
    const id = h.seed({ type: 'WORK_TASK', text: '导出测试' })
    h.db.run("INSERT INTO sync_outbox (at_ms, event, item_id, payload) VALUES (1, 'create', ?, '{}')", id)

    const { envelope } = buildDownlink(deps(h))
    const mine = Object.keys(envelope.events[0]!.payload).sort()
    const golden = Object.keys(goldenDownlink.events.find(e => e.event === 'create')!.payload).sort()
    assert.deepEqual(mine, golden, `键集合不一致\n我的: ${mine}\n金标: ${golden}`)
  })

  for (const ev of ['due', 'remind', 'status', 'close', 'delete'] as const) {
    test(`${ev} 的 payload 键集合与金标一致`, () => {
      const h = makeHarness()
      const id = h.seed({ dueAt: '2026-09-01' })
      h.db.run('UPDATE items SET due_updated_at_ms=1, remind_at=?, remind_updated_at_ms=1, closed_at_ms=1, result=? WHERE id=?',
        '2026-09-01T08:00:00+08:00', '结果', id)
      const payload = ev === 'delete'
        ? JSON.stringify({ deleted_at_ms: 123, origin: 'pc', last_known_type: 'WORK_TASK' })
        : '{}'
      h.db.run('INSERT INTO sync_outbox (at_ms, event, item_id, payload) VALUES (1, ?, ?, ?)', ev, id, payload)

      const { envelope } = buildDownlink(deps(h))
      const mine = Object.keys(envelope.events[0]!.payload).sort()
      const golden = Object.keys(goldenDownlink.events.find(e => e.event === ev)!.payload).sort()
      assert.deepEqual(mine, golden, `${ev} 键集合不一致\n我的: ${mine}\n金标: ${golden}`)
    })
  }

  test('legacy 投影与 canonical 两套都发', () => {
    const h = makeHarness()
    const id = h.seed({ type: 'SITE_ISSUE', status: 'FOLLOW_UP', category: '安全' })
    h.db.run("INSERT INTO sync_outbox (at_ms, event, item_id, payload) VALUES (1, 'create', ?, '{}')", id)
    const p = buildDownlink(deps(h)).envelope.events[0]!.payload
    assert.equal(p['item_type'], 'issue')
    assert.equal(p['canonical_type'], 'SITE_ISSUE')
    assert.equal(p['status'], '跟进中')
    assert.equal(p['canonical_status'], 'FOLLOW_UP')
  })

  test('空值是 "" 和 0/null，不是 undefined', () => {
    const h = makeHarness()
    const id = h.seed()   // 没有 due / remind
    h.db.run("INSERT INTO sync_outbox (at_ms, event, item_id, payload) VALUES (1, 'create', ?, '{}')", id)
    const p = buildDownlink(deps(h)).envelope.events[0]!.payload
    assert.equal(p['due_at'], '')
    assert.equal(p['due_at_ms'], null)
    assert.equal(p['due_updated_at_ms'], 0)
    assert.equal(p['category'], '', '待办没有分类，发空串不是 null')
  })

  test('每个时间戳都有 ISO ＋ ms 两份', () => {
    const h = makeHarness()
    const id = h.seed({ dueAt: '2026-09-01' })
    h.db.run('UPDATE items SET due_updated_at_ms = 1786586400000 WHERE id = ?', id)
    h.db.run("INSERT INTO sync_outbox (at_ms, event, item_id, payload) VALUES (1, 'due', ?, '{}')", id)
    const p = buildDownlink(deps(h)).envelope.events[0]!.payload
    /* 三位毫秒是和老 C# 版对齐的（`.fffzzz`），理由见 `isoOf` 的注释。 */
    assert.equal(p['due_at'], '2026-09-01T00:00:00.000+08:00')
    assert.equal(typeof p['due_at_ms'], 'number')
    assert.equal(p['due_updated_at'], '2026-08-13T10:00:00.000+08:00')
    assert.equal(p['due_updated_at_ms'], 1786586400000)
  })
})

describe('事件合并（阶段 2 留下的待解问题）', () => {
  const push = (h: ReturnType<typeof makeHarness>, id: string, ev: string, atMs: number, payload = '{}') =>
    h.db.run('INSERT INTO sync_outbox (at_ms, event, item_id, payload) VALUES (?,?,?,?)', atMs, ev, id, payload)

  test('delete 一票通吃', () => {
    /* 一条已经删了，前面的 create/due 全无意义，
     * 发过去只会让手机先建再删，中间还闪一下。 */
    const h = makeHarness()
    const id = h.seed()
    push(h, id, 'create', 1); push(h, id, 'due', 2)
    push(h, id, 'delete', 3, JSON.stringify({ deleted_at_ms: 3, last_known_type: 'WORK_TASK' }))
    h.db.run('DELETE FROM items WHERE id = ?', id)

    const r = buildDownlink(deps(h))
    assert.equal(r.envelope.events.length, 1)
    assert.equal(r.envelope.events[0]!.event, 'delete')
    assert.equal(r.mergedRowIds.length, 2, '被合并掉的行交给 engine 在 pending 事务中结算')
  })

  test('同种事件只留最后一条', () => {
    const h = makeHarness()
    const id = h.seed({ dueAt: '2026-09-03' })
    h.db.run('UPDATE items SET due_updated_at_ms = 3 WHERE id = ?', id)
    push(h, id, 'due', 1); push(h, id, 'due', 2); push(h, id, 'due', 3)

    const r = buildDownlink(deps(h))
    assert.equal(r.envelope.events.length, 1, '连改三次截止，手机只需知道最终值')
    assert.equal(r.mergedRowIds.length, 2)
  })

  test('close 与 status 互斥，留最后发生的', () => {
    /* 「先 close 再撤销成 OPEN」是合法的，那时该发 status 而不是 close。 */
    const h = makeHarness()
    const id = h.seed()
    push(h, id, 'close', 1); push(h, id, 'status', 2)
    const r = buildDownlink(deps(h))
    assert.equal(r.envelope.events.length, 1)
    assert.equal(r.envelope.events[0]!.event, 'status')
  })

  test('create 保留，且排最前', () => {
    // 手机那边可能还没有这条，其余事件都依赖它先落地
    const h = makeHarness()
    const id = h.seed({ dueAt: '2026-09-01' })
    h.db.run('UPDATE items SET due_updated_at_ms = 2 WHERE id = ?', id)
    push(h, id, 'due', 2); push(h, id, 'create', 1)
    const r = buildDownlink(deps(h))
    assert.deepEqual(r.envelope.events.map(e => e.event), ['create', 'due'])
  })

  test('不同事项互不影响', () => {
    const h = makeHarness()
    const a = h.seed(), b = h.seed()
    push(h, a, 'create', 1); push(h, a, 'create', 2)
    push(h, b, 'create', 3)
    const r = buildDownlink(deps(h))
    assert.equal(r.envelope.events.length, 2)
    assert.equal(r.mergedRowIds.length, 1)
  })

  test('行已经不在了而事件不是 delete → 当已合并处理', () => {
    // 否则它会永远堆在 outbox 里，每轮捞出来又发不掉
    const h = makeHarness()
    const id = h.seed()
    push(h, id, 'create', 1)
    h.db.run('DELETE FROM items WHERE id = ?', id)
    const r = buildDownlink(deps(h))
    assert.equal(r.envelope.events.length, 0)
    assert.equal(r.mergedRowIds.length, 1)
  })
})

describe('能力门控（契约 03「仍然门控的」）', () => {
  test('status 需要 canonical_three_statuses', () => {
    const h = makeHarness()
    const id = h.seed()
    h.db.run("INSERT INTO sync_outbox (at_ms, event, item_id, payload) VALUES (1, 'status', ?, '{}')", id)
    const r = buildDownlink(deps(h, LEGACY))
    assert.equal(r.envelope.events.length, 0)
    assert.equal(r.gated.length, 1)
    assert.ok(r.gated[0]!.why.includes('canonical_three_statuses'))
  })

  test('delete 需要 tombstones', () => {
    const h = makeHarness()
    h.db.run("INSERT INTO sync_outbox (at_ms, event, item_id, payload) VALUES (1, 'delete', 'x', '{}')")
    const r = buildDownlink(deps(h, LEGACY))
    assert.equal(r.gated.length, 1)
  })

  test('**终态 create / close 对任何对端都能发**（CR-099 取消了原闸门）', () => {
    const h = makeHarness()
    const id = h.seed({ status: 'DONE' })
    h.db.run("INSERT INTO sync_outbox (at_ms, event, item_id, payload) VALUES (1, 'create', ?, '{}')", id)
    h.db.run("INSERT INTO sync_outbox (at_ms, event, item_id, payload) VALUES (2, 'close', ?, '{}')", id)
    const r = buildDownlink(deps(h, LEGACY))
    assert.equal(r.gated.length, 0, 'legacy 对端也该收得到')
    assert.equal(r.envelope.events.length, 2)
  })
})

describe('pending 前的只读组装', () => {
  test('组装不修改 delivered，结算由 durable ACK 流程负责', () => {
    /* 组装完就标的话，写云盘失败会让这批事件永远丢掉。 */
    const h = makeHarness()
    const id = h.seed()
    h.db.run("INSERT INTO sync_outbox (at_ms, event, item_id, payload) VALUES (1, 'create', ?, '{}')", id)

    const r = buildDownlink(deps(h))
    assert.equal(h.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sync_outbox WHERE delivered = 0')!.n, 1,
      '组装之后仍应是未投递')

    assert.equal(r.rowIds.length, 1)
  })

  test('在没有 pending/ACK 结算时再次组装仍保留同一事件', () => {
    const h = makeHarness()
    const id = h.seed()
    h.db.run("INSERT INTO sync_outbox (at_ms, event, item_id, payload) VALUES (1, 'create', ?, '{}')", id)
    const r1 = buildDownlink(deps(h))
    const r2 = buildDownlink(deps(h))
    assert.equal(r2.envelope.events.length, 1)
    assert.equal(r2.envelope.delivery_id, r1.envelope.delivery_id)
  })
})

describe('截止的时刻由我们定，不是契约规定的', () => {
  test('YYYY-MM-DD → 当日 00:00 +08:00', () => {
    /* 库里存业务日，线上要 ISO 日期时间。几点钟契约没规定，
     * 我们定 00:00：与界面「今天」分组的逾期口径一致。
     * **换 APK 时两端要一起确认这条。**
     *
     * 毫秒固定三位（`.000`）—— 那个不是我们定的，是跟老 C# 版对齐：
     * 老库里 `due_updated_at` 存的就是 `…T22:55:20.000+08:00`。 */
    const h = makeHarness()
    const id = h.seed({ dueAt: '2026-09-01' })
    h.db.run('UPDATE items SET due_updated_at_ms = 1 WHERE id = ?', id)
    h.db.run("INSERT INTO sync_outbox (at_ms, event, item_id, payload) VALUES (1, 'due', ?, '{}')", id)
    const p = buildDownlink(deps(h)).envelope.events[0]!.payload
    assert.equal(p['due_at'], '2026-09-01T00:00:00.000+08:00')
    assert.equal(p['due_at_ms'], Date.parse('2026-09-01T00:00:00+08:00'))
  })
})

describe('F5 · deleted_at_ms 不许把 0 发出去', () => {
  test('payload 缺 deleted_at_ms 时回退到 outbox.at_ms，并进 errors', () => {
    const h = makeHarness()
    const id = h.seed()
    const atMs = 1_777_000_000_000
    h.db.run(
      "INSERT INTO sync_outbox (at_ms, event, item_id, payload) VALUES (?, 'delete', ?, '{}')",
      atMs, id,
    )
    const r = buildDownlink(deps(h))
    const p = r.envelope.events[0]!.payload
    assert.equal(p['deleted_at_ms'], atMs)
    assert.ok((p['deleted_at_ms'] as number) > 0)
    assert.ok(
      r.errors.some(e => e.includes('deleted_at_ms') && e.includes(String(id))),
      r.errors.join('｜'),
    )
  })
})

describe('1.4.5 · 本机时区换成太平洋，下行线上字节不变', () => {
  test('create / due / remind / close 同一份数据在东八区与太平洋组装出的信封逐字节相同', () => {
    const prior = process.env.TZ ?? 'Asia/Shanghai'
    try {
      const h = makeHarness()
      const ids = ['create', 'due', 'remind', 'close'].map(() => h.seed({ dueAt: '2026-11-01' }))
      for (const [i, ev] of ['create', 'due', 'remind', 'close'].entries()) {
        h.db.run('UPDATE items SET due_updated_at_ms=?, remind_at=?, remind_updated_at_ms=?, closed_at_ms=?, result=? WHERE id=?',
          1_793_500_000_123, '2026-11-01T01:30:00.000Z', 1_793_500_000_456, 1_793_500_000_789, '结果', ids[i]!)
        h.db.run('INSERT INTO sync_outbox (at_ms, event, item_id, payload) VALUES (1, ?, ?, ?)', ev, ids[i]!, '{}')
      }
      process.env.TZ = 'Asia/Shanghai'
      const beijing = JSON.stringify(buildDownlink(deps(h)).envelope)
      process.env.TZ = 'America/Los_Angeles'
      const pacific = buildDownlink(deps(h)).envelope
      assert.equal(JSON.stringify(pacific), beijing)
      // 截止日仍按北京午夜编码；时间戳仍带 +08:00
      const due = pacific.events.find(e => e.event === 'due')!.payload
      assert.equal(due['due_at'], '2026-11-01T00:00:00.000+08:00')
      assert.equal(due['due_at_ms'], Date.parse('2026-11-01T00:00:00+08:00'))
      assert.ok(pacific.generated_at.endsWith('+08:00'), pacific.generated_at)
    } finally {
      process.env.TZ = prior
    }
  })
})
