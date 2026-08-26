/* 阶段 2a：新建 / 改字段 / 删除
 *
 * 重点不在「能不能写进去」，在三件容易漏、**且漏了在本地完全看不出来**的事：
 *
 *   · 改 dueAt / remindAt 有没有抬各自的版本戳（不抬 → 同步接上后被旧值打回）
 *   · 改内容有没有误抬 statusUpdatedAtMs（抬了 → 编辑会被当成生命周期变化）
 *   · 删除有没有同时写墓碑和 delete 事件（漏了 → 手机端那条永远删不掉）
 *
 * 后两类的共同点：**本地看着完全正常**，要等阶段 3 接上同步才发作。
 * 所以只能靠测试守，目验守不住。
 */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { makeHarness, countRows } from './helpers.ts'
import { RpcError } from '../src/rpc.ts'

const expectCode = (fn: () => unknown, code: string) => {
  assert.throws(fn, (e: unknown) => {
    assert.ok(e instanceof RpcError, `应抛 RpcError，实际 ${e}`)
    assert.equal(e.code, code)
    return true
  })
}

describe('新建', () => {
  test('建出来的是 OPEN，带业务日与创建戳', () => {
    const h = makeHarness()
    h.clock.tick(5000)
    const r = h.rpc.dispatch('items.create', { type: 'WORK_TASK', text: '  补测回弹  ' }) as
      { item: { id: string; text: string; status: string; businessDate: string; createdAtMs: number } }

    assert.equal(r.item.text, '补测回弹', '正文应去掉首尾空白')
    assert.equal(r.item.status, 'OPEN')
    assert.equal(r.item.businessDate, h.clock.today())
    assert.equal(r.item.createdAtMs, h.clock.nowMs(), 'id 与时间戳都由 main 铸造')
    assert.ok(r.item.id.startsWith('it-'), '测试里注入的是确定性 id 生成器')
  })

  test('四张表一起动', () => {
    const h = makeHarness()
    h.rpc.dispatch('items.create', { type: 'WORK_TASK', text: 'x' })
    assert.equal(countRows(h.db, 'items'), 1)
    assert.equal(countRows(h.db, 'timeline'), 1, '要有一条 create 时间线')
    assert.equal(countRows(h.db, 'edit_log'), 1, '要有一条审计')
    assert.equal(countRows(h.db, 'sync_outbox'), 1, '要排一个 create 事件')
    assert.equal(
      h.db.get<{ e: string }>('SELECT event AS e FROM sync_outbox').e, 'create')
  })

  test('问题的分类必填 —— 没给就落默认值，不留空', () => {
    /* 契约 03：「SITE_ISSUE 必填，其余两类恒空」。
     * 留空发出去是违约；弹个「先选分类」的框又太碍事。落默认值 + 详情面板可改。 */
    const h = makeHarness()
    const r = h.rpc.dispatch('items.create', { type: 'SITE_ISSUE', text: '临边防护缺失' }) as
      { item: { category?: string } }
    assert.equal(r.item.category, '安全')
  })

  test('待办和记录不该有分类', () => {
    const h = makeHarness()
    for (const type of ['WORK_TASK', 'WORK_NOTE']) {
      const r = h.rpc.dispatch('items.create', { type, text: 'x' }) as { item: { category?: string } }
      assert.equal(r.item.category, undefined, `${type} 的分类应恒空`)
    }
  })

  test('空正文被拒', () => {
    const h = makeHarness()
    expectCode(() => h.rpc.dispatch('items.create', { type: 'WORK_TASK', text: '   ' }), 'BAD_FIELD')
    expectCode(() => h.rpc.dispatch('items.create', { type: 'WORK_TASK', text: '' }), 'BAD_PARAMS')
  })
})

describe('改字段：版本戳各归各', () => {
  test('改截止抬 due 戳，**不**碰 status 戳', () => {
    const h = makeHarness()
    const id = h.seed()
    const s0 = h.db.get<{ v: number }>('SELECT status_updated_at_ms AS v FROM items WHERE id=?', id)!.v
    h.clock.tick(9000)
    h.rpc.dispatch('items.patch', { id, dueAt: '2026-03-01' })

    const row = h.db.get<{ s: number; d: number }>(
      'SELECT status_updated_at_ms AS s, due_updated_at_ms AS d FROM items WHERE id=?', id)!
    assert.equal(row.d, h.clock.nowMs(), 'due 戳必须抬')
    assert.equal(row.s, s0, 'status 戳不许动')
  })

  test('改提醒抬 remind 戳', () => {
    const h = makeHarness()
    const id = h.seed()
    h.clock.tick(9000)
    h.rpc.dispatch('items.patch', { id, remindAt: '2026-03-01T08:00:00+08:00' })
    assert.equal(
      h.db.get<{ v: number }>('SELECT remind_updated_at_ms AS v FROM items WHERE id=?', id)!.v,
      h.clock.nowMs())
  })

  test('提醒写入统一 UTC ISO，非法时刻在 RPC 边界拒绝', () => {
    const h = makeHarness()
    const id = h.seed()
    h.rpc.dispatch('items.patch', { id, remindAt: '2026-03-01 09:00' })
    assert.equal(
      h.db.get<{ v: string }>('SELECT remind_at AS v FROM items WHERE id=?', id)!.v,
      '2026-03-01T01:00:00.000Z',
    )
    expectCode(() => h.rpc.dispatch('items.patch', { id, remindAt: '2026-02-30 09:00' }), 'BAD_PARAMS')
  })

  test('改正文一个版本戳都不抬', () => {
    // 契约 03 原话：「内容/管理编辑不得抬升该戳」
    const h = makeHarness()
    const id = h.seed({ dueAt: '2026-02-10' })
    const b = h.db.get<{ s: number; d: number | null }>(
      'SELECT status_updated_at_ms AS s, due_updated_at_ms AS d FROM items WHERE id=?', id)!
    h.clock.tick(9000)
    h.rpc.dispatch('items.patch', { id, text: '改过的标题' })

    const a = h.db.get<{ s: number; d: number | null; u: number }>(
      'SELECT status_updated_at_ms AS s, due_updated_at_ms AS d, updated_at_ms AS u FROM items WHERE id=?', id)!
    assert.equal(a.s, b.s, 'status 戳不许动')
    assert.equal(a.d, b.d, 'due 戳不许动')
    assert.equal(a.u, h.clock.nowMs(), 'updated_at_ms 该动')
  })

  test('一次改多个字段 → 多个下行事件，不合并', () => {
    /* 正文走 create（那是「完整状态」不是「新建」），截止走 due。
     * 协议里没有「编辑」事件，合并成一个是想当然。 */
    const h = makeHarness()
    const id = h.seed()
    h.rpc.dispatch('items.patch', { id, text: '新标题', dueAt: '2026-03-01' })
    const events = h.db.all<{ e: string }>('SELECT event AS e FROM sync_outbox ORDER BY id')
      .map(r => r.e).sort()
    assert.deepEqual(events, ['create', 'due'])
  })

  test('本地字段不下行', () => {
    const h = makeHarness()
    const id = h.seed()
    h.rpc.dispatch('items.patch', { id, priority: 'high', note: '备注', tags: ['技术'] })
    assert.equal(countRows(h.db, 'sync_outbox'), 0,
      '优先级 / 备注 / 标签都是电脑本地字段（00 §四），手机端不该看到')
  })

  test('priority 的 high/normal 编码与 batch 共用 NULL 语义', () => {
    const h = makeHarness()
    const ids = [h.seed(), h.seed()]

    h.rpc.dispatch('items.patch', { id: ids[0], priority: 'high' })
    assert.equal(h.db.get<{ p: string | null }>('SELECT priority AS p FROM items WHERE id=?', ids[0])!.p, 'high')
    h.rpc.dispatch('items.patch', { id: ids[0], priority: 'normal' })
    assert.equal(h.db.get<{ p: string | null }>('SELECT priority AS p FROM items WHERE id=?', ids[0])!.p, null)
    h.rpc.dispatch('items.batch', { ids, op: 'priority', priority: 'high' })
    assert.deepEqual(
      h.db.all<{ id: string; p: string | null }>('SELECT id, priority AS p FROM items ORDER BY id')
        .map(row => row.p),
      ['high', 'high'],
    )
    h.rpc.dispatch('items.batch', { ids, op: 'priority', priority: 'normal' })
    assert.deepEqual(
      h.db.all<{ p: string | null }>('SELECT priority AS p FROM items ORDER BY id').map(row => row.p),
      [null, null],
    )
    expectCode(() => h.rpc.dispatch('items.patch', { id: ids[0], priority: null }), 'BAD_PARAMS')
  })

  test('值没变就不写，别把审计日志淹掉', () => {
    const h = makeHarness()
    const id = h.seed({ text: '原文' })
    expectCode(() => h.rpc.dispatch('items.patch', { id, text: '原文' }), 'NO_CHANGE')
    assert.equal(countRows(h.db, 'edit_log'), 0)
  })

  test('给记录设分类被拒', () => {
    const h = makeHarness()
    const id = h.seed({ type: 'WORK_NOTE' })
    expectCode(() => h.rpc.dispatch('items.patch', { id, category: '安全' }), 'BAD_FIELD')
  })

  test('协议版本戳不在白名单里，传了直接拒', () => {
    /* 这条是安全边界：版本戳只能由 main 铸造（`01-架构` §3.1）。
     * 让 renderer 传进来等于把铸造权还回去了。 */
    const h = makeHarness()
    const id = h.seed()
    for (const bad of [
      { id, statusUpdatedAtMs: 999 },
      { id, status: 'DONE' },
      { id, canonical_status: 'DONE' },
      { id, createdAtMs: 1 },
      { id, photos: ['x.jpg'] },
    ]) {
      expectCode(() => h.rpc.dispatch('items.patch', bad), 'BAD_PARAMS')
    }
  })

  test('越界的枚举与超长文本被拒', () => {
    const h = makeHarness()
    const id = h.seed()
    expectCode(() => h.rpc.dispatch('items.patch', { id, category: '待确认' }), 'BAD_PARAMS')
    expectCode(() => h.rpc.dispatch('items.patch', { id, severity: '严重' }), 'BAD_PARAMS')
    expectCode(() => h.rpc.dispatch('items.patch', { id, dueAt: '2026/03/01' }), 'BAD_PARAMS')
    expectCode(() => h.rpc.dispatch('items.patch', { id, text: 'x'.repeat(5001) }), 'BAD_PARAMS')
    expectCode(() => h.rpc.dispatch('items.patch', { id, repeat: { kind: '每周' } }), 'BAD_PARAMS')
    expectCode(() => h.rpc.dispatch('items.patch', { id, repeat: { kind: 'custom' } }), 'BAD_PARAMS')
  })

  test('重复规则能设进去', () => {
    const h = makeHarness()
    const id = h.seed()
    h.rpc.dispatch('items.patch', { id, repeat: { kind: 'custom', everyDays: 3 } })
    const r = h.rpc.dispatch('items.get', { id }) as { repeat?: { kind: string; everyDays: number } }
    assert.deepEqual(r.repeat, { kind: 'custom', everyDays: 3 })
  })
})

describe('删除：三件事必须同事务', () => {
  test('删行 ＋ 墓碑 ＋ delete 事件，一个都不能少', () => {
    /* 少任何一件，同步接上之后手机端那条就删不掉了。
     * **本地完全看不出来**——本地看着确实没了。 */
    const h = makeHarness()
    const id = h.seed({ type: 'SITE_ISSUE', text: '要删的' })

    h.rpc.dispatch('items.delete', { id })

    assert.equal(countRows(h.db, 'items'), 0, '行要删掉')
    const tomb = h.db.get<{ t: string; o: string }>(
      'SELECT last_known_type AS t, origin AS o FROM mobile_tombstones WHERE item_id=?', id)
    assert.ok(tomb, '必须写墓碑')
    assert.equal(tomb.t, 'SITE_ISSUE', '墓碑要记住类型 —— 行没了就问不到了')
    assert.equal(tomb.o, 'pc')

    const ev = h.db.get<{ e: string; p: string }>(
      'SELECT event AS e, payload AS p FROM sync_outbox WHERE item_id=?', id)
    assert.ok(ev, '必须排 delete 事件')
    assert.equal(ev.e, 'delete')
    const payload = JSON.parse(ev.p) as Record<string, unknown>
    assert.equal(payload['last_known_type'], 'SITE_ISSUE',
      'payload 必须自带墓碑字段 —— 行马上就没了，阶段 3 发送时捞不到')
    assert.equal(payload['origin'], 'pc')
    assert.ok(typeof payload['deleted_at_ms'] === 'number')
  })

  test('outbox 必须写在删行之前（timeline 有级联删除）', () => {
    // 顺序反了的话，DELETE 会先把时间线级联清掉，而 outbox 那条也可能受影响
    const h = makeHarness()
    const id = h.seed()
    h.rpc.dispatch('items.delete', { id })
    assert.equal(countRows(h.db, 'sync_outbox'), 1, 'delete 事件必须活下来')
    assert.equal(countRows(h.db, 'timeline'), 0, '时间线随行级联删除')
  })

  test('审计留得住 —— 删了也要知道删的是什么', () => {
    const h = makeHarness()
    const id = h.seed({ text: '被删的那条' })
    h.rpc.dispatch('items.delete', { id })
    const log = h.db.get<{ op: string; old: string }>(
      "SELECT op, old_value AS old FROM edit_log WHERE item_id=? AND op='delete'", id)
    assert.ok(log)
    assert.equal(log.old, '被删的那条', 'edit_log 要留下正文，否则删完就查无此事')
  })

  test('删不存在的条目 → NOT_FOUND，且什么都没写', () => {
    const h = makeHarness()
    expectCode(() => h.rpc.dispatch('items.delete', { id: '不存在' }), 'NOT_FOUND')
    assert.equal(countRows(h.db, 'mobile_tombstones'), 0)
    assert.equal(countRows(h.db, 'sync_outbox'), 0)
  })

  test('重复删同一条不炸（墓碑 upsert）', () => {
    const h = makeHarness()
    const id = h.seed()
    h.rpc.dispatch('items.delete', { id })
    expectCode(() => h.rpc.dispatch('items.delete', { id }), 'NOT_FOUND')
    assert.equal(countRows(h.db, 'mobile_tombstones'), 1)
  })
})

describe('新建 → 改 → 删 走一圈', () => {
  test('全程 revision 单调递增，广播次数对得上', () => {
    const h = makeHarness()
    const r = h.rpc.dispatch('items.create', { type: 'WORK_TASK', text: '走一圈' }) as
      { item: { id: string } }
    h.rpc.dispatch('items.patch', { id: r.item.id, note: '加个备注' })
    h.rpc.dispatch('items.toggleDone', { id: r.item.id })
    h.rpc.dispatch('items.delete', { id: r.item.id })

    assert.deepEqual(h.broadcasts, [1, 2, 3, 4])
    assert.equal(countRows(h.db, 'items'), 0)
    assert.equal(countRows(h.db, 'mobile_tombstones'), 1)
  })
})
