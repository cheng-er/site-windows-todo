import { testTempDir as mkdtempSync } from './temp-dir-node.ts'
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
import { v2Harness, snapshot, compatible } from './v2-harness.ts'
import { readSession, ownCapabilities, canonical, FORCE_LEGACY_KEY, basicV2, saveSession } from '../src/sync/v2-protocol.ts'
import { parseUplink } from '../src/sync/protocol.ts'
import { ingestUplink } from '../src/sync/ingest.ts'
import { readPendingDownlink } from '../src/sync/pending.ts'
import { configureForceLegacy, visibleV2, storeV2Pending, revokeSession } from '../src/sync/v2-storage.ts'
import { openDb } from '../src/db.ts'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const v2RetryItem=(id:string)=>({id,canonical_type:'WORK_TASK',canonical_status:'OPEN',business_date:'2026-10-01',text:'不重复',domain:'daily',domain_updated_at_ms:1790812800000,domain_updated_by:'sj'})

describe('P4-2 v2 运行时状态机与故障注入（内存假远端）', () => {
  test('H1 协议端到端：电脑强制 1.1、假手机仍发 v2，退闸后双方收敛且业务/新字段/原批不丢', async () => {
    // 手机运行时不在本仓；假端只按契约解码控制/事件，业务落库使用生产摄取器。
    const pc=v2Harness(), phone=makeHarness()
    try {
      saveSession(phone.db,readSession(pc.db))
      const local=pc.svc.create({type:'WORK_TASK',text:'电脑未确认的内容'}).item
      pc.svc.setDomain(local.id,'daily');pc.svc.setPlanDate(local.id,'2026-10-08')
      const remote=phone.seed({id:'phone-kept',text:'手机原文',myDayDate:'2026-10-09'})
      phone.db.run("UPDATE items SET my_day_asserted=1,my_day_updated_at_ms=1790812800000,my_day_updated_by='sj' WHERE id=?",remote)
      const phoneRecord={...anItem({id:remote,text:'手机原文'}),my_day_date:'2026-10-09',my_day_updated_at_ms:1790812800000,my_day_updated_by:'sj'}
      pc.setRaw(snapshot('phone-before-force','session-original',{items:[phoneRecord]}))
      await pc.run()
      const original=readPendingDownlink(pc.db)!, beforeRetreat=canonical(pc.db.all('SELECT * FROM items ORDER BY id'))
      configureForceLegacy(pc.db,true)
      pc.setRaw(snapshot('phone-still-v2','session-original',{items:[{...phoneRecord,text:'旧会话不应摄取'}],acked_delivery_id:original.deliveryId,
        delivery_receipt:{delivery_id:original.deliveryId,sync_session_id:'session-original',results:original.envelope.events.map((e,i)=>({event_index:i,event_id:e.event_id,item_id:e.item_id,event:e.event,outcome:'APPLIED'}))}}))
      const retreat=await pc.run(), control=JSON.parse(pc.puts.at(-1)!)
      assert.notEqual(retreat.outcome,'FAILURE',retreat.errors.join('；'))
      assert.equal(retreat.pushed,true);assert.equal(control.schema_version,'1.0');assert.equal(control.protocol_version,'1.1')
      assert.equal(control.capabilities.item_pool_v2,false);assert.deepEqual(control.events,[])
      assert.equal(control.delivery_id,undefined);assert.equal(control.uplink_receipt,undefined)
      assert.equal(canonical(pc.db.all('SELECT * FROM items ORDER BY id')),beforeRetreat)
      assert.equal(pc.db.get<{settled:number}>('SELECT settled FROM sync_v2_deliveries WHERE delivery_id=?',original.deliveryId)?.settled,0)
      // 成功解码兼容控制后，假手机按 §2.2/8.2 撤销旧会话；不凭网络异常回退。
      parseUplink({...control,items:[],recent_closed:[]})
      assert.equal(basicV2(control.capabilities),false)
      revokeSession(phone.db,'PEER_CAPABILITY_WITHDRAWN')
      const legacyPhone={...phoneRecord};delete (legacyPhone as Partial<typeof phoneRecord>).my_day_date
      delete (legacyPhone as Partial<typeof phoneRecord>).my_day_updated_at_ms;delete (legacyPhone as Partial<typeof phoneRecord>).my_day_updated_by
      pc.setRaw(compatible({capabilities:ownCapabilities(true),items:[legacyPhone]}))
      const resumed=await pc.run(), projected=readPendingDownlink(pc.db)!
      assert.notEqual(resumed.outcome,'FAILURE',resumed.errors.join('；'));assert.equal(projected.version,1)
      const down=JSON.parse(pc.puts.at(-1)!)
      assert.equal(down.schema_version,'1.0');assert.ok(down.events.some((e:{event:string})=>e.event==='create'))
      const received=ingestUplink({db:phone.db,nowMs:()=>NOW,today:()=> '2026-10-01'},compatible({items:down.events.filter((e:{event:string})=>e.event==='create').map((e:{payload:unknown})=>({...e.payload as object,id:local.id}))}))
      assert.equal(received.inserted,1)
      pc.setRaw(compatible({capabilities:ownCapabilities(true),items:[legacyPhone],acked_delivery_id:projected.deliveryId}))
      const ack=await pc.run()
      assert.equal(ack.acknowledgedDeliveryId,projected.deliveryId);assert.equal(readPendingDownlink(pc.db),null)
      assert.equal(readSession(pc.db).state,'INACTIVE');assert.equal(readSession(phone.db).state,'INACTIVE')
      assert.equal(ack.downlink?.envelope.protocol_version,'1.1')
      assert.equal(pc.svc.get(remote).text,'手机原文');assert.equal(phone.svc.get(local.id).text,'电脑未确认的内容')
      assert.equal(pc.svc.get(local.id).domain,'daily');assert.equal(pc.svc.get(local.id).myDayDate,'2026-10-08')
      assert.equal(pc.svc.get(remote).myDayDate,'2026-10-09');assert.equal(phone.svc.get(remote).myDayDate,'2026-10-09')
      assert.deepEqual(JSON.parse(pc.db.get<{pending:string}>('SELECT pending FROM sync_v2_paused WHERE delivery_id=?',original.deliveryId)!.pending),original)
      for(const id of original.rowIds)assert.equal(pc.db.get<{delivered:number}>('SELECT delivered FROM sync_outbox WHERE id=?',id)?.delivered,0)
    } finally {pc.db.close();phone.db.close()}
  })
  test('M2 1.1 下待确认批后可发积压与新字段门控分别计数；激活后新字段进入可发积压',async()=>{
    const h=v2Harness(false)
    try {
      configureForceLegacy(h.db,true);h.setRaw(compatible({capabilities:ownCapabilities(true)}))
      const id=h.svc.create({type:'WORK_TASK',text:'原批'}).item.id
      await h.run()
      h.svc.setDomain(id,'daily');h.svc.setPlanDate(id,'2026-10-08')
      h.svc.create({type:'WORK_TASK',text:'真积压'})
      const old=await h.run()
      assert.equal(old.backlogCount,1);assert.equal(old.gatedCount,2)
      assert.match(summarize(old),/另有 2 条改动受门控/)
      const outbox=canonical(h.db.all('SELECT * FROM sync_outbox'))
      configureForceLegacy(h.db,false)
      saveSession(h.db,{state:'ACTIVE',offerId:'session-test',offered:['domain_v1','my_day_date_v1'],features:['domain_v1','my_day_date_v1'],revoked:[]})
      h.failGet(new Error('只检查统计，不处理上行'))
      const active=await h.run()
      assert.equal(active.backlogCount,3);assert.equal(active.gatedCount,0)
      assert.equal(canonical(h.db.all('SELECT * FROM sync_outbox')),outbox)
    } finally {h.db.close()}
  })
  test('H1 回退 PUT 失败后仍重试退闸；在途 1.1 投影不得被空控制覆盖或旧 v2 ACK 结算',async()=>{
    const h=v2Harness()
    try {
      h.svc.create({type:'WORK_TASK',text:'待恢复'});await h.run()
      const original=readPendingDownlink(h.db)!
      configureForceLegacy(h.db,true);h.failPut(new Error('退闸网络失败'))
      assert.equal((await h.run()).outcome,'FAILURE')
      assert.equal(visibleV2(h.db).pausedCount,1)
      h.failPut(null);const retried=await h.run()
      assert.equal(retried.pushed,true);assert.notEqual(retried.outcome,'FAILURE')
      assert.equal(retried.downlink?.envelope.capabilities.item_pool_v2,false)
      h.setRaw(compatible({capabilities:ownCapabilities(true)}));await h.run()
      const copy=readPendingDownlink(h.db)!
      assert.equal(copy.version,1)
      h.setRaw(snapshot('stale-peer','session-original',{acked_delivery_id:copy.deliveryId}))
      const stale=await h.run()
      assert.notEqual(stale.outcome,'FAILURE');assert.equal(stale.acknowledgedDeliveryId,null)
      assert.deepEqual(JSON.parse(h.puts.at(-1)!),copy.envelope)
      assert.equal(readPendingDownlink(h.db)?.deliveryId,copy.deliveryId)
      for(const id of original.rowIds)assert.equal(h.db.get<{delivered:number}>('SELECT delivered FROM sync_outbox WHERE id=?',id)?.delivered,0)
    } finally {h.db.close()}
  })
  test('H1 强制开关覆盖注入的能力；dry-run 仅预览退闸，不 PUT 或摄取旧会话',async()=>{
    const h=v2Harness()
    try {
      configureForceLegacy(h.db,true)
      const beforePreview=canonical(['items','meta','sync_outbox','sync_v2_snapshots'].map(t=>h.db.all(`SELECT * FROM ${t}`)))
      const r=await runSync({db:h.db,dav:{...h.dav,writable:false},protocolV2:true,localCapabilities:ownCapabilities(),
        nowMs:()=>NOW,today:()=> '2026-10-01',makeDeliveryId:seqDeliveryId('dry-forced')})
      assert.equal(r.outcome,'SUCCESS');assert.equal(r.pushed,false);assert.equal(h.puts.length,0)
      assert.equal(r.downlink?.envelope.capabilities.item_pool_v2,false)
      assert.equal(canonical(['items','meta','sync_outbox','sync_v2_snapshots'].map(t=>h.db.all(`SELECT * FROM ${t}`))),beforePreview)
    } finally {h.db.close()}
  })
  test('M2 统计查询失败不伪报可信零，也不改业务同步结果',async()=>{
    const h=v2Harness()
    try {
      const proxy={...h.db,all<T>(sql:string,...args:Parameters<typeof h.db.all> extends [string,...infer P]?P:never):T[] {
        if(sql.includes('FROM sync_outbox o LEFT JOIN'))throw new Error('注入统计失败')
        return h.db.all<T>(sql,...args)
      }}
      const r=await runSync({db:proxy,dav:h.dav,protocolV2:true,nowMs:()=>NOW,today:()=> '2026-10-01',makeDeliveryId:seqDeliveryId('stats')})
      assert.equal(r.outcome,'SUCCESS');assert.equal(r.backlogTrusted,false);assert.equal(r.gatedCount,undefined)
    } finally {h.db.close()}
  })
  test('无上行/无事件也 PUT OFFER；ACCEPT 同 ID 激活；首份 v2 上行之前不发业务', async () => {
    const h=v2Harness(false)
    const offer=await h.run()
    assert.equal(offer.pushed,true)
    const offerId=offer.downlink!.envelope.v2_offer!.offer_id
    assert.deepEqual(offer.downlink!.envelope.events,[])
    assert.equal(readSession(h.db).state,'OFFER_SAVED')
    h.setRaw(compatible({v2_accept:{offer_id:offerId,features:['domain_v1','my_day_date_v1']}}))
    const accept=await h.run()
    assert.equal(accept.downlink?.envelope.sync_session_id,offerId)
    assert.equal(readSession(h.db).state,'ACTIVE_WAIT_UPLINK')
    assert.deepEqual(accept.downlink?.envelope.events,[])
    h.svc.create({type:'WORK_TASK',text:'激活之前待发'})
    assert.equal(readPendingDownlink(h.db),null)
    h.setRaw(snapshot('first-v2',offerId))
    const active=await h.run()
    assert.equal(readSession(h.db).state,'ACTIVE')
    assert.equal(active.downlink?.envelope.schema_version,'2.0')
    assert.ok(active.downlink?.envelope.events.some(e=>e.event==='create'))
    h.db.close()
  })
  for(const fault of ['网络失败','半截 JSON','信封畸形'] as const) test(`S1-26 ${fault}不当作能力撤回，会话/pending/字段保持`,async()=>{
    const h=v2Harness()
    h.svc.create({type:'WORK_TASK',text:'保留'})
    await h.run()
    const beforeFault=canonical({session:readSession(h.db),pending:readPendingDownlink(h.db),rows:h.db.all('SELECT * FROM items'),outbox:h.db.all('SELECT * FROM sync_outbox')})
    const count=h.puts.length
    if(fault==='网络失败')h.failGet(new Error('离线'))
    else if(fault==='半截 JSON')h.setRaw('{"schema_version":"1.0","items":[')
    else h.setRaw(compatible({items:'坏数组',capabilities:null}))
    const r=await h.run()
    assert.equal(r.outcome,'FAILURE')
    assert.equal(h.puts.length,count)
    assert.equal(canonical({session:readSession(h.db),pending:readPendingDownlink(h.db),rows:h.db.all('SELECT * FROM items'),outbox:h.db.all('SELECT * FROM sync_outbox')}),beforeFault)
    h.db.close()
  })
  test('PUT 失败持久保留原批；重启式重跑逐字重投相同 event_id/payload',async()=>{
    const h=v2Harness();h.svc.create({type:'WORK_TASK',text:'一次'})
    h.failPut(new Error('网络失败'))
    assert.equal((await h.run()).outcome,'FAILURE')
    const p=readPendingDownlink(h.db)!
    h.svc.patch(h.svc.list()[0]!.id,{text:'以后再发'})
    h.failPut(null);await h.run()
    assert.deepEqual(JSON.parse(h.puts.at(-1)!),p.envelope)
    assert.equal(readPendingDownlink(h.db)?.deliveryId,p.deliveryId)
    h.db.close()
  })
  test('S1-03 强制 1.1 开关重开库仍有效，不宣告 v2，暂停事件和值保留',async()=>{
    const dir=mkdtempSync(join(tmpdir(),'p4-force-')),testPath=join(dir,'test.db')
    const initial=openDb(testPath)
    try {
      initial.exec(readFileSync(new URL('../schema/001-init.sql',import.meta.url),'utf8'))
      configureForceLegacy(initial,true)
    } finally { initial.close() }
    const db=openDb(testPath)
    try {
      assert.equal(db.get<{v:string}>('SELECT v FROM meta WHERE k=?',FORCE_LEGACY_KEY)?.v,'true')
      const puts:string[]=[]
      const r=await runSync({db,dav:{writable:true,where:'内存',get:async()=>JSON.stringify(compatible()),put:async(_n,b)=>{puts.push(b)}},protocolV2:true,nowMs:()=>NOW,today:()=> '2026-10-01',makeDeliveryId:seqDeliveryId('forced')})
      assert.equal(r.downlink?.envelope.schema_version,'1.0')
      assert.equal(r.downlink?.envelope.capabilities.item_pool_v2,false)
      assert.equal(r.downlink?.envelope.v2_offer,undefined)
    } finally { db.close() }
  })
  test('回退暂停 v2 批，裸旧 ACK 不能标送达；恢复换会话/delivery，原事件内容不变',async()=>{
    const h=v2Harness();h.svc.create({type:'WORK_TASK',text:'重放'})
    await h.run();const original=readPendingDownlink(h.db)!
    h.setRaw(compatible({capabilities:{...ownCapabilities(),item_pool_v2:false},acked_delivery_id:original.deliveryId}))
    const fallback=await h.run()
    assert.equal(fallback.protocolState,'INACTIVE')
    assert.ok(visibleV2(h.db).pausedCount)
    for(const id of original.rowIds)assert.equal(h.db.get<{delivered:number}>('SELECT delivered FROM sync_outbox WHERE id=?',id)?.delivered,0)
    h.setRaw(compatible());await h.run()
    const next=readSession(h.db)
    assert.notEqual(next.offerId,original.envelope.sync_session_id)
    h.setRaw(compatible({v2_accept:{offer_id:next.offerId,features:next.offered}}));await h.run()
    // 若原批有可投影旧事件，先按旧 ACK 结算副本。
    const projected=readPendingDownlink(h.db)
    if(projected?.version===1){h.setRaw(compatible({acked_delivery_id:projected.deliveryId,v2_accept:{offer_id:next.offerId,features:next.offered}}));await h.run()}
    h.setRaw(snapshot('restored',readSession(h.db).offerId!));await h.run()
    const resumed=readPendingDownlink(h.db)!
    assert.notEqual(resumed.deliveryId,original.deliveryId)
    assert.deepEqual(resumed.envelope.events,original.envelope.events)
    for(const id of original.rowIds)assert.equal(h.db.get<{delivered:number}>('SELECT delivered FROM sync_outbox WHERE id=?',id)?.delivered,0)
    h.db.close()
  })
  test('特性撤回须重新协商交集，不能在原会话修改 features',async()=>{
    const h=v2Harness();const old=readSession(h.db).offerId
    h.setRaw(compatible({capabilities:{...ownCapabilities(),my_day_date_v1:false}}))
    await h.run();assert.equal(readSession(h.db).state,'INACTIVE')
    await h.run();const next=readSession(h.db)
    assert.notEqual(next.offerId,old)
    h.setRaw(compatible({capabilities:{...ownCapabilities(),my_day_date_v1:false},v2_accept:{offer_id:next.offerId,features:['domain_v1']}}))
    const r=await h.run()
    assert.deepEqual(r.downlink?.envelope.features,['domain_v1'])
    h.db.close()
  })
  test('S1-21 第二条数据库故障保留首条账本，不结算 ACK；重试只提交尚未完成条目',async()=>{
    const h=v2Harness();const a=h.seed({id:'a'}),b=h.seed({id:'b'})
    h.setRaw(snapshot('db-retry','session-original',{items:[v2RetryItem(a),v2RetryItem(b)]}))
    let failed=true
    const proxy={...h.db,run(sql:string,...args:Parameters<typeof h.db.run> extends [string,...infer P]?P:never){if(failed&&sql.startsWith('UPDATE items SET domain=')&&args.at(-1)==='b')throw new Error('注入写失败');return h.db.run(sql,...args)}}
    const run=()=>runSync({db:proxy,dav:h.dav,protocolV2:true,nowMs:()=>NOW,today:()=> '2026-10-01',makeDeliveryId:seqDeliveryId('retry')})
    const first=await run();assert.equal(first.outcome,'PARTIAL')
    assert.equal(h.svc.get(a).domain,'daily');assert.equal(h.svc.get(b).domain,'work')
    assert.equal(h.db.all('SELECT * FROM sync_v2_entries').length,1)
    assert.equal(first.acknowledgedDeliveryId,null)
    failed=false;const second=await run()
    assert.notEqual(second.outcome,'FAILURE',second.errors.join(','))
    assert.equal(h.svc.get(b).domain,'daily')
    assert.equal(h.db.all('SELECT * FROM sync_v2_entries').length,2)
    h.db.close()
  })
  test('完整逐条回执结算原批；任何身份/outcome/reason 错误均保留 pending',async()=>{
    const h=v2Harness();h.svc.create({type:'WORK_TASK',text:'回执'})
    await h.run();const p=readPendingDownlink(h.db)!
    const good={delivery_id:p.deliveryId,sync_session_id:p.envelope.sync_session_id,results:p.envelope.events.map((e,i)=>({event_index:i,event_id:e.event_id,item_id:e.item_id,event:e.event,outcome:'APPLIED'}))}
    for(const fault of [ {...good,results:[]}, {...good,sync_session_id:'wrong'}, {...good,results:good.results.map(r=>({...r,outcome:'NEW_OUTCOME'}))},
      {...good,results:good.results.map(r=>({...r,outcome:'REJECTED',reason:'UNKNOWN_REASON'}))}, {...good,results:good.results.map(r=>({...r,event_id:'wrong'}))},
      {...good,results:good.results.map(r=>({...r,field_results:{domain:'APPLIED'}}))},
      {...good,results:good.results.map(r=>({...r,field_results:[{field:'domain',outcome:'REJECTED',reason:'UNKNOWN_REASON'}]}))},
      {...good,results:good.results.map(r=>({...r,conflict_resolved:'true'}))} ]) {
      h.setRaw(snapshot('snapshot-original','session-original',{acked_delivery_id:p.deliveryId,delivery_receipt:fault}))
      const r=await h.run();assert.equal(r.outcome,'PARTIAL');assert.ok(readPendingDownlink(h.db))
      for(const id of p.rowIds)assert.equal(h.db.get<{delivered:number}>('SELECT delivered FROM sync_outbox WHERE id=?',id)?.delivered,0)
    }
    h.setRaw(snapshot('snapshot-original','session-original',{acked_delivery_id:p.deliveryId,delivery_receipt:good}))
    const r=await h.run();assert.equal(r.acknowledgedDeliveryId,p.deliveryId)
    assert.equal(readPendingDownlink(h.db),null)
    assert.equal(h.db.get<{settled:number}>('SELECT settled FROM sync_v2_deliveries WHERE delivery_id=?',p.deliveryId)?.settled,1)
    h.db.close()
  })
  test('回执事务中途异常全部回滚，拒绝证据与 delivered 一起提交',async()=>{
    const h=v2Harness();h.svc.create({type:'WORK_TASK',text:'原子'});await h.run()
    const p=readPendingDownlink(h.db)!
    const receipt={delivery_id:p.deliveryId,sync_session_id:p.envelope.sync_session_id,results:p.envelope.events.map((e,i)=>({event_index:i,event_id:e.event_id,item_id:e.item_id,event:e.event,outcome:'REJECTED',reason:'VERSION_COLLISION'}))}
    h.setRaw(snapshot('snapshot-original','session-original',{acked_delivery_id:p.deliveryId,delivery_receipt:receipt}))
    const proxy={...h.db,run(sql:string,...args:any[]){if(sql.startsWith('UPDATE sync_outbox SET delivered=1'))throw new Error('注入结算失败');return h.db.run(sql,...args)}}
    const r=await runSync({db:proxy,dav:h.dav,protocolV2:true,nowMs:()=>NOW,today:()=> '2026-10-01',makeDeliveryId:seqDeliveryId('atomic')})
    assert.equal(r.outcome,'FAILURE');assert.ok(readPendingDownlink(h.db));assert.equal(visibleV2(h.db).rejections.length,0)
    h.db.close()
  })
  test('稳定 event_id 复用换内容预检整批拒绝，合法兄弟也不保存',()=>{
    const h=v2Harness();h.svc.create({type:'WORK_TASK',text:'身份'});const id=h.svc.list()[0]!.id
    const row=Number(h.db.all<{id:number}>('SELECT id FROM sync_outbox')[0]!.id)
    const p={version:2 as const,deliveryId:'collision',rowIds:[row],createdAtMs:NOW,successfulPuts:0,lastPutAtMs:0,envelope:{schema_version:'2.0',protocol_version:'2.0',capabilities:ownCapabilities(),generated_at:'x',delivery_id:'collision',sync_session_id:'session-original',features:['domain_v1','my_day_date_v1'] as const,
      events:[{event_id:'same',event:'domain' as const,item_id:id,payload:{domain:'daily'}},{event_id:'same',event:'domain' as const,item_id:id,payload:{domain:'work'}}]}}
    assert.throws(()=>storeV2Pending(h.db,p as any),/EVENT_ID_COLLISION/)
    assert.equal(h.db.all('SELECT * FROM sync_v2_events').length,0)
    assert.equal(readPendingDownlink(h.db),null)
    h.db.close()
  })
  test('同 snapshot_id 换内容，即使附完整 ACK 也整文件失败，所有账本/业务/pending 不变',async()=>{
    const h=v2Harness();h.svc.create({type:'WORK_TASK',text:'绑定快照'});await h.run()
    const p=readPendingDownlink(h.db)!
    const beforeCollision=canonical(['items','sync_outbox','sync_v2_entries','sync_v2_rejections'].map(t=>h.db.all(`SELECT * FROM ${t}`)))
    h.setRaw(snapshot('snapshot-original','session-original',{items:[v2RetryItem('tampered')],acked_delivery_id:p.deliveryId,
      delivery_receipt:{delivery_id:p.deliveryId,sync_session_id:p.envelope.sync_session_id,results:p.envelope.events.map((e,i)=>({event_index:i,event_id:e.event_id,item_id:e.item_id,event:e.event,outcome:'APPLIED'}))}}))
    const r=await h.run();assert.equal(r.outcome,'FAILURE');assert.ok(r.errors.some(e=>e.startsWith('SNAPSHOT_ID_COLLISION')))
    assert.deepEqual(readPendingDownlink(h.db),p)
    assert.equal(canonical(['items','sync_outbox','sync_v2_entries','sync_v2_rejections'].map(t=>h.db.all(`SELECT * FROM ${t}`))),beforeCollision)
    h.db.close()
  })
  test('delivery_id 复用换事件数组，全部事件账本插入与 pending 修改回滚',async()=>{
    const h=v2Harness();h.svc.create({type:'WORK_TASK',text:'批次身份'});await h.run()
    const p=readPendingDownlink(h.db)!,eventLedger=canonical(h.db.all('SELECT * FROM sync_v2_events'))
    const different={...p,envelope:{...p.envelope,events:p.envelope.events.map((e,i)=>({...e,event_id:'new-collision-'+i}))}}
    assert.throws(()=>storeV2Pending(h.db,different),/DELIVERY_ID_COLLISION/)
    assert.equal(canonical(h.db.all('SELECT * FROM sync_v2_events')),eventLedger)
    assert.deepEqual(readPendingDownlink(h.db),p);h.db.close()
  })
  test('迟到的匹配 ACCEPT 内裸旧 ACK 不能结算 v2，也不能把 ACTIVE 降为 ACCEPT_SAVED',async()=>{
    const h=v2Harness();h.svc.create({type:'WORK_TASK',text:'禁止错代结算'});await h.run()
    const p=readPendingDownlink(h.db)!,session=readSession(h.db)
    h.setRaw(compatible({acked_delivery_id:p.deliveryId,v2_accept:{offer_id:session.offerId,features:session.features}}))
    const r=await h.run()
    assert.equal(r.outcome,'PARTIAL');assert.ok(r.errors.includes('ACK_GENERATION_MISMATCH'))
    assert.equal(readSession(h.db).state,'ACTIVE')
    assert.equal(readPendingDownlink(h.db)?.deliveryId,p.deliveryId)
    for(const id of p.rowIds)assert.equal(h.db.get<{delivered:number}>('SELECT delivered FROM sync_outbox WHERE id=?',id)?.delivered,0)
    assert.deepEqual(JSON.parse(h.puts.at(-1)!),p.envelope)
    h.setRaw(snapshot('snapshot-original'));assert.notEqual((await h.run()).outcome,'FAILURE')
    h.db.close()
  })
  test('ACTIVE 无上行仍写 v2 空控制；兼容 ACCEPT 重发激活，不把新业务退成 1.1',async()=>{
    const h=v2Harness(),session=readSession(h.db)
    const empty=await runSync({db:h.db,dav:{...h.dav,get:async()=>null},protocolV2:true,nowMs:()=>NOW,today:()=> '2026-10-01',makeDeliveryId:seqDeliveryId('active-empty')})
    assert.equal(empty.downlink?.envelope.schema_version,'2.0');assert.equal(empty.pushed,true)
    h.svc.create({type:'WORK_TASK',text:'等新上行'})
    const box=canonical(h.db.all('SELECT * FROM sync_outbox'))
    h.setRaw(compatible({v2_accept:{offer_id:session.offerId,features:session.features}}))
    const repeated=await h.run()
    assert.equal(repeated.downlink?.envelope.schema_version,'2.0');assert.deepEqual(repeated.downlink?.envelope.events,[])
    assert.equal(readSession(h.db).state,'ACTIVE_WAIT_UPLINK')
    assert.equal(canonical(h.db.all('SELECT * FROM sync_outbox')),box)
    assert.equal(readPendingDownlink(h.db),null);h.db.close()
  })
})
