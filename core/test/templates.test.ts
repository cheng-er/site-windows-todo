/* 模板 —— 固定检查清单一键建多条
 *
 * 最要紧的一条在 `apply`：**它必须走 ItemService，不能图快直接 INSERT**。
 * 绕开 service 的话时间线、发件箱、edit_log 全都不会写——
 * 现象是「模板建出来的条目手机端永远收不到」，而界面上一切正常。
 * 这种错查起来极慢，所以直接钉住行数。
 */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { makeHarness, countRows } from './helpers.ts'

describe('增删改查', () => {
  test('存了能读回来', () => {
    const h = makeHarness()
    const t = h.templates.save({ name: '每日开工检查', rows: [
      { type: 'SITE_ISSUE', text: '临边防护', category: '安全' },
      { type: 'WORK_TASK', text: '交底签字' },
    ] })
    const back = h.templates.list()
    assert.equal(back.length, 1)
    assert.deepEqual(back[0], t)
    assert.equal(back[0]!.rows.length, 2)
  })

  test('同 id 是覆盖不是追加', () => {
    const h = makeHarness()
    const t = h.templates.save({ name: 'A', rows: [{ type: 'WORK_TASK', text: 'x' }] })
    h.templates.save({ id: t.id, name: 'A 改', rows: [{ type: 'WORK_TASK', text: 'y' }] })
    assert.equal(h.templates.list().length, 1)
    assert.equal(h.templates.list()[0]!.name, 'A 改')
  })

  test('删掉不存在的报 NOT_FOUND', () => {
    const h = makeHarness()
    assert.throws(() => h.templates.remove('没有这个'), /不存在/)
  })

  test('空名字、空清单都拒', () => {
    const h = makeHarness()
    assert.throws(() => h.templates.save({ name: '  ', rows: [{ type: 'WORK_TASK', text: 'x' }] }))
    assert.throws(() => h.templates.save({ name: 'A', rows: [] }))
  })

  test('**meta 里是坏 JSON 时退化成空列表**，不能把设置页打不开', () => {
    const h = makeHarness()
    h.db.run("INSERT INTO meta (k,v) VALUES ('templates','{不是数组')")
    assert.deepEqual(h.templates.list(), [])
  })

  test('形状不对的条目被过滤掉（手改过、旧版本写的）', () => {
    const h = makeHarness()
    h.db.run("INSERT INTO meta (k,v) VALUES ('templates',?)", JSON.stringify([
      { id: 'ok', name: '好的', rows: [{ type: 'WORK_TASK', text: 'x' }] },
      { id: 'bad1', name: '缺 rows' },
      { id: 'bad2', name: '类型不认识', rows: [{ type: 'NOPE', text: 'x' }] },
    ]))
    assert.deepEqual(h.templates.list().map(t => t.id), ['ok'])
  })
})

describe('应用模板', () => {
  test('**走 ItemService**：条目 / 时间线 / 发件箱 一条都不能少', () => {
    const h = makeHarness()
    const before = {
      items: countRows(h.db, 'items'),
      timeline: countRows(h.db, 'timeline'),
      outbox: countRows(h.db, 'sync_outbox'),
      edit: countRows(h.db, 'edit_log'),
    }
    const t = h.templates.save({ name: '三条', rows: [
      { type: 'SITE_ISSUE', text: '一', category: '安全' },
      { type: 'WORK_TASK', text: '二' },
      { type: 'WORK_NOTE', text: '三' },
    ] })
    const r = h.templates.apply(t.id, h.svc)

    assert.equal(r.created.length, 3)
    assert.deepEqual(r.failed, [])
    assert.equal(countRows(h.db, 'items') - before.items, 3)
    assert.equal(countRows(h.db, 'timeline') - before.timeline, 3, '时间线要跟着写')
    assert.equal(countRows(h.db, 'sync_outbox') - before.outbox, 3, '**发件箱要跟着写**，否则手机永远收不到')
    assert.equal(countRows(h.db, 'edit_log') - before.edit, 3, '审计要跟着写')
  })

  test('分类跟着带过去', () => {
    const h = makeHarness()
    const t = h.templates.save({ name: 'x', rows: [{ type: 'SITE_ISSUE', text: '临边', category: '安全' }] })
    const id = h.templates.apply(t.id, h.svc).created[0]!
    assert.equal(h.svc.get(id)?.category, '安全')
  })

  test('**中途失败不回滚已建的**', () => {
    /* 建到第三条坏了，前两条留着比全撤了好——
     * 用户看到「建了 2 条、第 3 条失败」能自己补；全撤了他得从头再来。 */
    const h = makeHarness()
    const t = h.templates.save({ name: 'x', rows: [
      { type: 'WORK_TASK', text: '一' },
      { type: 'WORK_TASK', text: '二' },
      { type: 'WORK_TASK', text: '三' },
    ] })
    let n = 0
    const flaky = {
      setDomain: (id: string, domain: 'work' | 'daily') => h.svc.setDomain(id, domain),
      create: (input: Parameters<typeof h.svc.create>[0]) => {
        if (++n === 3) throw new Error('模拟失败')
        return h.svc.create(input)
      },
    }
    const r = h.templates.apply(t.id, flaky)
    assert.equal(r.created.length, 2, '前两条要留着')
    assert.equal(r.failed.length, 1)
    assert.match(r.failed[0]!, /三/, '失败的那条要说清是哪条')
  })

  test('模板不存在时报 NOT_FOUND，不建任何东西', () => {
    const h = makeHarness()
    const before = countRows(h.db, 'items')
    assert.throws(() => h.templates.apply('没有', h.svc), /不存在/)
    assert.equal(countRows(h.db, 'items'), before)
  })
})

describe('v4 polish 11：模板归属与安排', () => {
  test('归属写失败只回滚该条，不留下错误归属的事项、审计或发件箱；成功条保留', () => {
    const h = makeHarness()
    const template = h.templates.save({ name: '归属失败', rows: [{ type: 'WORK_TASK', text: '成功条' }, { type: 'WORK_TASK', text: '失败条' }] })
    const result = h.templates.apply(template.id, {
      create: input => h.svc.create(input),
      setDomain: (id, domain) => {
        if (h.svc.get(id).text === '失败条') throw new Error('测试归属写失败')
        return h.svc.setDomain(id, domain)
      },
    }, 'daily')
    assert.equal(result.created.length, 1)
    assert.deepEqual(result.failed, ['失败条：操作没有完成，请重试。'])
    assert.deepEqual(h.svc.list().map(it => [it.text, it.domain]), [['成功条', 'daily']])
    /* 新建先出 create（当时还是工程）；改日常再出 domain。失败条整笔回滚，两张表都只有成功条。 */
    assert.deepEqual(h.db.all<{ event: string }>('SELECT event FROM sync_outbox ORDER BY id').map(r => r.event), ['create', 'domain'])
    assert.deepEqual(h.db.all<{ item_id: string }>('SELECT DISTINCT item_id FROM sync_outbox').map(r => r.item_id), result.created)
    assert.equal(countRows(h.db, 'timeline'), 2)
    /* create 一行；setDomain 记下归属、版本、作者、主张。归属不抬共享 updatedAtMs。 */
    assert.deepEqual(h.db.all<{ field: string | null }>('SELECT field FROM edit_log ORDER BY id').map(r => r.field),
      [null, 'domain', 'domainUpdatedAtMs', 'domainUpdatedBy', 'domainAsserted'])
    const kept = h.svc.get(result.created[0]!)!
    assert.equal(kept.updatedAtMs, kept.createdAtMs)
    assert.deepEqual(h.db.all<{ item_id: string }>('SELECT DISTINCT item_id FROM edit_log').map(r => r.item_id), result.created)
  })
  test('日常建待办和记录归日常，问题仍归工程；均不设哪天做', () => {
    const h = makeHarness()
    const t = h.templates.save({ name: '混合', rows: [{ type: 'WORK_TASK', text: '待办' }, { type: 'WORK_NOTE', text: '记录' }, { type: 'SITE_ISSUE', text: '问题', category: '安全' }] })
    const r = h.rpc.dispatch('templates.apply', { id: t.id, domain: 'daily' }) as { created: string[] }
    assert.deepEqual(r.created.map(id => h.svc.get(id)!.domain), ['daily', 'daily', 'work'])
    assert.ok(r.created.every(id => !h.svc.get(id)!.myDayDate))
    assert.ok(r.created.every(id => h.svc.get(id)!.businessDate === h.clock.today()))
  })
  test('全部按工程、缺省维持工程；非法归属拒绝且不创建', () => {
    const h = makeHarness()
    const t = h.templates.save({ name: '待办', rows: [{ type: 'WORK_TASK', text: '模板条目' }] })
    for (const domain of ['all', undefined]) {
      const r = h.rpc.dispatch('templates.apply', { id: t.id, domain }) as { created: string[] }
      assert.equal(h.svc.get(r.created[0]!)!.domain, 'work')
      assert.equal(h.svc.get(r.created[0]!)!.myDayDate, undefined)
    }
    const before = countRows(h.db, 'items')
    assert.throws(() => h.rpc.dispatch('templates.apply', { id: t.id, domain: 'bad' }))
    assert.equal(countRows(h.db, 'items'), before)
  })
})
