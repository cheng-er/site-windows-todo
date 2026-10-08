/* R0-b：待确认批次的可见性与人工逃生通道
 *
 * 守的是 `docs/history/p0/reliability/R0b-实施清单.md` 第三节 T4 的四组。**四组各自独立**，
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
import { readPendingDownlink, decideAbandon, abandonPendingInTx, readClosedDeliveryIds, rememberClosedDeliveryId, SYNC_LAST_ACKED_DELIVERY_V1, CLOSED_DELIVERY_RING_SIZE } from '../src/sync/pending.ts'
import { buildDownlink } from '../src/sync/export.ts'
import { parseCapabilities } from '../src/sync/protocol.ts'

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

const uplinkAcked = (acked: string) => fullUplink({ acked_delivery_id: acked })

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
    assert.equal(r.backlogTrusted, true)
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
    assert.match(long, /已重发 3 次/)   // 建库 1 轮 ＋ 上面 2 轮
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
    abandonPendingInTx(h.db, abandoned.deliveryId)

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
    assert.equal(r.backlogTrusted, true)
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

/* 批内顺序 —— 2026-08-25 独立复核（5.2）查出的死锁前提。
 *
 * 手机端 `acceptsRemoteTimeChange()` 的判据是「状态不是 DONE 才接受时间改动」，
 * 而被拒会让 `skipped > 0` → **整批永远不 ACK**。
 * 所以只要同一批里 `close` 排在 `due` 前面，同步就会从此卡死。
 *
 * `close`/`status` 共用槽位而 `due` 是独立槽位，两者同批出现是必然；
 * 原先排序只按 `at_ms`，于是「先闭环、再改截止日期」这个界面上做得出来的
 * 操作顺序直接就能触发。
 */
describe('R0 · 批内顺序：时间类事件必须排在闭环之前', () => {
  const orderOf = (h: ReturnType<typeof makeHarness>): string[] => {
    const r = buildDownlink({
      db: h.db, nowMs: () => T0, caps: parseCapabilities({
        canonical_three_types: true, canonical_three_statuses: true,
        field_presence: true, tombstones: true, downlink_ack_v1: true,
      }), deliveryId: 'pcd-order',
    })
    return r.envelope.events.map(e => (e as { event: string }).event)
  }
  const push = (h: ReturnType<typeof makeHarness>, id: string, at: number, event: string): void => {
    h.db.run(
      "INSERT INTO sync_outbox (at_ms, event, item_id, payload) VALUES (?, ?, ?, '{}')",
      at, event, id)
  }

  test('先闭环、后改截止 —— due 仍须排在 close 之前', () => {
    const h = makeHarness()
    const id = h.seed()
    push(h, id, 100, 'close')
    push(h, id, 200, 'due')
    assert.deepEqual(orderOf(h), ['due', 'close'],
      'close 先应用会把事项变 DONE，紧接着的 due 会被手机拒掉、整批永不 ACK')
  })

  test('先闭环、后改提醒 —— remind 同理', () => {
    const h = makeHarness()
    const id = h.seed()
    push(h, id, 100, 'close')
    push(h, id, 200, 'remind')
    assert.deepEqual(orderOf(h), ['remind', 'close'])
  })

  test('create 仍排最前、delete 仍排最后', () => {
    const h = makeHarness()
    const id = h.seed()
    push(h, id, 400, 'create')
    push(h, id, 300, 'due')
    push(h, id, 200, 'status')
    const order = orderOf(h)
    assert.equal(order[0], 'create', 'create 必须最前 —— 其余事件都依赖它先落地')
    assert.ok(order.indexOf('due') < order.indexOf('status'), '时间类仍要在生命周期之前')
  })
})

/* 「现在能不能放弃」 —— 2026-08-25 独立复核（5.3）查出的竞态。
 *
 * 界面上那个按钮有 disabled，但它是状态快照，而且 `window.confirm` 弹出来之后
 * 不会重判。弹窗停几十秒期间定时轮完全可能起一轮，撞上了就是：
 * 这边删掉 pending，在途那一轮 PUT 完照样把它写回去 ——
 * **表现是「按了放弃，什么也没发生」，而且没有任何提示。**
 */
describe('R0-b · 放弃并重发的并发守卫', () => {
  test('同步正在跑时必须拒绝，理由要能和「没有批次」分开', async () => {
    const { h } = await seedStuck()
    const pending = readPendingDownlink(h.db)!
    const d = decideAbandon(pending, true)
    assert.equal(d.ok, false)
    assert.equal(d.ok === false && d.reason, 'running',
      '「正在跑」不能报成「没有待确认批次」—— 那句话是假的，会让人以为问题没了')
  })

  test('没有待确认批次时理由是 none', () => {
    const d = decideAbandon(null, false)
    assert.equal(d.ok, false)
    assert.equal(d.ok === false && d.reason, 'none')
  })

  test('两个条件都满足才放行，并把 pending 带出来', async () => {
    const { h } = await seedStuck()
    const pending = readPendingDownlink(h.db)!
    const d = decideAbandon(pending, false)
    assert.equal(d.ok, true)
    assert.equal(d.ok === true && d.pending.deliveryId, pending.deliveryId)
  })

  test('没在跑但也没批次 —— 仍然拒绝，不许因为闲着就放行', () => {
    assert.equal(decideAbandon(null, false).ok, false)
  })
})

describe('F2 · 已了结 delivery_id 小环', () => {
  test('结算 D1、D2 之后收到 acked=D1 → 静默放过，summarize 不出现 PARTIAL', async () => {
    const { h } = await seedStuck()
    const d1 = readPendingDownlink(h.db)!.deliveryId
    dav.files.set(path(UPLINK_FILE), uplinkAcked(d1))
    await round(h, T0 + 60_000)

    pileUp(h, 1)
    const second = await round(h, T0 + 120_000)
    const d2 = second.pendingDeliveryId
    assert.ok(d2 && d2 !== d1)
    dav.files.set(path(UPLINK_FILE), uplinkAcked(d2))
    await round(h, T0 + 180_000)

    dav.files.set(path(UPLINK_FILE), uplinkAcked(d1))
    const stale = await round(h, T0 + 240_000)
    assert.equal(stale.outcome, 'SUCCESS')
    assert.ok(!summarize(stale).includes('部分同步完成'), summarize(stale))
    assert.ok(!stale.errors.some(e => e.includes('手机 ACK')), stale.errors.join('｜'))
  })

  test('T3 放弃 D1 之后收到 acked=D1 → 静默放过', async () => {
    const { h } = await seedStuck()
    const d1 = readPendingDownlink(h.db)!.deliveryId
    abandonPendingInTx(h.db, d1)
    dav.files.set(path(UPLINK_FILE), uplinkAcked(d1))
    const r = await round(h, T0 + 60_000)
    assert.ok(
      !r.errors.some(e => e.includes('旧或错误的手机 ACK') || e.includes('未匹配的手机 ACK')),
      r.errors.join('｜'),
    )
  })

  test('环满 8 个之后第 9 个挤掉最老的，被挤掉的再来按老逻辑报', async () => {
    dav.reset()
    const h = makeHarness()
    dav.files.set(path(UPLINK_FILE), fullUplink())
    for (let i = 1; i <= CLOSED_DELIVERY_RING_SIZE + 1; i++) {
      rememberClosedDeliveryId(h.db, `pcd-${i}`)
    }
    const ring = readClosedDeliveryIds(h.db)
    assert.deepEqual(ring, ['pcd-2', 'pcd-3', 'pcd-4', 'pcd-5', 'pcd-6', 'pcd-7', 'pcd-8', 'pcd-9'])

    const itemId = h.seed()
    h.db.run(
      "INSERT INTO sync_outbox (at_ms, event, item_id, payload) VALUES (1, 'create', ?, '{}')",
      itemId,
    )
    await round(h, T0)
    dav.files.set(path(UPLINK_FILE), uplinkAcked('pcd-1'))
    const r = await round(h, T0 + 60_000)
    assert.ok(r.errors.some(e => e.includes('手机 ACK')), '被挤掉的 id 必须按老逻辑报')
  })

  test('老的单槽位 meta 值能被读成长度 1 的环', () => {
    const h = makeHarness()
    h.db.run(
      'INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v',
      SYNC_LAST_ACKED_DELIVERY_V1, 'pcd-old-slot',
    )
    assert.deepEqual(readClosedDeliveryIds(h.db), ['pcd-old-slot'])
  })

  test('读不出来当空环，不许抛错让同步停摆', () => {
    const h = makeHarness()
    h.db.run(
      'INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v',
      SYNC_LAST_ACKED_DELIVERY_V1, 'x'.repeat(200),
    )
    assert.deepEqual(readClosedDeliveryIds(h.db), [])
  })
})

describe('F3 · 结算必须存在且未送达', () => {
  test('pending 指向的行已 delivered=1 时结算硬失败、pending 保留、其余行未标', async () => {
    dav.reset()
    const h = makeHarness()
    dav.files.set(path(UPLINK_FILE), fullUplink())
    const a = h.seed()
    const b = h.seed()
    h.db.run("INSERT INTO sync_outbox (at_ms, event, item_id, payload) VALUES (1, 'create', ?, '{}')", a)
    h.db.run("INSERT INTO sync_outbox (at_ms, event, item_id, payload) VALUES (2, 'create', ?, '{}')", b)
    await round(h, T0)
    const pending = readPendingDownlink(h.db)!
    assert.equal(pending.rowIds.length, 2)
    const [first, second] = pending.rowIds
    h.db.run('UPDATE sync_outbox SET delivered = 1 WHERE id = ?', first)
    dav.files.set(path(UPLINK_FILE), uplinkAcked(pending.deliveryId))
    const r = await round(h, T0 + 60_000)
    assert.equal(r.outcome, 'FAILURE')
    assert.match(r.errors[0] ?? '', /结算手机 ACK 失败/)
    assert.ok(readPendingDownlink(h.db), 'pending 必须保留')
    assert.equal(
      h.db.get<{ delivered: number }>('SELECT delivered FROM sync_outbox WHERE id = ?', second)!.delivered,
      0,
      '事务回滚后其余行不得被标',
    )
  })
})

describe('F4 · 积压数字在算不准时不许撒谎', () => {
  test('统计查询抛异常时 backlogTrusted === false，且出声、不进 errors', async () => {
    const { h } = await seedStuck()
    const origGet = h.db.get.bind(h.db)
    h.db.get = ((sql: string, ...params: unknown[]) => {
      if (sql.includes('COUNT(*)') && sql.includes('sync_outbox')) throw new Error('count failed')
      return origGet(sql, ...params as never[])
    }) as typeof h.db.get
    const warnings: string[] = []
    const origWarn = console.warn
    console.warn = (...args: unknown[]) => { warnings.push(args.map(String).join(' ')) }
    try {
      const r = await round(h, T0 + 60_000)
      assert.equal(r.backlogTrusted, false)
      assert.equal(r.backlogCount, 0)
      assert.ok(!r.errors.some(e => e.includes('积压') || e.includes('统计')), r.errors.join('｜'))
      assert.ok(warnings.some(w => w.includes('积压条数暂时算不准')), warnings.join('｜'))
      assert.match(summarize(r), /积压条数暂时算不准/)
      assert.doesNotMatch(summarize(r), /后面积压 \d+ 条/)
    } finally {
      console.warn = origWarn
    }
  })

  test('相减为负时 backlogTrusted === false 且 backlogCount === 0', async () => {
    const { h } = await seedStuck()
    const pending = readPendingDownlink(h.db)!
    h.db.run('DELETE FROM sync_outbox WHERE id = ?', pending.rowIds[0]!)
    const r = await round(h, T0 + 60_000)
    assert.equal(r.backlogTrusted, false)
    assert.equal(r.backlogCount, 0)
  })

  test('正常时 backlogTrusted === true 且数字正确', async () => {
    const { h } = await seedStuck()
    pileUp(h, 4)
    const r = await round(h, T0 + 60_000)
    assert.equal(r.backlogTrusted, true)
    assert.equal(r.backlogCount, 4)
  })
})
