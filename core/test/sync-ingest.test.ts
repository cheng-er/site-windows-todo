/* 阶段 3b：上行摄取 —— 字段级 LWW
 *
 * 判据表出自 `02-数据字典（现行）.md`，**每一行都要有对应用例**：
 *
 *   text / photos          → updated_at_ms
 *   canonical_status       → status_updated_at_ms（独立，内容编辑不得抬升）
 *   due_at                 → due_updated_at_ms
 *   remind_at              → remind_updated_at_ms
 *   canonical_type         → 无 —— **类型不可普通改写**
 *   category               → 无
 *
 * 这些错了都是「本地看着正常、手机端对不上」，
 * 只能靠测试守。
 */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { makeHarness, countRows } from './helpers.ts'
import { ingestUplink } from '../src/sync/ingest.ts'
import { EnvelopeError } from '../src/sync/protocol.ts'
import type { ItemRow } from '../src/service/mapper.ts'

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)), 'utf8'))

const NOW = 1_800_000_000_000
const deps = (h: ReturnType<typeof makeHarness>) => ({ db: h.db, nowMs: () => NOW })

/** 造一份最小上行信封 */
const uplink = (items: unknown[], extra: Record<string, unknown> = {}) => ({
  schema_version: '1.0',
  protocol_version: '1.1',
  capabilities: {
    canonical_three_types: true, canonical_three_statuses: true,
    field_presence: true, tombstones: true,
  },
  generated_at: '2026-08-13T12:00:00+08:00',
  items, recent_closed: [], ...extra,
})

const mkItem = (o: Record<string, unknown>) => ({
  id: 'sj-1', canonical_type: 'WORK_TASK', canonical_status: 'OPEN',
  text: '手机来的', business_date: '2026-08-13',
  created_at_ms: 1_700_000_000_000, updated_at_ms: 1_700_000_000_000,
  status_updated_at_ms: 1_700_000_000_000, created_by: 'sj', ...o,
})

const row = (h: ReturnType<typeof makeHarness>, id: string) =>
  h.db.get<ItemRow>('SELECT * FROM items WHERE id = ?', id)

describe('金标：三种对端都能摄取', () => {
  test('全能力', () => {
    const h = makeHarness()
    const s = ingestUplink(deps(h), fixture('上行-全能力.json'))
    assert.equal(s.malformed.length, 0, `不该有畸形：${JSON.stringify(s.malformed)}`)
    assert.equal(s.inserted, 8)
    assert.equal(s.tombstoned, 0, '墓碑那条本地没有，删不掉任何行')
    assert.equal(countRows(h.db, 'mobile_tombstones'), 1, '但墓碑本身要记下来')
    assert.equal(countRows(h.db, 'mobile_counterparts'), 8)

    // recent_closed 的两条应落成 DONE
    assert.equal(row(h, 'sj-cap-done')!.canonical_status, 'DONE')
    assert.equal(row(h, 'sj-cap-done')!.result, '测试闭环A')
  })

  test('legacy 对端（无 capabilities、只有中文状态）', () => {
    const h = makeHarness()
    const s = ingestUplink(deps(h), fixture('上行-legacy对端.json'))
    assert.equal(s.malformed.length, 0)
    assert.equal(s.inserted, 4)
    assert.equal(row(h, 'sj-leg-issue')!.canonical_type, 'SITE_ISSUE')
    assert.equal(row(h, 'sj-leg-task')!.canonical_status, 'FOLLOW_UP')
    assert.equal(row(h, 'sj-leg-closed')!.canonical_status, 'DONE')
  })

  test('旧 APK 残留（旧位名 ＋ 旧枚举）', () => {
    const h = makeHarness()
    const s = ingestUplink(deps(h), fixture('上行-旧APK残留-兼容.json'))
    assert.equal(s.malformed.length, 0)
    assert.equal(s.inserted, 5)
    // **兼容值只读不写**：进库的必须是三类三状态
    const types = h.db.all<{ t: string }>('SELECT DISTINCT canonical_type AS t FROM items').map(r => r.t)
    const statuses = h.db.all<{ s: string }>('SELECT DISTINCT canonical_status AS s FROM items').map(r => r.s)
    assert.ok(types.every(t => ['SITE_ISSUE', 'WORK_TASK', 'WORK_NOTE'].includes(t)),
      `库里出现了非三类型：${types.join(',')}`)
    assert.ok(statuses.every(s => ['OPEN', 'FOLLOW_UP', 'DONE'].includes(s)),
      `库里出现了非三状态：${statuses.join(',')}`)
  })

  test('信封坏了整份不进 —— 事务都不开', () => {
    const h = makeHarness()
    assert.throws(() => ingestUplink(deps(h), { schema_version: '9.9', items: [], recent_closed: [] }),
      (e: unknown) => e instanceof EnvelopeError)
    assert.equal(countRows(h.db, 'items'), 0)
  })
})

describe('LWW：text / photos 用 updated_at_ms', () => {
  test('对端更新则赢', () => {
    const h = makeHarness()
    ingestUplink(deps(h), uplink([mkItem({ text: '旧的' })]))
    ingestUplink(deps(h), uplink([mkItem({ text: '新的', updated_at_ms: 1_900_000_000_000 })]))
    assert.equal(row(h, 'sj-1')!.text, '新的')
  })

  test('对端更旧则输，本地不动', () => {
    const h = makeHarness()
    ingestUplink(deps(h), uplink([mkItem({ text: '本地', updated_at_ms: 1_900_000_000_000 })]))
    const s = ingestUplink(deps(h), uplink([mkItem({ text: '更旧的', updated_at_ms: 1_800_000_000_000 })]))
    assert.equal(row(h, 'sj-1')!.text, '本地')
    assert.equal(s.skipped, 1)
  })

  test('缺版本戳 = 最弱主张，赢不了任何本地值', () => {
    const h = makeHarness()
    ingestUplink(deps(h), uplink([mkItem({ text: '本地', updated_at_ms: 1_900_000_000_000 })]))
    const noStamp = mkItem({ text: '没戳的' })
    delete (noStamp as Record<string, unknown>)['updated_at_ms']
    ingestUplink(deps(h), uplink([noStamp]))
    assert.equal(row(h, 'sj-1')!.text, '本地', '没有版本信息的数据不该赢')
  })

  test('photos 数组在场是断言，**缺键不是清空**', () => {
    // 契约原话。缺键当清空的话，一个不支持照片的对端会把照片全抹掉。
    const h = makeHarness()
    ingestUplink(deps(h), uplink([mkItem({
      photos: ['2026-08-13/原图/sj-1/a.jpg'], updated_at_ms: 1_800_000_000_000,
    })]))
    assert.equal(JSON.parse(row(h, 'sj-1')!.photos).length, 1)

    ingestUplink(deps(h), uplink([mkItem({ text: '改了正文', updated_at_ms: 1_900_000_000_000 })]))
    assert.equal(JSON.parse(row(h, 'sj-1')!.photos).length, 1, '没带 photos 键，照片不该被抹掉')
  })

  test('照片补发：同一个 updated_at_ms 再来一次，照片要进得来', () => {
    /* 这是「今天更新的记录没有图片」那条实际故障。
     *
     * 手机保存记录时照片还在上传队列里，那一轮上行**没有 photos 键**；
     * 照片传完之后 `markDirty()` 重发，这次带了 photos，
     * 但 `updated_at_ms` 没变（markDirty 不动 updatedAtMillis）。
     * 判据若是严格大于，第二轮整块跳过 —— 照片永远进不来，且不报错。 */
    const h = makeHarness()
    const noPhotos = mkItem({ text: '上游侧焊渣未清理干净', updated_at_ms: 1_800_000_000_000 })
    delete (noPhotos as Record<string, unknown>)['photos']
    ingestUplink(deps(h), uplink([noPhotos]))
    assert.equal(JSON.parse(row(h, 'sj-1')!.photos).length, 0, '第一轮照片还没传完')

    ingestUplink(deps(h), uplink([mkItem({
      text: '上游侧焊渣未清理干净',
      photos: ['2026-08-13/原图/sj-1/a.jpg'],
      updated_at_ms: 1_800_000_000_000,        // **一模一样，没有变大**
    })]))
    assert.equal(JSON.parse(row(h, 'sj-1')!.photos).length, 1, '同戳补发的照片必须进得来')
  })

  test('照片补发只放宽到同戳，更旧的照样拒', () => {
    const h = makeHarness()
    ingestUplink(deps(h), uplink([mkItem({
      photos: ['2026-08-13/原图/sj-1/a.jpg'], updated_at_ms: 1_900_000_000_000,
    })]))
    ingestUplink(deps(h), uplink([mkItem({
      photos: [], updated_at_ms: 1_800_000_000_000,     // 更旧
    })]))
    assert.equal(JSON.parse(row(h, 'sj-1')!.photos).length, 1, '更旧的断言不该赢')
  })

  test('照片没变就不该产生一次白写', () => {
    /* 上行是全量快照，每轮都带同一份 photos。
     * 值没变还写的话，每 2 分钟一次无谓 UPDATE。 */
    const h = makeHarness()
    const item = () => mkItem({ photos: ['2026-08-13/原图/sj-1/a.jpg'], updated_at_ms: 1_800_000_000_000 })
    ingestUplink(deps(h), uplink([item()]))
    const s = ingestUplink(deps(h), uplink([item()]))
    assert.equal(s.updated, 0, '同一份快照重放不该算作更新')
  })

  test('非法照片被剔除且记 malformed', () => {
    const h = makeHarness()
    const s = ingestUplink(deps(h), uplink([mkItem({
      photos: ['2026-08-13/原图/sj-1/a.jpg', '../坏的', ''],
    })]))
    assert.equal(JSON.parse(row(h, 'sj-1')!.photos).length, 1, '合法兄弟照常入库')
    assert.equal(s.photoRejects, 2)
    assert.ok(s.malformed.length >= 2, 'malformed 非零 → 本轮该判部分成功')
  })
})

describe('LWW：状态用独立的 status_updated_at_ms', () => {
  test('内容更新不带动状态', () => {
    /* 数据字典原话：「自身；**内容编辑不得抬升**」。
     * 混用的话，手机改一次正文就会把电脑上的闭环状态覆盖回去。 */
    const h = makeHarness()
    ingestUplink(deps(h), uplink([mkItem({ canonical_status: 'DONE', status_updated_at_ms: 1_900_000_000_000 })]))
    assert.equal(row(h, 'sj-1')!.canonical_status, 'DONE')

    ingestUplink(deps(h), uplink([mkItem({
      text: '只改正文', updated_at_ms: 1_950_000_000_000,
      canonical_status: 'OPEN', status_updated_at_ms: 1_700_000_000_000,
    })]))
    assert.equal(row(h, 'sj-1')!.canonical_status, 'DONE', '状态戳更旧，状态不该被改回')
    assert.equal(row(h, 'sj-1')!.text, '只改正文', '正文戳更新，正文该改')
  })

  test('状态戳更新则状态改', () => {
    const h = makeHarness()
    ingestUplink(deps(h), uplink([mkItem({})]))
    ingestUplink(deps(h), uplink([mkItem({
      canonical_status: 'FOLLOW_UP', status_updated_at_ms: 1_900_000_000_000,
    })]))
    assert.equal(row(h, 'sj-1')!.canonical_status, 'FOLLOW_UP')
  })
})

describe('LWW：due / remind 各自的戳 ＋ presence', () => {
  test('有值且戳更新 → 写入', () => {
    const h = makeHarness()
    ingestUplink(deps(h), uplink([mkItem({})]))
    ingestUplink(deps(h), uplink([mkItem({
      due_at: '2026-09-01', due_updated_at_ms: 1_900_000_000_000,
    })]))
    assert.equal(row(h, 'sj-1')!.due_at, '2026-09-01')
  })

  test('空串 ＋ field_presence = 显式清空', () => {
    const h = makeHarness()
    ingestUplink(deps(h), uplink([mkItem({ due_at: '2026-09-01', due_updated_at_ms: 1_800_000_000_000 })]))
    ingestUplink(deps(h), uplink([mkItem({ due_at: '', due_updated_at_ms: 1_900_000_000_000 })]))
    assert.equal(row(h, 'sj-1')!.due_at, null)
  })

  test('**没有 field_presence 的对端，空串不清空**', () => {
    /* 否则一个 legacy 对端的空字段会把本地截止清掉，
     * 而它其实只是不支持这个字段。 */
    const h = makeHarness()
    ingestUplink(deps(h), uplink([mkItem({ due_at: '2026-09-01', due_updated_at_ms: 1_800_000_000_000 })]))
    ingestUplink(deps(h), {
      schema_version: '1.0', items: [mkItem({ due_at: '', due_updated_at_ms: 1_900_000_000_000 })],
      recent_closed: [],   // 无 capabilities = legacy
    })
    assert.equal(row(h, 'sj-1')!.due_at, '2026-09-01')
  })

  test('键缺失 = 无断言，本地值不动', () => {
    const h = makeHarness()
    ingestUplink(deps(h), uplink([mkItem({ due_at: '2026-09-01', due_updated_at_ms: 1_800_000_000_000 })]))
    ingestUplink(deps(h), uplink([mkItem({ text: '改正文', updated_at_ms: 1_900_000_000_000 })]))
    assert.equal(row(h, 'sj-1')!.due_at, '2026-09-01')
  })

  test('due 与 remind 互不干扰', () => {
    const h = makeHarness()
    ingestUplink(deps(h), uplink([mkItem({
      due_at: '2026-09-01', due_updated_at_ms: 1_800_000_000_000,
      remind_at: '2026-09-01T08:00:00+08:00', remind_updated_at_ms: 1_800_000_000_000,
    })]))
    ingestUplink(deps(h), uplink([mkItem({
      due_at: '2026-10-01', due_updated_at_ms: 1_900_000_000_000,
      remind_at: '', remind_updated_at_ms: 1_700_000_000_000,   // 戳更旧，输
    })]))
    const r = row(h, 'sj-1')!
    assert.equal(r.due_at, '2026-10-01')
    assert.equal(r.remind_at, '2026-09-01T00:00:00.000Z', 'remind 戳更旧，不该被清')
  })
})

describe('类型不可普通改写', () => {
  test('对端试图改类型 → 不改，记 malformed', () => {
    /* 数据字典：canonical_type 的版本戳栏是「无（类型不可普通改写）」。
     * 契约 03：「普通 snapshot 不得改 canonical_type；升格必须用新 id」。 */
    const h = makeHarness()
    ingestUplink(deps(h), uplink([mkItem({ canonical_type: 'WORK_TASK' })]))
    const s = ingestUplink(deps(h), uplink([mkItem({
      canonical_type: 'SITE_ISSUE', updated_at_ms: 1_900_000_000_000,
    })]))
    assert.equal(row(h, 'sj-1')!.canonical_type, 'WORK_TASK', '类型不该被改')
    assert.ok(s.malformed.some(m => m.reason.includes('类型')), '但要记一笔 —— 对端行为不符契约')
  })
})

describe('分类：无版本戳，只补空', () => {
  test('本地为空时补上', () => {
    const h = makeHarness()
    ingestUplink(deps(h), uplink([mkItem({ canonical_type: 'SITE_ISSUE', category: '安全' })]))
    h.db.run("UPDATE items SET category = NULL WHERE id = 'sj-1'")
    ingestUplink(deps(h), uplink([mkItem({
      canonical_type: 'SITE_ISSUE', category: '质量', updated_at_ms: 1_900_000_000_000,
    })]))
    assert.equal(row(h, 'sj-1')!.category, '质量')
  })

  test('**不覆盖本地已有的选择**', () => {
    // 没有戳可比，所以不能靠「谁新谁赢」；本地是人选的，优先
    const h = makeHarness()
    ingestUplink(deps(h), uplink([mkItem({ canonical_type: 'SITE_ISSUE', category: '安全' })]))
    ingestUplink(deps(h), uplink([mkItem({
      canonical_type: 'SITE_ISSUE', category: '质量', updated_at_ms: 1_900_000_000_000,
    })]))
    assert.equal(row(h, 'sj-1')!.category, '安全')
  })
})

describe('墓碑', () => {
  test('删行 ＋ 记墓碑', () => {
    const h = makeHarness()
    ingestUplink(deps(h), uplink([mkItem({})]))
    const s = ingestUplink(deps(h), uplink([], {
      tombstones: [{ id: 'sj-1', deleted_at_ms: 1_900_000_000_000, origin: 'mobile', last_known_type: 'WORK_TASK' }],
    }))
    assert.equal(s.tombstoned, 1)
    assert.equal(countRows(h.db, 'items'), 0)
    assert.equal(
      h.db.get<{ t: string }>('SELECT last_known_type AS t FROM mobile_tombstones')!.t, 'WORK_TASK')
  })

  test('**已删掉的不会被上行复活**', () => {
    /* 手机若还在发这条，说明它没收到 delete 事件——那是发送侧的事。
     * 摄取侧不该把它插回来，否则删除会来回拉锯。 */
    const h = makeHarness()
    ingestUplink(deps(h), uplink([], {
      tombstones: [{ id: 'sj-1', deleted_at_ms: 1_900_000_000_000, origin: 'pc', last_known_type: 'WORK_TASK' }],
    }))
    const s = ingestUplink(deps(h), uplink([mkItem({})]))
    assert.equal(countRows(h.db, 'items'), 0, '墓碑在，不该插回来')
    assert.equal(s.inserted, 0)
    assert.equal(s.skipped, 1)
  })

  test('没有 tombstones 能力位就不处理墓碑', () => {
    const h = makeHarness()
    ingestUplink(deps(h), uplink([mkItem({})]))
    ingestUplink(deps(h), {
      schema_version: '1.0', items: [], recent_closed: [],
      tombstones: [{ id: 'sj-1', deleted_at_ms: 1_900_000_000_000 }],
      // 无 capabilities = legacy，不该有墓碑
    })
    assert.equal(countRows(h.db, 'items'), 1)
  })
})

describe('对端关系', () => {
  test('摄取时 upsert，撑过 outbox 修剪', () => {
    /* 契约把它单列一行的理由：outbox 修剪之后，
     * 没有这张表就再也不知道某条本地记录在手机上的 id。 */
    const h = makeHarness()
    ingestUplink(deps(h), uplink([mkItem({})]))
    ingestUplink(deps(h), uplink([mkItem({ updated_at_ms: 1_900_000_000_000 })]))
    assert.equal(countRows(h.db, 'mobile_counterparts'), 1, '重复摄取不该重复插')
    assert.equal(
      h.db.get<{ v: number }>('SELECT observed_at_ms AS v FROM mobile_counterparts')!.v, NOW)
  })
})

describe('单条畸形不拖垮整份', () => {
  test('坏的记下来，好的照常应用', () => {
    const h = makeHarness()
    const s = ingestUplink(deps(h), uplink([
      mkItem({ id: 'ok-1' }),
      { id: 'bad-1', canonical_type: '不存在的类型', canonical_status: 'OPEN', business_date: '2026-08-13' },
      mkItem({ id: 'ok-2' }),
      { canonical_type: 'WORK_TASK', canonical_status: 'OPEN', business_date: '2026-08-13' }, // 缺 id
      mkItem({ id: 'bad-2', business_date: undefined }),  // 缺业务日
    ]))
    assert.equal(s.inserted, 2, '两条好的要进去')
    assert.equal(s.malformed.length, 3)
    assert.ok(s.malformed.some(m => m.reason.includes('类型')))
    assert.ok(s.malformed.some(m => m.reason.includes('id')))
    assert.ok(s.malformed.some(m => m.reason.includes('business_date')))
  })
})

describe('recent_closed 是闭环权威', () => {
  test('快照里的终态若同时在 recent_closed，按闭环那份为准', () => {
    /* 契约原话：「先剥掉再按闭环应用」。
     * 不剥的话 closed_at 之类会以 items 里那份（可能更旧）为准。 */
    const h = makeHarness()
    ingestUplink(deps(h), uplink([mkItem({})]))
    ingestUplink(deps(h), uplink(
      [mkItem({ canonical_status: 'DONE', status_updated_at_ms: 1_800_000_000_000 })],
      { recent_closed: [{
          id: 'sj-1', result: '权威闭环', closed_at_ms: 1_900_000_000_000,
          canonical_status: 'DONE', status_updated_at_ms: 1_900_000_000_000,
        }] },
    ))
    const r = row(h, 'sj-1')!
    assert.equal(r.canonical_status, 'DONE')
    assert.equal(r.result, '权威闭环')
    assert.equal(r.status_updated_at_ms, 1_900_000_000_000, '该用 recent_closed 那份的戳')
  })

  test('闭环戳更旧则不动', () => {
    const h = makeHarness()
    ingestUplink(deps(h), uplink([mkItem({ status_updated_at_ms: 1_950_000_000_000 })]))
    ingestUplink(deps(h), uplink([], {
      recent_closed: [{ id: 'sj-1', result: '旧闭环', status_updated_at_ms: 1_800_000_000_000 }],
    }))
    assert.equal(row(h, 'sj-1')!.canonical_status, 'OPEN')
  })

  test('本地没有那条时，闭环无处可落', () => {
    const h = makeHarness()
    const s = ingestUplink(deps(h), uplink([], {
      recent_closed: [{ id: '不存在', result: 'x', status_updated_at_ms: 1_900_000_000_000 }],
    }))
    assert.equal(s.skipped, 1)
    assert.equal(countRows(h.db, 'items'), 0, '不该凭空造一条')
  })
})

describe('往返：导出与摄取必须互逆', () => {
  test('线上的 ISO due_at 要归一成库里的 YYYY-MM-DD', () => {
    /* 这条是端到端往返测出来的，**单向测试永远发现不了**：
     * 导出那边做了 日期 → ISO 的转换，摄取这边原来没做反向，
     * 各自看都对，合起来才错（库里存进了一整串 ISO）。
     * 金标的上行 fixture 里 due_at 只有空串，也覆盖不到。 */
    const h = makeHarness()
    ingestUplink(deps(h), uplink([mkItem({
      due_at: '2026-09-15T00:00:00+08:00', due_updated_at_ms: 1_900_000_000_000,
    })]))
    assert.equal(row(h, 'sj-1')!.due_at, '2026-09-15', '库里那列的口径是 YYYY-MM-DD')
  })

  test('更新路径也要归一', () => {
    const h = makeHarness()
    ingestUplink(deps(h), uplink([mkItem({ due_at: '2026-09-01', due_updated_at_ms: 1_800_000_000_000 })]))
    ingestUplink(deps(h), uplink([mkItem({
      due_at: '2026-10-01T00:00:00+08:00', due_updated_at_ms: 1_900_000_000_000,
    })]))
    assert.equal(row(h, 'sj-1')!.due_at, '2026-10-01')
  })

  test('remind_at 入库统一为 UTC ISO —— 存量旧值仍可由调度器解析', () => {
    const h = makeHarness()
    ingestUplink(deps(h), uplink([mkItem({
      remind_at: '2026-09-15T08:30:00+08:00', remind_updated_at_ms: 1_900_000_000_000,
    })]))
    assert.equal(row(h, 'sj-1')!.remind_at, '2026-09-15T00:30:00.000Z')
  })
})

describe('1.4.5 · 本机时区换成太平洋，上行摄取结果不变', () => {
  test('手机发来的无偏移 remind_at 仍按北京时间解析；截止日取表面日期', () => {
    const prior = process.env.TZ ?? 'Asia/Shanghai'
    try {
      const run = (zone: string) => {
        process.env.TZ = zone
        const h = makeHarness()
        ingestUplink(deps(h), uplink([
          mkItem({ id: 'sj-1', remind_at: '2026-10-11 09:00', remind_updated_at_ms: 1_900_000_000_000,
            due_at: '2026-10-12T00:00:00.000+08:00', due_at_ms: Date.parse('2026-10-12T00:00:00+08:00'),
            due_updated_at_ms: 1_900_000_000_000 }),
          mkItem({ id: 'sj-2', remind_at: '2026-03-08 10:30', remind_updated_at_ms: 1_900_000_000_000 }),
        ]))
        const r1 = row(h, 'sj-1')!, r2 = row(h, 'sj-2')!
        return { r1: [r1.remind_at, r1.due_at, r1.business_date], r2: [r2.remind_at, r2.due_at, r2.business_date] }
      }
      const pacific = run('America/Los_Angeles')
      assert.deepEqual(pacific.r1, ['2026-10-11T01:00:00.000Z', '2026-10-12', '2026-08-13'])
      assert.deepEqual(pacific.r2, ['2026-03-08T02:30:00.000Z', null, '2026-08-13'])
      assert.deepEqual(run('Asia/Shanghai'), pacific)
    } finally {
      process.env.TZ = prior
    }
  })
})
