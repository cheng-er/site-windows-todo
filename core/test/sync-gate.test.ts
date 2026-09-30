/* 写闸 —— 「这一轮能不能写云盘」的唯一决定点
 *
 * 这组测试守的是一个**实际存在过的洞**：
 *
 *   `SyncScheduler.#tick()` 里写的是 `#run({ dryRun: false })`。
 *   也就是说，凭据一填、`enabled` 一勾，**两分钟后定时器就会往真云盘 PUT**。
 *   设置页那个「试跑（不写）」按钮只管手动那一次，**管不住定时器**。
 *
 * 而阶段 6 并行期老 C# 版还在跑、还在写同一个 `下行.json`，
 * 新版写一次就是两个写者 —— `00-总体规划` §八红线 1 说的数据分歧。
 *
 * 修法不是在调用点加判断（调用点会漏，上面那个就是漏的），
 * 而是把两个来源收进 `davFor()`，**压成只读之后 `put` 根本不存在**。
 */

import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { makeHarness, seqDeliveryId } from './helpers.ts'
import { startFakeDav, type FakeDav } from './fake-webdav.ts'
import { createWebdavClient, davFor } from '../src/sync/webdav.ts'
import { runSync, DOWNLINK_FILE, UPLINK_FILE } from '../src/sync/engine.ts'

let dav: FakeDav
before(async () => { dav = await startFakeDav() })
after(async () => { await dav.close() })

const DIR = 'sync'
const NOW = 1_800_000_000_000
// 此处验写闸，沿用产品默认 HTTP 时限，避免并行启动争用造成误报。
const raw = () => createWebdavClient({
  baseUrl: dav.baseUrl, user: 'u', password: 'p', dir: DIR, retries: 0,
})

/* 上行必须先摆上去 —— 云上没有 `上行.json` 时引擎走的是 SKIPPED 分支，
 * **压根不会组下行**。那样「没有 PUT」证明不了闸的作用，只证明无事可做。 */
function putUplink(): void {
  dav.files.set(`/${DIR}/${UPLINK_FILE}`, JSON.stringify({
    schema_version: '1.0', protocol_version: '1.1',
    capabilities: {
      canonical_three_types: true, canonical_three_statuses: true,
      field_presence: true, tombstones: true, downlink_ack_v1: true,
    },
    generated_at: '2026-08-13T12:00:00+08:00',
    items: [], recent_closed: [],
  }))
}

describe('davFor：四种组合', () => {
  test('闸开着 ＋ 定时轮（没请求试跑）→ 仍然只读', async () => {
    /* **这就是那个洞。** 定时 tick 传的正是 requestedDryRun: false，
     * 如果闸不在这里生效，它就会真的写上去。 */
    const c = davFor(raw(), { dryRunOnly: true, requestedDryRun: false })
    assert.equal(c.writable, false)
    await assert.rejects(() => c.put('x.json', '{}'), /不允许写云盘/)
  })

  test('闸关着 ＋ 手动试跑 → 只读', async () => {
    const c = davFor(raw(), { dryRunOnly: false, requestedDryRun: true })
    assert.equal(c.writable, false)
    await assert.rejects(() => c.put('x.json', '{}'))
  })

  test('两个都开 → 只读', () => {
    assert.equal(davFor(raw(), { dryRunOnly: true, requestedDryRun: true }).writable, false)
  })

  test('两个都关 → 可写（否则就永远发不出去了）', async () => {
    dav.reset()
    const c = davFor(raw(), { dryRunOnly: false, requestedDryRun: false })
    assert.equal(c.writable, true)
    await c.put('闸测试.json', '{"a":1}')
    assert.equal(dav.files.get(`/${DIR}/闸测试.json`), '{"a":1}')
  })
})

describe('端到端：闸开着时，一个 PUT 都不许到达服务器', () => {
  test('跑完整一轮同步，服务器流水里没有任何写', async () => {
    dav.reset()
    putUplink()
    const h = makeHarness()
    /* 造一条待发的事件，确保这一轮**确实有东西要写**——
     * 否则「没有 PUT」可能只是因为无事可做，测不出闸的作用。 */
    const id = h.seed()
    h.db.run("INSERT INTO sync_outbox (at_ms, event, item_id, payload) VALUES (1, 'create', ?, '{}')", id)

    const report = await runSync({
      db: h.db,
      dav: davFor(raw(), { dryRunOnly: true, requestedDryRun: false }),
      nowMs: () => NOW,
      makeDeliveryId: seqDeliveryId(),
    })

    assert.equal(report.dryRun, true, '必须被识别为 dry-run')
    assert.equal(report.pushed, false)
    assert.ok(report.downlink, '组装结果要保留下来 —— 阶段 6 比对全靠它')
    assert.ok(report.downlink.envelope, '信封本身要在')

    const writes = dav.log.filter(r => r.method !== 'GET')
    assert.deepEqual(writes, [], `服务器不该收到任何非 GET 请求，实收：${JSON.stringify(writes)}`)
    assert.equal(dav.files.has(`/${DIR}/${DOWNLINK_FILE}`), false, '云上不该出现下行文件')
  })

  test('对照组：闸关掉，同一轮就写上去了', async () => {
    /* 没有这一条，上面那条测的可能只是「这个流程本来就不写」。
     * **必须证明闸是唯一的差别。** */
    dav.reset()
    putUplink()
    const h = makeHarness()
    const id = h.seed()
    h.db.run("INSERT INTO sync_outbox (at_ms, event, item_id, payload) VALUES (1, 'create', ?, '{}')", id)

    const report = await runSync({
      db: h.db,
      dav: davFor(raw(), { dryRunOnly: false, requestedDryRun: false }),
      nowMs: () => NOW,
      makeDeliveryId: seqDeliveryId(),
    })

    assert.equal(report.dryRun, false)
    assert.equal(report.pushed, true)
    assert.ok(dav.files.has(`/${DIR}/${DOWNLINK_FILE}`), '闸关掉之后应该真的写上去')
  })
})
