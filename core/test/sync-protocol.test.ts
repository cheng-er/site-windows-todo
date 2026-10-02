/* 阶段 3a：协议层 —— **金标驱动**
 *
 * 这一层错了后面全是错的，而且错得很隐蔽：
 * 把一条问题读成待办、把「无断言」读成「清空」，
 * 本地看着都正常，要等手机端对不上才发现。
 *
 * 所以测试直接吃金标 fixture（副本在 `core/test/fixtures/`，
 * 原件在 `site-windows-r2\设计\契约\金标\`）。
 */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
  parseCapabilities, parseUplink, readMs, readPresence, readStatus, readType,
  isoOf, EnvelopeError,
} from '../src/sync/protocol.ts'
import { checkPhoto, checkPhotos } from '../src/sync/photos.ts'

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)), 'utf8'))

describe('能力位', () => {
  test('全能力对端', () => {
    const c = parseCapabilities({
      canonical_three_types: true, canonical_three_statuses: true,
      field_presence: true, tombstones: true, downlink_ack_v1: true,
    })
    assert.equal(c.legacy, false)
    assert.ok(c.canonicalThreeTypes && c.fieldPresence && c.tombstones)
    assert.equal(c.downlinkAckV1, true)
  })

  test('缺 capabilities 键 = legacy 对端', () => {
    // 契约原话：「缺省或非对象 = legacy 对端」
    for (const raw of [undefined, null, 'yes', 42, []]) {
      const c = parseCapabilities(raw)
      assert.equal(c.legacy, true, `${JSON.stringify(raw)} 应判为 legacy`)
      assert.equal(c.fieldPresence, false)
    }
  })

  test('旧位名视为同义（两端升级先后无关）', () => {
    const c = parseCapabilities({ canonical_five_types: true, canonical_six_statuses: true })
    assert.equal(c.canonicalThreeTypes, true, 'canonical_five_types 应映射成三类型')
    assert.equal(c.canonicalThreeStatuses, true)
    assert.equal(c.legacy, false, '有 capabilities 对象就不是 legacy')
  })

  test('值不是 true 的不算开启', () => {
    const c = parseCapabilities({ field_presence: 'true', tombstones: 1 })
    assert.equal(c.fieldPresence, false)
    assert.equal(c.tombstones, false)
  })
})

describe('类型与状态归一', () => {
  test('canonical 优先', () => {
    assert.equal(readType({ canonical_type: 'SITE_ISSUE', item_type: 'task' }), 'SITE_ISSUE')
    assert.equal(readStatus({ canonical_status: 'FOLLOW_UP', status: '未处理' }), 'FOLLOW_UP')
  })

  test('只有 legacy 时走投影', () => {
    assert.equal(readType({ item_type: 'issue' }), 'SITE_ISSUE')
    assert.equal(readType({ item_type: 'note' }), 'WORK_NOTE')
    assert.equal(readStatus({ status: '已闭环' }), 'DONE')
  })

  test('旧 APK 的兼容值只读不写', () => {
    // CR-099 frozen_note：读入口认，但绝不写出
    assert.equal(readType({ canonical_type: 'DAILY_REMINDER' }), 'WORK_TASK')
    assert.equal(readType({ canonical_type: 'SITE_FACT' }), 'WORK_NOTE')
    assert.equal(readStatus({ canonical_status: 'IN_PROGRESS' }), 'FOLLOW_UP')
    assert.equal(readStatus({ canonical_status: 'WAITING' }), 'FOLLOW_UP')
    assert.equal(readStatus({ canonical_status: 'CANCELLED' }), 'DONE')
  })

  test('给不出合法值就返回 null，**不猜默认值**', () => {
    /* 猜一个默认值会把一条问题记成待办，而且没有任何迹象。
     * 宁可按畸形处理，至少 malformedCount 会让本轮判 FAILURE。 */
    assert.equal(readType({}), null)
    assert.equal(readType({ canonical_type: '随便什么' }), null)
    assert.equal(readStatus({}), null)
    assert.equal(readStatus({ status: '进行中' }), null, '「进行中」不是三状态的中文投影')
  })
})

describe('版本戳', () => {
  test('缺失一律 0 —— 最弱主张', () => {
    /* 给缺失的版本戳一个当前时间，等于让一条没有版本信息的数据
     * 赢过所有本地修改。0 是安全的一侧。 */
    assert.equal(readMs({}, 'updated_at_ms'), 0)
    assert.equal(readMs({ updated_at_ms: null }, 'updated_at_ms'), 0)
    assert.equal(readMs({ updated_at_ms: '123' }, 'updated_at_ms'), 0)
    assert.equal(readMs({ updated_at_ms: 0 }, 'updated_at_ms'), 0)
    assert.equal(readMs({ updated_at_ms: -5 }, 'updated_at_ms'), 0)
    assert.equal(readMs({ updated_at_ms: 1786586400000 }, 'updated_at_ms'), 1786586400000)
  })

  test('ISO 与 ms 能对上（协议要求两份都发）', () => {
    /* **固定三位毫秒，`.000` 也要补。**
     *
     * 这是阶段 6 离线对拍抓出来的：老 C# 版用的是
     * `yyyy-MM-ddTHH:mm:ss.fffzzz`（`SiteClock.cs`、`SqliteItemWriter` 等处），
     * 而我们原来省掉了毫秒。其余字段（含 `closed_at_ms`）全都一致，只差这三位——
     * 语义没丢，但**每一条 close 事件都会被判为不一致，零差异永远达不到**，
     * 真正的差异就淹没在噪声里。
     *
     * 毫秒为 0 时也补：不补的话同一个字段在不同时刻形态不同，
     * 对拍脚本还得为它开特例。金标 fixture 两种形态都出现过，带毫秒不违约。 */
    assert.equal(isoOf(1786586400000), '2026-08-13T10:00:00.000+08:00')
    assert.equal(isoOf(1787101916708), '2026-08-19T09:11:56.708+08:00', '毫秒要原样带出来')
    assert.equal(isoOf(0), '', '0 表示没有，发空串不是 1970')
  })
})

describe('字段 presence', () => {
  const full = parseCapabilities({ field_presence: true })
  const legacy = parseCapabilities(null)

  test('键缺失 = 无断言', () => {
    assert.deepEqual(readPresence({}, 'due_at', full), { kind: 'absent' })
  })

  test('空串 / null = 显式清空（有能力位时）', () => {
    assert.deepEqual(readPresence({ due_at: '' }, 'due_at', full), { kind: 'clear' })
    assert.deepEqual(readPresence({ due_at: null }, 'due_at', full), { kind: 'clear' })
  })

  test('**没有 field_presence 的对端，空串只能当无断言**', () => {
    /* 否则一个 legacy 对端的空字段会把本地的截止日期清掉，
     * 而它其实只是不支持这个字段而已。 */
    assert.deepEqual(readPresence({ due_at: '' }, 'due_at', legacy), { kind: 'absent' })
  })

  test('有值就是有值', () => {
    assert.deepEqual(readPresence({ due_at: '2026-09-01' }, 'due_at', full),
      { kind: 'value', value: '2026-09-01' })
  })
})

describe('信封解析（金标）', () => {
  test('全能力上行', () => {
    const e = parseUplink(fixture('上行-全能力.json'))
    assert.equal(e.caps.legacy, false)
    assert.equal(e.caps.fieldPresence, true)
    assert.equal(e.items.length, 8)
    assert.equal(e.recentClosed.length, 2)
    assert.equal(e.tombstones.length, 1)
    assert.equal(e.ackedDeliveryId, 'pcd-golden-all-events')
  })

  test('全事件下行 fixture 带 delivery_id 且仍可完整解析', () => {
    const e = fixture('下行-全事件.json') as { delivery_id?: string; events?: unknown[] }
    assert.equal(e.delivery_id, 'pcd-golden-all-events')
    assert.equal(e.events?.length, 7)
  })

  test('上行 ACK 只读合法 delivery_id，非法值硬失败', () => {
    const e = parseUplink({
      schema_version: '1.0',
      capabilities: { downlink_ack_v1: true },
      acked_delivery_id: 'pcd-123',
      generated_at: '2026-08-25T12:00:00.000+08:00',
      items: [],
      recent_closed: [],
    })
    assert.equal(e.ackedDeliveryId, 'pcd-123')
    assert.throws(
      () => parseUplink({
        schema_version: '1.0', acked_delivery_id: '', items: [], recent_closed: [],
      }),
      (error: unknown) => error instanceof EnvelopeError && error.code === 'BAD_DELIVERY_ID',
    )
  })

  test('legacy 对端上行：无 capabilities、无 tombstones', () => {
    const e = parseUplink(fixture('上行-legacy对端.json'))
    assert.equal(e.caps.legacy, true)
    assert.equal(e.items.length, 4)
    assert.equal(e.tombstones.length, 0, 'tombstones 可选，缺了不该炸')
    // 全部只有 legacy 字段，仍要能读出三类三状态
    assert.deepEqual(e.items.map(readType), ['SITE_ISSUE', 'WORK_TASK', 'WORK_NOTE', 'WORK_TASK'])
    assert.deepEqual(e.items.map(readStatus), ['OPEN', 'FOLLOW_UP', 'OPEN', 'DONE'])
  })

  test('旧 APK 残留：旧位名 ＋ 旧枚举值都要认', () => {
    const e = parseUplink(fixture('上行-旧APK残留-兼容.json'))
    assert.equal(e.caps.canonicalThreeTypes, true, 'canonical_five_types 应被认成三类型')
    assert.deepEqual(e.items.map(readType),
      ['WORK_TASK', 'WORK_NOTE', 'SITE_ISSUE', 'WORK_TASK', 'WORK_TASK'])
    assert.deepEqual(e.items.map(readStatus),
      ['OPEN', 'OPEN', 'FOLLOW_UP', 'FOLLOW_UP', 'DONE'])
  })

  test('信封坏了是**硬失败**，不是记 malformed 继续', () => {
    /* 契约：「信封版本非法仍是整文件硬失败」。
     * 与单条畸形不同——信封坏了说明整个文件不可信。 */
    const bad = (raw: unknown, code: string) => assert.throws(
      () => parseUplink(raw),
      (e: unknown) => { assert.ok(e instanceof EnvelopeError); assert.equal(e.code, code); return true })

    bad(null, 'BAD_ENVELOPE')
    bad([], 'BAD_ENVELOPE')
    bad({ schema_version: '2.0', items: [], recent_closed: [] }, 'BAD_SCHEMA_VERSION')
    bad({ schema_version: '1.0', recent_closed: [] }, 'BAD_ENVELOPE')
    bad({ schema_version: '1.0', items: [], recent_closed: [], tombstones: 'x' }, 'BAD_ENVELOPE')
  })

  test('数组里混进非对象元素会被滤掉，不炸', () => {
    const e = parseUplink({
      schema_version: '1.0', items: [{ id: 'a' }, null, 'x', 42], recent_closed: [],
    })
    assert.equal(e.items.length, 1)
  })
})

describe('照片路径（双端对称）', () => {
  const DATE = '2026-08-13'

  test('规范形态', () => {
    const r = checkPhoto(`${DATE}/原图/sj-1/01.jpg`, DATE, 'sj-1')
    assert.ok(r.ok)
    assert.equal(r.path, `${DATE}/原图/sj-1/01.jpg`)
  })

  test('三种允许的投影', () => {
    assert.ok(checkPhoto(`/工地记录/${DATE}/原图/sj-1/01.jpg`, DATE, 'sj-1').ok)
    assert.ok(checkPhoto('原图/sj-1/01.jpg', DATE, 'sj-1').ok)
    assert.ok(checkPhoto('original/sj-1/01.jpg', DATE, 'sj-1').ok)
  })

  test('`工地记录/...`（无前导斜杠）不是同一命名空间', () => {
    // 契约明确写了这条。看着像笔误，实际是有意的。
    assert.equal(checkPhoto(`工地记录/${DATE}/原图/sj-1/01.jpg`, DATE, 'sj-1').ok, false)
  })

  test('逐条拒绝理由都对得上契约', () => {
    const cases: [unknown, string][] = [
      [42, '非字符串'],
      [null, '非字符串'],
      ['', '空串'],
      [`/etc/passwd`, '裸绝对路径'],
      [`https://x/${DATE}/原图/sj-1/a.jpg`, '含协议头'],
      [`${DATE}/原图/../sj-1/a.jpg`, '含相对段'],
      [`${DATE}//原图/sj-1/a.jpg`, '含空段'],
      [`${DATE}/原图/sj-1/`, '尾部斜杠'],
      [`${DATE}/原图/sj-1/a/b.jpg`, '段数不是4'],
      [`${DATE}/rectify/sj-1/a.jpg`, '第二段不是原图'],
      ['2026-01-01/原图/sj-1/a.jpg', '日期段与业务日不符'],
      [`${DATE}/原图/别的id/a.jpg`, '记录目录与事件不符'],
    ]
    for (const [raw, reason] of cases) {
      const r = checkPhoto(raw, DATE, 'sj-1')
      assert.equal(r.ok, false, `${String(raw)} 应被拒`)
      assert.equal(r.reason, reason, `${String(raw)} 的理由`)
    }
  })

  test('promote 不校验记录目录（按共享引用）', () => {
    // 契约：promote 可保留来源记录目录，不要求等于新任务 id
    assert.ok(checkPhoto(`${DATE}/原图/来源note/01.jpg`, DATE).ok)
  })

  test('一条非法不拖垮整组，但要报出来', () => {
    const r = checkPhotos(
      [`${DATE}/原图/sj-1/a.jpg`, '', `${DATE}/原图/sj-1/b.jpg`], DATE, 'sj-1')
    assert.equal(r.ok.length, 2, '合法兄弟照常解析')
    assert.equal(r.rejected.length, 1, '非法的要报出来 —— 本轮该判部分成功')
    assert.equal(r.rejected[0]!.reason, '空串')
  })

  test('不是数组就当没有照片', () => {
    assert.deepEqual(checkPhotos(undefined, DATE), { ok: [], rejected: [] })
    assert.deepEqual(checkPhotos('x', DATE), { ok: [], rejected: [] })
  })
})

import { basicV2, enabledFeatures, ownCapabilities, readAssertions } from '../src/sync/v2-protocol.ts'

describe('P4-2 S1-01 能力严格布尔与依赖',()=>{
  for(const bad of ['true',[],false,undefined,1,null])test(`非法能力值 ${JSON.stringify(bad)} 不开启`,()=>{
    for(const key of Object.keys(ownCapabilities())) {
      const caps={...ownCapabilities(),[key]:bad}
      if(key==='domain_v1'||key==='my_day_date_v1') {
        assert.equal(basicV2(caps),true)
        assert.equal(enabledFeatures(caps).includes(key),false)
      } else assert.equal(basicV2(caps),false,key)
    }
  })
  for(const bad of [null,[],false,'true',undefined])test(`非对象 capabilities ${JSON.stringify(bad)}`,()=>{assert.equal(basicV2(bad),false);assert.deepEqual(enabledFeatures(bad),[])})
  test('有值缺版本、有版本无值、未协商特性、非法版本及零版本重置都不能借全局戳补齐',()=>{
    for(const [raw,code] of [[{domain:'daily'},'MISSING_FIELD_VERSION'],[{domain_updated_at_ms:1,domain_updated_by:'sj'},'VERSION_WITHOUT_VALUE'],
      [{my_day_date:null,my_day_updated_at_ms:0,my_day_updated_by:'sj'},'INVALID_ZERO_VERSION'],
      [{domain:'daily',domain_updated_at_ms:1.5,domain_updated_by:'sj'},'INVALID_FIELD_VERSION']]) {
      assert.throws(()=>readAssertions(raw as any,['domain_v1','my_day_date_v1']),(e:any)=>e.code===code)
    }
    assert.throws(()=>readAssertions({domain:'daily',domain_updated_at_ms:1,domain_updated_by:'sj'},[]),(e:any)=>e.code==='UNNEGOTIATED_FEATURE')
  })
})
