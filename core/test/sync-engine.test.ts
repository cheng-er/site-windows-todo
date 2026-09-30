/* 阶段 3d：WebDAV 客户端 ＋ 同步引擎 ＋ dry-run
 *
 * 对着一个**真的 HTTP 服务器**测（`fake-webdav.ts`），
 * 不是把 fetch 换掉——那样测不到超时、重试、状态码、Basic auth 这些真正容易错的地方。
 *
 * 最要紧的一组在最后：**dry-run 绝不写云盘**。
 * 那是 `00-总体规划` §八红线 1 的一部分：
 * 阶段 6 并行期两版同时对手机端写 = 数据分歧。
 */

import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { makeHarness, countRows, seqDeliveryId } from './helpers.ts'
import { startFakeDav, type FakeDav } from './fake-webdav.ts'
import { createWebdavClient, readOnlyClient, WebdavError } from '../src/sync/webdav.ts'
import { runSync, summarize, DOWNLINK_FILE, UPLINK_FILE } from '../src/sync/engine.ts'

let dav: FakeDav
before(async () => { dav = await startFakeDav() })
after(async () => { await dav.close() })

const NOW = 1_800_000_000_000
const DIR = 'sync'
// 默认沿用产品 HTTP 时限；只有专门验超时的用例才传短时限。
const client = (opts: { retries?: number; timeoutMs?: number } = {}) =>
  createWebdavClient({
    baseUrl: dav.baseUrl, user: 'u', password: 'p', dir: DIR,
    retries: opts.retries ?? 0, timeoutMs: opts.timeoutMs,
  })

const path = (name: string) => `/${DIR}/${name}`

const uplinkJson = (items: unknown[], extra: Record<string, unknown> = {}) => JSON.stringify({
  schema_version: '1.0', protocol_version: '1.1',
  capabilities: {
    canonical_three_types: true, canonical_three_statuses: true,
    field_presence: true, tombstones: true, downlink_ack_v1: true,
  },
  generated_at: '2026-08-13T12:00:00+08:00',
  items, recent_closed: [], ...extra,
})

const anItem = (o: Record<string, unknown> = {}) => ({
  id: 'sj-1', canonical_type: 'WORK_TASK', canonical_status: 'OPEN',
  text: '手机来的', business_date: '2026-08-13',
  created_at_ms: 1_700_000_000_000, updated_at_ms: 1_700_000_000_000,
  status_updated_at_ms: 1_700_000_000_000, created_by: 'sj', ...o,
})

/** 每个用例开头调。**必须连未用完的强制状态一起清**——
 *  不清的话 `failNext(n, 5)` 的剩余次数会泄漏到后面，
 *  表现为一串莫名其妙的 403，看着像产品 bug。 */
function reset(): void { dav.reset() }

describe('WebDAV 客户端', () => {
  test('GET 不存在返回 null，**不抛**', async () => {
    // 手机还没传过是正常状态，不是错误。抛的话会被当成配置错。
    reset()
    assert.equal(await client().get('没有这个.json'), null)
  })

  test('PUT 之后 GET 得回来，且带了 Basic auth', async () => {
    reset()
    const c = client()
    await c.put('a.json', '{"x":1}')
    assert.equal(await c.get('a.json'), '{"x":1}')
    assert.ok(dav.log.every(l => l.auth?.startsWith('Basic ')), '每个请求都要带认证')
  })

  test('中文文件名能过（上行.json / 下行.json）', async () => {
    reset()
    const c = client()
    await c.put(UPLINK_FILE, '{}')
    assert.equal(await c.get(UPLINK_FILE), '{}')
    assert.ok(dav.files.has(path(UPLINK_FILE)), `服务器上的路径：${[...dav.files.keys()]}`)
  })

  test('5xx 会重试', async () => {
    reset()
    dav.failNext(503, 2)
    const c = client({ retries: 2 })
    await c.put('a.json', 'x')
    assert.equal(dav.log.length, 3, '两次失败 ＋ 一次成功')
  })

  test('4xx 不重试 —— 那是我们自己的问题，重试多少次都一样', async () => {
    reset()
    dav.failNext(403, 5)
    await assert.rejects(() => client({ retries: 2 }).put('a.json', 'x'),
      (e: unknown) => { assert.ok(e instanceof WebdavError); assert.equal(e.status, 403); return true })
    assert.equal(dav.log.length, 1, '只该发一次')
  })

  test('超时会中断并报错', async () => {
    reset()
    dav.hangNext(3000)
    await assert.rejects(() => client({ retries: 0, timeoutMs: 300 }).get('a.json'),
      (e: unknown) => { assert.ok(e instanceof WebdavError); assert.equal(e.status, 0); return true })
  })
})

describe('一轮同步', () => {
  test('拉 → 摄取 → 组 → 推；无 ACK 时只保留 pending 不标 delivered', async () => {
    reset()
    const h = makeHarness()
    dav.files.set(path(UPLINK_FILE), uplinkJson([anItem()]))

    // 本地也有一笔待发
    const local = h.seed()
    h.db.run("INSERT INTO sync_outbox (at_ms, event, item_id, payload) VALUES (1,'create',?,'{}')", local)

    const r = await runSync({ db: h.db, dav: client(), nowMs: () => NOW, makeDeliveryId: seqDeliveryId() })

    assert.equal(r.outcome, 'PARTIAL', summarize(r))
    assert.equal(r.ingest?.inserted, 1, '手机那条要进库')
    assert.equal(r.pushed, true)
    assert.equal(r.downlink?.envelope.events.length, 1)
    assert.equal(
      h.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sync_outbox WHERE delivered=0')!.n, 1,
      'PUT 成功但没有手机 durable ACK 时仍未确认')
    assert.ok(dav.files.has(path(DOWNLINK_FILE)), '下行文件要写上去')
  })

  test('云盘上没有上行文件 = SKIPPED，**不是失败**', async () => {
    /* 第一次用、或手机端刚装好都会这样。报失败会让人以为配置错了。 */
    reset()
    const h = makeHarness()
    const r = await runSync({ db: h.db, dav: client(), nowMs: () => NOW, makeDeliveryId: seqDeliveryId() })
    assert.equal(r.outcome, 'SKIPPED')
    assert.equal(r.pushed, false)

    /* **提示里必须带上找过的位置。**
     *
     * 真连云盘那天栽在这儿：默认目录填的是 `/工地记录/同步`（凭印象写的），
     * 而真实路径是 `/工地记录/待办`。提示只说「手机端尚未上传」，
     * 于是排查方向整个跑偏去查手机了。
     *
     * 「文件没传」和「目录填错」处置完全不同，**提示不能长一样**。 */
    const msg = r.errors[0] ?? ''
    assert.ok(msg.includes(DIR), `提示里要有目录，实得：${msg}`)
    assert.ok(msg.includes('目录'), '要点出「目录可能填错了」这条可能性')
  })

  test('上行是半截 JSON → 硬失败，不猜不补', async () => {
    reset()
    const h = makeHarness()
    dav.files.set(path(UPLINK_FILE), '{"schema_version":"1.0","items":[')
    const r = await runSync({ db: h.db, dav: client(), nowMs: () => NOW, makeDeliveryId: seqDeliveryId() })
    assert.equal(r.outcome, 'FAILURE')
    assert.ok(r.errors[0]?.includes('合法 JSON'))
    assert.equal(countRows(h.db, 'items'), 0, '一个字都不该进库')
  })

  test('信封版本非法 → 硬失败', async () => {
    reset()
    const h = makeHarness()
    dav.files.set(path(UPLINK_FILE), JSON.stringify({ schema_version: '9.9', items: [], recent_closed: [] }))
    const r = await runSync({ db: h.db, dav: client(), nowMs: () => NOW, makeDeliveryId: seqDeliveryId() })
    assert.equal(r.outcome, 'FAILURE')
  })

  test('单条畸形 → **PARTIAL，不得报 SUCCESS**', async () => {
    /* 契约原话：「malformedCount>0 → 本轮状态为 FAILURE（部分成功），不得报 SUCCESS」。
     * 报 SUCCESS 的话用户以为都同步好了。 */
    reset()
    const h = makeHarness()
    dav.files.set(path(UPLINK_FILE), uplinkJson([
      anItem({ id: 'ok' }),
      { id: 'bad', canonical_type: '不存在', canonical_status: 'OPEN', business_date: '2026-08-13' },
    ]))
    const r = await runSync({ db: h.db, dav: client(), nowMs: () => NOW, makeDeliveryId: seqDeliveryId() })
    assert.equal(r.outcome, 'PARTIAL')
    assert.equal(r.ingest?.inserted, 1, '好的照常进')
    assert.equal(r.ingest?.malformed.length, 1)
  })

  test('推送失败 → FAILURE，且**不标 delivered**（下轮重发）', async () => {
    reset()
    const h = makeHarness()
    dav.files.set(path(UPLINK_FILE), uplinkJson([]))
    const id = h.seed()
    h.db.run("INSERT INTO sync_outbox (at_ms, event, item_id, payload) VALUES (1,'create',?,'{}')", id)

    dav.failNext(403, 5)   // GET 也会被挡，所以先放上行再让它失败
    const r = await runSync({ db: h.db, dav: client({ retries: 0 }), nowMs: () => NOW, makeDeliveryId: seqDeliveryId() })
    assert.equal(r.outcome, 'FAILURE')
    assert.equal(
      h.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sync_outbox WHERE delivered=0')!.n, 1,
      '没推成功就不该标已投递')
  })

  test('**没有事件不写下行**', async () => {
    /* 空 PUT 不是 durable ACK，也会把旧 delivery 语义混淆；R0 明确禁止。 */
    reset()
    const h = makeHarness()
    dav.files.set(path(UPLINK_FILE), uplinkJson([]))
    const r = await runSync({ db: h.db, dav: client(), nowMs: () => NOW, makeDeliveryId: seqDeliveryId() })
    assert.equal(r.downlink?.envelope.events.length, 0)
    assert.equal(r.pushed, false)
    assert.equal(dav.log.filter(l => l.method === 'PUT').length, 0)
  })

  test('能力门控挡下的事件要说出来', async () => {
    reset()
    const h = makeHarness()
    // legacy 对端：无 capabilities
    dav.files.set(path(UPLINK_FILE), JSON.stringify({
      schema_version: '1.0', items: [], recent_closed: [],
    }))
    const id = h.seed()
    h.db.run("INSERT INTO sync_outbox (at_ms, event, item_id, payload) VALUES (1,'status',?,'{}')", id)

    const r = await runSync({ db: h.db, dav: client(), nowMs: () => NOW, makeDeliveryId: seqDeliveryId() })
    assert.equal(r.outcome, 'PARTIAL')
    assert.ok(r.errors.some(e => e.includes('能力不足')),
      '「你在电脑上做的改动手机收不到」必须说出来')
  })

  test('摘要是一行人话', async () => {
    reset()
    const h = makeHarness()
    dav.files.set(path(UPLINK_FILE), uplinkJson([anItem()]))
    const r = await runSync({ db: h.db, dav: client(), nowMs: () => NOW, makeDeliveryId: seqDeliveryId() })
    const s = summarize(r)
    assert.ok(s.includes('成功') && s.includes('摄取'), s)
  })
})

describe('dry-run：**绝不写云盘**', () => {
  test('组装照做，但一个 PUT 都不发', async () => {
    /* 阶段 6 并行期要比对的正是组装结果：
     * 新版「本该写什么」与老版实际写的。所以 dry-run 不是「什么都不做」。 */
    reset()
    const h = makeHarness()
    dav.files.set(path(UPLINK_FILE), uplinkJson([anItem()]))
    const id = h.seed()
    h.db.run("INSERT INTO sync_outbox (at_ms, event, item_id, payload) VALUES (1,'create',?,'{}')", id)

    const r = await runSync({ db: h.db, dav: readOnlyClient(client()), nowMs: () => NOW, makeDeliveryId: seqDeliveryId() })

    assert.equal(r.dryRun, true)
    assert.equal(r.pushed, false)
    assert.equal(r.downlink?.envelope.events.length, 1, '**组装结果仍然完整** —— 那是要比对的东西')
    assert.equal(dav.log.filter(l => l.method === 'PUT').length, 0, '一个 PUT 都不许发')
    assert.ok(!dav.files.has(path(DOWNLINK_FILE)))
  })

  test('dry-run 不标 delivered —— 队列原样保留', async () => {
    reset()
    const h = makeHarness()
    dav.files.set(path(UPLINK_FILE), uplinkJson([]))
    const id = h.seed()
    h.db.run("INSERT INTO sync_outbox (at_ms, event, item_id, payload) VALUES (1,'create',?,'{}')", id)

    await runSync({ db: h.db, dav: readOnlyClient(client()), nowMs: () => NOW, makeDeliveryId: seqDeliveryId() })
    assert.equal(
      h.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sync_outbox WHERE delivered=0')!.n, 1)
  })

  test('**靠架构，不靠纪律**：只读客户端的 put 根本不可用', async () => {
    /* 这条单独测，因为它是红线的实现方式本身。
     * 若只是在调用点加 `if (!dryRun) put(...)`，
     * 将来任何一个新加的写入点都可能漏掉那个判断——
     * 而漏掉的后果是两版同时对手机端写，数据分歧。 */
    const ro = readOnlyClient(client())
    assert.equal(ro.writable, false)
    await assert.rejects(() => ro.put('x.json', 'y'),
      (e: unknown) => { assert.ok(e instanceof WebdavError); assert.ok(e.message.includes('dry-run')); return true })
  })

  test('dry-run 仍然会摄取 —— 阶段 6 跑的是老库副本', async () => {
    /* 「只读」指的是**不写云盘**，不是不写本地库。
     * 阶段 6 的做法是「新版跑老库副本」，摄取进副本正是要比对的一半。 */
    reset()
    const h = makeHarness()
    dav.files.set(path(UPLINK_FILE), uplinkJson([anItem()]))
    const r = await runSync({ db: h.db, dav: readOnlyClient(client()), nowMs: () => NOW, makeDeliveryId: seqDeliveryId() })
    assert.equal(r.ingest?.inserted, 1)
    assert.equal(countRows(h.db, 'items'), 1)
  })
})
