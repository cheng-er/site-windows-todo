/* R0-b：待确认批次的可见性与人工逃生通道
 *
 * 守的是 `设计/R0b-实施清单.md` 第三节 T4 的四组。**四组各自独立**，
 * 不合并成一个大用例——合并之后前面一组挂了后面几组就不跑，
 * 而它们验的是四件不同的事。
 *
 * 时间一律由注入的 `nowMs` 控制，**没有 `Date.now()`，没有 sleep**。
 */

import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { makeHarness } from './helpers.ts'
import { startFakeDav, type FakeDav } from './fake-webdav.ts'
import {
  runSync, stuckFrom, summarize, DOWNLINK_FILE, UPLINK_FILE,
  STUCK_AGE_MS, STUCK_PUTS,
} from '../src/sync/engine.ts'
import { readPendingDownlink, clearPendingDownlink } from '../src/sync/pending.ts'

let dav: FakeDav
before(async () => { dav = await startFakeDav() })
after(async () => { await dav.close() })

const T0 = Date.parse('2026-08-25T01:00:00.000Z')
const HOUR = 3_600_000
const path = (name: string) => `/sync/${name}`

const fullUplink = (extra: Record<string, unknown> = {}) => JSON.stringify({
  schema_version: '1.0',
  protocol_version: '1.1',
  capabilities: {
    canonical_three_types: true,
    canonical_three_statuses: true,
    field_presence: true,
    tombstones: true,
    downlink_ack_v1: true,
  },
  generated_at: '2026-08-25T09:00:00.000+08:00',
  items: [],
  recent_closed: [],
  ...extra,
})

const client = () => ({
  writable: true,
  where: 'fake://sync',
  get: async (name: string) => dav.files.get(path(name)) ?? null,
  put: async (name: string, body: string) => { dav.files.set(path(name), body) },
})

/** 一轮同步。`atMs` 让调用方把时钟推到任意时刻，**不依赖真实时间**。 */
const round = (h: ReturnType<typeof makeHarness>, atMs: number) => runSync({
  db: h.db,
  dav: client(),
  nowMs: () => atMs,
  today: () => '2026-08-25',
  makeDeliveryId: () => `pcd-${atMs}`,
})

/** 建一个有 1 条待发事件的库，并跑完第一轮（此后进入等待手机 ACK）。 */
async function seedStuck(): Promise<{ h: ReturnType<typeof makeHarness>; itemId: string }> {
  dav.reset()
  const h = makeHarness()
  dav.files.set(path(UPLINK_FILE), fullUplink())
  const itemId = h.seed()
  h.db.run(
    "INSERT INTO sync_outbox (at_ms, event, item_id, payload) VALUES (1, 'create', ?, '{}')",
    itemId,
  )
  await round(h, T0)
  return { h, itemId }
}

/**
 * 再堆 n 条事件进 outbox（模拟「卡住期间用户还在改」）。
 *
 * **每条挂在各自的 item 上**，不是同一条改 n 次——同一条的同槽位事件
 * 会被 §9.3 的合并规则并成一条，那样就测不出「积压真的被带上了」。
 * 积压计数本身数的是 outbox 行，与合并无关，两个口径不要混。
 */
function pileUp(h: ReturnType<typeof makeHarness>, n: number): string[] {
  const ids: string[] = []
  for (let i = 0; i < n; i++) {
    const id = h.seed()
    h.db.run(
      "INSERT INTO sync_outbox (at_ms, event, item_id, payload) VALUES (?, 'status', ?, '{}')",
      100 + i, id,
    )
    ids.push(id)
  }
  return ids
}

describe('R0-b · T4 回归', () => {
  test('① 信封冻结：连续 50 轮无 ACK，PUT 的 body 逐字节不变', async () => {
    const { h } = await seedStuck()
    const first = dav.files.get(path(DOWNLINK_FILE))
    assert.ok(first, '第一轮必须已经 PUT 过')

    for (let i = 1; i <= 50; i++) {
      await round(h, T0 + i * 60_000)
      /* **比字符串，不比解析后的对象。**
       * 手机是按字节读这份文件的；对象相等而字节不等（键序、空白、
       * generated_at 变了）同样会让它当成新的一份。 */
      assert.equal(dav.files.get(path(DOWNLINK_FILE)), first, `第 ${i} 轮重投的信封变了`)
    }

    const pending = readPendingDownlink(h.db)
    assert.equal(pending?.successfulPuts, 51, '51 次 PUT 都该记在同一个 pending 上')
  })

  test('② 积压可见：卡住期间新增的事件一条都没进信封，但计数看得见', async () => {
    const { h } = await seedStuck()
    const frozen = dav.files.get(path(DOWNLINK_FILE))
    pileUp(h, 37)

    const r = await round(h, T0 + HOUR)

    assert.equal(r.backlogCount, 37, '37 条新事件必须计入积压')
    assert.equal(r.downlink?.envelope.events.length, 1, '冻结的信封里只能有原来那 1 条')
    assert.equal(dav.files.get(path(DOWNLINK_FILE)), frozen, '积压不得改动已冻结的信封')
    assert.equal(
      h.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sync_outbox WHERE delivered = 0')!.n,
      38,
      '38 条全部仍未送达',
    )
  })

  test('③ 摘要能区分「等一轮」和「卡很久」', async () => {
    const { h } = await seedStuck()
    const short = summarize(await round(h, T0 + 60_000))

    pileUp(h, 37)
    const long = summarize(await round(h, T0 + 500 * HOUR))

    assert.notEqual(short, long, '卡 1 分钟和卡 500 小时不能是同一行字')
    assert.match(long, /500 小时/)
    assert.match(long, /37 条/)
    assert.match(long, /重投 3 次/)   // 建库 1 轮 ＋ 上面 2 轮
  })

  test('④ 阈值跨越：两侧各断言一次，且 backlog 与报告一致', async () => {
    const { h } = await seedStuck()
    pileUp(h, 5)

    const under = await round(h, T0 + STUCK_AGE_MS - HOUR)
    assert.equal(stuckFrom(under), null, '没到 24 小时不算卡住')

    const over = await round(h, T0 + STUCK_AGE_MS + HOUR)
    const stuck = stuckFrom(over)
    assert.ok(stuck, '超过 24 小时必须判为卡住')
    assert.equal(stuck.backlog, over.backlogCount, 'stuck.backlog 必须与报告口径一致')
    assert.equal(stuck.backlog, 5)
  })

  test('④b 重投次数也能单独触发阈值（间隔被调很短时按时长判太慢）', async () => {
    const { h } = await seedStuck()
    let last = await round(h, T0)
    for (let i = 1; i <= STUCK_PUTS; i++) last = await round(h, T0 + i * 1_000)

    assert.ok(last.pendingPuts > STUCK_PUTS, '应已超过重投阈值')
    assert.ok(stuckFrom(last), '时长没到但重投次数到了，同样算卡住')
  })

  test('⑤ 逃生通道：pending 清空、事件一条不丢、下一轮换新 delivery_id 并带上积压', async () => {
    const { h } = await seedStuck()
    const abandoned = readPendingDownlink(h.db)!
    pileUp(h, 3)

    /* 逃生通道的库侧动作。调度器里的 `abandonPendingDelivery()`
     * 除了审计日志与状态广播之外，做的就是这一步。 */
    clearPendingDownlink(h.db)

    assert.equal(readPendingDownlink(h.db), null, 'pending 必须已清空')
    for (const id of abandoned.rowIds) {
      assert.equal(
        h.db.get<{ delivered: number }>('SELECT delivered FROM sync_outbox WHERE id = ?', id)!.delivered,
        0,
        `rowId ${id} 不许被标 delivered —— 放弃批次不等于事件已送达`,
      )
    }

    const next = await round(h, T0 + 100 * HOUR)
    assert.equal(next.downlink?.envelope.events.length, 4, '原批次 1 条 ＋ 积压 3 条一起重发')
    assert.notEqual(
      next.downlink?.envelope.delivery_id, abandoned.deliveryId,
      '重发必须换新 delivery_id，否则手机会按已应用去重而直接跳过',
    )
  })

  test('⑥ 没有 pending 时三个字段都是 0，stuck 为 null', async () => {
    dav.reset()
    const h = makeHarness()
    dav.files.set(path(UPLINK_FILE), fullUplink())

    const r = await round(h, T0)

    assert.equal(r.pendingDeliveryId, null)
    assert.equal(r.pendingAgeMs, 0)
    assert.equal(r.pendingPuts, 0)
    assert.equal(r.backlogCount, 0)
    assert.equal(stuckFrom(r), null)
  })
})

/* 稳态下的重复 ACK —— 2026-08-25 在写复核简报时实测发现的 R0 缺陷。
 *
 * 协议规定手机在收到新 delivery 之前，**每一份上行都重复携带最近一次 ACK**
 * （`03-同步协议` §3.2）。桌面结算后清了 pending，那个重复的 ACK 就无处可认，
 * 原先会被判成「未匹配的 ACK」→ 整轮 PARTIAL。
 *
 * 后果不是多一行日志：**真正开始同步之后每一轮都报「部分成功」**，
 * 而摘要里看不到任何原因。几天之后没人会再看那个状态。
 */
describe('R0 · 重复的 ACK 是常态，不许判成异常', () => {
  const uplinkAcked = (acked: string) => JSON.stringify({
    schema_version: '1.0',
    protocol_version: '1.1',
    capabilities: {
      canonical_three_types: true, canonical_three_statuses: true,
      field_presence: true, tombstones: true, downlink_ack_v1: true,
    },
    generated_at: '2026-08-25T09:00:00.000+08:00',
    items: [], recent_closed: [],
    acked_delivery_id: acked,
  })

  test('结算之后手机继续带同一个 ACK，每一轮都必须是 SUCCESS', async () => {
    const { h } = await seedStuck()
    const deliveryId = readPendingDownlink(h.db)!.deliveryId

    dav.files.set(path(UPLINK_FILE), uplinkAcked(deliveryId))
    const settle = await round(h, T0 + 60_000)
    assert.equal(settle.acknowledgedDeliveryId, deliveryId, '这一轮该结算')

    /* 手机不会停止携带它 —— 直到收到新的 delivery 为止。 */
    for (let i = 2; i <= 5; i++) {
      const r = await round(h, T0 + i * 60_000)
      assert.equal(r.outcome, 'SUCCESS', `第 ${i} 轮重复 ACK 不该判成 ${r.outcome}`)
      assert.deepEqual(r.errors, [], `第 ${i} 轮不该留下诊断：${r.errors.join('｜')}`)
    }
  })

  test('桌面已建新批次、手机还带着旧 ACK 时同样不算异常', async () => {
    const { h } = await seedStuck()
    const first = readPendingDownlink(h.db)!.deliveryId

    dav.files.set(path(UPLINK_FILE), uplinkAcked(first))
    await round(h, T0 + 60_000)                       // 结算掉第一批

    /* 新事件 → 桌面会建第二批并 PUT；但手机这一刻还没拉到，
       上行里带的仍是第一批的 id。 */
    pileUp(h, 1)
    const second = await round(h, T0 + 120_000)
    assert.ok(second.pendingDeliveryId && second.pendingDeliveryId !== first, '该建出第二批')
    assert.equal(second.outcome, 'PARTIAL', '刚 PUT 完等 ACK，本来就是 PARTIAL')
    assert.ok(
      !second.errors.some(e => e.includes('旧或错误的手机 ACK')),
      `旧 ACK 不该被当成错误：${second.errors.join('｜')}`,
    )
  })

  test('真正认不出来的 ACK 仍然要报', async () => {
    const { h } = await seedStuck()
    dav.files.set(path(UPLINK_FILE), uplinkAcked('pcd-从来没发过这个'))
    const r = await round(h, T0 + 60_000)
    assert.ok(
      r.errors.some(e => e.includes('手机 ACK')),
      '陌生 ACK 必须留下诊断，不能跟着一起静默',
    )
  })
})
