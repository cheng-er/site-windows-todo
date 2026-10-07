import { testTempDir as mkdtempSync } from './temp-dir-node.ts'
/* dry-run 存档 —— 阶段 6 逐日比对的原料
 *
 * 这个模块很容易被当成「不重要的取证代码」而不测。
 * 但它的失败方式恰恰是**沉默的**：存档没写成、或者去重把该留的也去掉了，
 * 同步照样报「成功」，一直到浸泡跑完才发现手上什么都没有。
 *
 * 所以四件事都要钉死：**写得下 · 重复轮不写 · 变了要写 · 出错不炸**。
 */

import { test, describe, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { archiveDryRun, type ArchiveRecord } from '../src/sync/dryrun-archive.ts'

let root: string
const made: string[] = []
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'dryrun-'))
  made.push(root)
})
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }) })

const NOW = new Date('2026-08-23T10:20:30').getTime()

/** 把存档目录里的记录全读出来（按文件名排序） */
function records(dir: string): ArchiveRecord[] {
  const out: ArchiveRecord[] = []
  for (const day of readdirSync(dir).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort()) {
    for (const f of readdirSync(join(dir, day)).sort()) {
      out.push(JSON.parse(readFileSync(join(dir, day, f), 'utf8')) as ArchiveRecord)
    }
  }
  return out
}

describe('落盘', () => {
  test('两份都留下来，日期目录按本地日划分', async () => {
    const file = await archiveDryRun({
      dir: root, nowMs: NOW,
      proposed: { events: [{ action: 'create', item_id: 'a' }] },
      actual: { events: [{ action: 'create', item_id: 'b' }] },
    })
    assert.ok(file, '应该真的写了一个文件')
    const recs = records(root)
    assert.equal(recs.length, 1)
    assert.equal(recs[0]!.at.slice(0, 10), '2026-08-23')
    assert.deepEqual(recs[0]!.proposed, { events: [{ action: 'create', item_id: 'a' }] })
    assert.deepEqual(recs[0]!.actual, { events: [{ action: 'create', item_id: 'b' }] })
  })

  test('**`actual` 为 null 要如实记下来**，不能省略这个键', async () => {
    /* 「没取到对照」和「对照是空的」是两回事。
     * 比对脚本要靠这个区分「比过了，一样」和「根本没得比」——
     * 把后者算成零差异是谎报，比没有存档更糟。 */
    await archiveDryRun({ dir: root, nowMs: NOW, proposed: { events: [] }, actual: null })
    const rec = records(root)[0]!
    assert.ok('actual' in rec, 'actual 这个键必须在')
    assert.equal(rec.actual, null)
  })
})

describe('上行原文也要留（否则出问题只能靠猜）', () => {
  test('手机传上来的那份原样存下来', async () => {
    /* 2026-08-26 查「照片同步不过来」时，存档能回答「怎么被应用的」，
     * 却回答不了「上行里到底有没有 photos 键」——而那是唯一要紧的一句。 */
    await archiveDryRun({
      dir: root, nowMs: NOW, proposed: { events: [] }, actual: null,
      uplink: { generated_at: '2026-08-26T10:20:30+08:00', items: [{ id: 'sj-1', photos: ['a.jpg'] }] },
    })
    const rec = records(root)[0]!
    assert.deepEqual(
      (rec.uplink as { items: unknown[] }).items,
      [{ id: 'sj-1', photos: ['a.jpg'] }],
    )
  })

  test('**上行的 `generated_at` 不许把去重搞失效**', async () => {
    /* 它每轮必变。不 stripVolatile 的话，去重立刻回到「3 小时写 112 份」。 */
    const one = (stamp: string) => archiveDryRun({
      dir: root, nowMs: NOW, proposed: { events: [] }, actual: null,
      uplink: { generated_at: stamp, items: [{ id: 'sj-1' }] },
    })
    assert.ok(await one('2026-08-26T10:20:30+08:00'), '第一轮要写')
    assert.equal(await one('2026-08-26T10:22:30+08:00'), null, '只有时间戳变了，不该再写一份')
    assert.equal(records(root).length, 1)
  })

  test('上行内容真的变了就必须写', async () => {
    /* `nowMs` 要往前走：文件名就是本地时分秒，同一秒会写成同一个文件。 */
    const one = (ms: number, photos: string[]) => archiveDryRun({
      dir: root, nowMs: ms, proposed: { events: [] }, actual: null,
      uplink: { generated_at: '2026-08-26T10:20:30+08:00', items: [{ id: 'sj-1', photos }] },
    })
    await one(NOW, [])
    assert.ok(await one(NOW + 120_000, ['2026-08-26/原图/sj-1/a.jpg']),
      '照片从无到有是关键信号，必须留')
    assert.equal(records(root).length, 2)
  })
})

describe('去重：默认 2 分钟一轮，不去重 30 天就是两万个文件', () => {
  test('内容没变的第二轮不写', async () => {
    const one = { dir: root, nowMs: NOW, proposed: { events: [] }, actual: null }
    assert.ok(await archiveDryRun(one))
    assert.equal(await archiveDryRun({ ...one, nowMs: NOW + 120_000 }), null, '第二轮该被去掉')
    assert.equal(records(root).length, 1)
  })

  test('**内容变了就必须写**——去重不能把该留的也吃掉', async () => {
    await archiveDryRun({ dir: root, nowMs: NOW, proposed: { events: [] }, actual: null })
    await archiveDryRun({
      dir: root, nowMs: NOW + 120_000,
      proposed: { events: [{ action: 'close', item_id: 'x' }] }, actual: null,
    })
    assert.equal(records(root).length, 2)
  })

  test('只有 actual 变了也要写（云上那份是老版写的，它变了才是关键信号）', async () => {
    await archiveDryRun({ dir: root, nowMs: NOW, proposed: { events: [] }, actual: null })
    await archiveDryRun({
      dir: root, nowMs: NOW + 120_000, proposed: { events: [] }, actual: { events: [] },
    })
    assert.equal(records(root).length, 2)
  })
})

describe('出错不炸', () => {
  test('目录位置被一个同名文件占住 → 返回 null，不抛', async () => {
    const blocked = join(root, '占位')
    writeFileSync(blocked, 'x', 'utf8')
    const r = await archiveDryRun({ dir: blocked, nowMs: NOW, proposed: {}, actual: null })
    assert.equal(r, null, '存档坏了只该返回 null —— 它不能把同步一起拖垮')
  })
})
