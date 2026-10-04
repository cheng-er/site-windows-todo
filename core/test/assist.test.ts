/* 页边 AI 助手（P2 线 D1）—— service + RPC 接线测试
 *
 * 假网关，不发真请求。重点盯四件事：
 *   1. 没配好 = 零请求（一个请求都不许发出去）；
 *   2. AI 说的不算数：id 不在发出集合里就丢，up/down 对不上现状就丢，
 *      plan 日期越界就丢，理由一律截 40 字；
 *   3. 发出去的内容严格按 scope：title 关了一个字都不许出现；
 *      步骤/备注/时间线**开着也不发**；
 *   4. RPC 两条都是 local-only 且不带 AI 标记。
 */

import { describe, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { makeHarness, type Harness } from './helpers.ts'
import { assistMyDayFirst, assistQuadCheckup, type AssistDeps } from '../src/service/assist.ts'
import type { AiContentScope, AiFacade, AiGateway, AiGatewayRequest } from '../src/service/ai-gateway.ts'
import type { CompleteResult, Purpose } from '../src/ai/types.ts'
import type { Db } from '../src/db.ts'
import { FilterService } from '../src/service/filters.ts'
import { TemplateService } from '../src/service/templates.ts'
import { METHODS, Rpc, RpcError } from '../src/rpc.ts'

const DAY = '2026-02-02'   // FakeClock 的业务日

function harness(t: TestContext): Harness {
  const h = makeHarness()
  t.after(() => h.db.close())
  return h
}

/* helpers.ts 的 seed 不写 priority/domain/remind_at 这几列，这里补一刀。 */
function seed(h: Harness, p: {
  id?: string; text?: string; type?: string; status?: string
  dueAt?: string; myDayDate?: string
  priority?: 'high' | 'normal'; domain?: 'work' | 'daily'; remindAt?: string
  businessDate?: string; updatedAtMs?: number
} = {}): string {
  const id = h.seed({
    id: p.id, text: p.text, type: p.type, status: p.status,
    dueAt: p.dueAt ?? null, myDayDate: p.myDayDate ?? null,
  })
  h.db.run(
    'UPDATE items SET priority = ?, domain = ?, remind_at = ?, business_date = ?, updated_at_ms = ? WHERE id = ?',
    p.priority === 'high' ? 'high' : null, p.domain ?? 'work', p.remindAt ?? null,
    p.businessDate ?? '2026-02-01', p.updatedAtMs ?? 1000, id,
  )
  return id
}

interface Call { purpose: Purpose; req: AiGatewayRequest }

class FakeAi implements AiGateway {
  calls: Call[] = []
  result: CompleteResult = { ok: true, provider: '测试商', providerId: 'p1', model: 'm-1', ms: 5, json: {} }
  scope: AiContentScope = { title: true, steps: false, note: false, timeline: false }
  on = true
  available(): boolean { return this.on }
  complete(purpose: Purpose, req: AiGatewayRequest): Promise<CompleteResult> {
    this.calls.push({ purpose, req })
    return Promise.resolve(this.result)
  }
  contentScope(): AiContentScope { return this.scope }
}

const deps = (h: Harness, ai: FakeAi | null): AssistDeps => ({ items: h.svc, ai })

const snapshot = (db: Db): unknown =>
  db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .map(({ name }) => ({ name, rows: db.all(`SELECT * FROM ${name} ORDER BY rowid`) }))

/** 带 AI 门面的 Rpc（makeHarness 没接 ai）。 */
function aiRpc(h: Harness, ai: FakeAi | null) {
  return new Rpc({
    items: h.svc,
    filters: new FilterService(h.db, () => 'f-x'),
    templates: new TemplateService(h.db, () => 't-x'),
    sync: null, saveFile: null, remote: null,
    ai: ai as unknown as AiFacade,
  }, rev => h.broadcasts.push(rev))
}

describe('assist.myDayFirst', () => {
  test('AI 没接 / available 不过：零请求，回 not-configured', async t => {
    const h = harness(t)
    seed(h, { id: 'a', myDayDate: DAY })
    const ai = new FakeAi()
    assert.deepEqual(await assistMyDayFirst(deps(h, null), { day: DAY, domain: 'all' }),
      { ok: false, reason: 'not-configured' })
    ai.on = false
    assert.deepEqual(await assistMyDayFirst(deps(h, ai), { day: DAY, domain: 'all' }),
      { ok: false, reason: 'not-configured' })
    assert.equal(ai.calls.length, 0, '一个请求都不许发')
  })

  test('AI 调用失败：回 failed，原始说明带上', async t => {
    const h = harness(t)
    const ai = new FakeAi()
    ai.result = { ok: false, reason: 'http', message: 'HTTP 500：服务报错' }
    const r = await assistMyDayFirst(deps(h, ai), { day: DAY, domain: 'all' })
    assert.deepEqual(r, { ok: false, reason: 'failed', error: 'HTTP 500：服务报错' })
  })

  test('用 deep 用途；载荷只含结构字段；池子划分对', async t => {
    const h = harness(t)
    const a = seed(h, { id: 'a', myDayDate: DAY, priority: 'high', text: '修楼梯' })
    seed(h, { id: 'b', myDayDate: DAY, text: '买钉子' })
    seed(h, { id: 'e', dueAt: '2026-02-01', text: '逾期的' })                    // 自动进今天；不进候选
    seed(h, { id: 'f', dueAt: '2026-02-01', myDayDate: DAY, text: '逾期已排' })  // 在今天，不进候选
    seed(h, { id: 'g', text: '没排没截止' })                                     // 都不在
    seed(h, { id: 'c1', myDayDate: '2026-02-01', text: '以前排过没做完' })        // 候选：排过没做完
    seed(h, { id: 'c2', dueAt: '2026-02-03', text: '明天截止' })                  // 候选：明天
    seed(h, { id: 'c3', dueAt: '2026-02-04', text: '后天截止' })                  // 候选：后天
    seed(h, { id: 'c4', dueAt: '2026-02-05', text: '大后天截止' })                // 都不是
    seed(h, { id: 'c5', myDayDate: '2026-02-01', status: 'DONE', text: '排过做完了' }) // done 不进
    seed(h, { id: 'note', type: 'WORK_NOTE', myDayDate: DAY, text: '随手记' })   // 不进池
    seed(h, { id: 'done', myDayDate: DAY, status: 'DONE', text: '做完了' })      // 不进池
    seed(h, { id: 'other', myDayDate: DAY, domain: 'daily', text: '另一侧' })

    const ai = new FakeAi()
    ai.result = { ok: true, provider: 'P', providerId: 'p', model: 'M', ms: 1, json: { first: [], addToday: [] } }
    const r = await assistMyDayFirst(deps(h, ai), { day: DAY, domain: 'work' })
    assert.equal(r.ok, true)
    assert.equal(ai.calls.length, 1)
    assert.equal(ai.calls[0]!.purpose, 'deep')

    const body = JSON.parse(ai.calls[0]!.req.messages.at(-1)!.content) as {
      today: string
      todo: { id: string; title?: string; type: string; overdue: boolean }[]
      notToday: { id: string }[]
    }
    assert.equal(body.today, DAY)
    /* domain=work：daily 的被滤掉；note/done/没排的都不进 todo。
     * 「还没排进今天」（D-1b）= 排过没做完的 + 明后天截止的，和 todo 互斥。 */
    assert.deepEqual(body.todo.map(x => x.id).toSorted(), [a, 'b', 'e', 'f'].toSorted())
    assert.deepEqual(body.notToday.map(x => x.id).toSorted(), ['c1', 'c2', 'c3'].toSorted())
    /* 互斥钉死：同一 id 不许两边都出现 */
    const todoIds = new Set(body.todo.map(x => x.id))
    assert.ok(body.notToday.every(x => !todoIds.has(x.id)), '候选集与今天待办相交')
    const row = body.todo.find(x => x.id === a)!
    assert.equal(row.type, 'task')
    assert.equal(row.overdue, false)
    assert.equal(row.title, '修楼梯')
    /* 载荷键白名单：只有结构字段 + title，多一个键都是事故 */
    const ALLOWED = new Set(['id', 'type', 'domain', 'priority', 'dueAt', 'planDate', 'overdue', 'ageDays', 'idleDays', 'hasReminder', 'title'])
    for (const x of [...body.todo, ...body.notToday]) {
      for (const k of Object.keys(x)) assert.ok(ALLOWED.has(k), `载荷里多余的键 ${k}`)
    }
  })

  test('title 关掉时请求体里一个字标题都不出现', async t => {
    const h = harness(t)
    seed(h, { id: 'a', myDayDate: DAY, text: '绝密标题-修楼梯扶手' })
    seed(h, { id: 'e', dueAt: '2026-02-01', text: '绝密标题-逾期的事' })
    const ai = new FakeAi()
    ai.scope = { title: false, steps: false, note: false, timeline: false }
    await assistMyDayFirst(deps(h, ai), { day: DAY, domain: 'all' })
    const raw = JSON.stringify(ai.calls[0]!.req)
    assert.ok(!raw.includes('绝密标题'), `标题泄漏：${raw}`)
    assert.ok(!raw.includes('"title"'), `不该有 title 键：${raw}`)
  })

  test('步骤/备注/时间线即使开着也不发', async t => {
    const h = harness(t)
    seed(h, { id: 'a', myDayDate: DAY, text: '有步骤的事' })
    h.db.run("UPDATE items SET note = '绝密备注内容' WHERE id = 'a'")
    const ai = new FakeAi()
    ai.scope = { title: true, steps: true, note: true, timeline: true }   // 全开着
    await assistMyDayFirst(deps(h, ai), { day: DAY, domain: 'all' })
    const raw = JSON.stringify(ai.calls[0]!.req)
    assert.ok(!raw.includes('绝密备注'), `备注泄漏：${raw}`)
    for (const k of ['"steps"', '"note"', '"timeline"', '"photos"']) {
      assert.ok(!raw.includes(k), `不该有 ${k}：${raw}`)
    }
  })

  test('返回的 id 不在各自集合里就丢；超量截断', async t => {
    const h = harness(t)
    seed(h, { id: 'a', myDayDate: DAY })
    seed(h, { id: 'b', myDayDate: DAY })
    seed(h, { id: 'c', myDayDate: DAY })
    seed(h, { id: 'd', myDayDate: DAY })
    const e = seed(h, { id: 'e', myDayDate: '2026-02-01' })   // 以前排过没做完 = 候选
    seed(h, { id: 'h', text: '没排的' })
    const ai = new FakeAi()
    ai.result = {
      ok: true, provider: 'P', providerId: 'p', model: 'M', ms: 1,
      json: {
        first: [
          { id: 'a', reason: '先做' }, { id: 'h', reason: '不在集合' }, { id: 'b', reason: 42 },
          { id: 'a', reason: '重复' }, { id: 'c', reason: 'c' }, { id: 'd', reason: '超量' },
        ],
        addToday: [
          { id: 'a', reason: '不是候选的' }, { id: 'e', reason: '排过没做完' }, { id: 'ghost', reason: '编的' },
        ],
      },
    }
    const r = await assistMyDayFirst(deps(h, ai), { day: DAY, domain: 'all' })
    assert.ok(r.ok)
    if (!r.ok) return
    assert.deepEqual(r.first.map(x => x.id), ['a', 'b', 'c'], 'h/重复/超量都该丢')
    assert.deepEqual(r.first[1]!.reason, '', 'reason 不是字符串按空处理')
    assert.deepEqual(r.addToday.map(x => x.id), [e], '只有候选集的能进 addToday')
    assert.equal(r.provider, 'P')
    assert.equal(r.model, 'M')
  })

  test('first 与 addToday 不相交：AI 把候选塞进 first 也进不来', async t => {
    const h = harness(t)
    seed(h, { id: 'a', myDayDate: DAY })
    seed(h, { id: 'b', myDayDate: DAY })
    const c = seed(h, { id: 'c', dueAt: '2026-02-03' })   // 候选（明天截止）
    const ai = new FakeAi()
    ai.result = {
      ok: true, provider: 'P', providerId: 'p', model: 'M', ms: 1,
      json: {
        /* 候选 id 想混进 first 会被 todo 集合拦掉；todo id 混进 addToday 被候选集拦掉 */
        first: [{ id: 'a', reason: 'x' }, { id: c, reason: '不是今天的' }],
        addToday: [{ id: 'a', reason: '不是候选' }, { id: c, reason: '合格' }],
      },
    }
    const r = await assistMyDayFirst(deps(h, ai), { day: DAY, domain: 'all' })
    assert.ok(r.ok)
    if (!r.ok) return
    assert.deepEqual(r.first.map(x => x.id), ['a'])
    assert.deepEqual(r.addToday.map(x => x.id), [c])
    assert.ok(!r.first.some(x => r.addToday.some(y => y.id === x.id)), 'first ∩ addToday 必须为空')
  })

  test('理由截到 40 字', async t => {
    const h = harness(t)
    seed(h, { id: 'a', myDayDate: DAY })
    const ai = new FakeAi()
    ai.result = { ok: true, provider: 'P', providerId: 'p', model: 'M', ms: 1, json: {
      first: [{ id: 'a', reason: '理'.repeat(60) }], addToday: [],
    } }
    const r = await assistMyDayFirst(deps(h, ai), { day: DAY, domain: 'all' })
    assert.ok(r.ok)
    if (!r.ok) return
    assert.equal(r.first[0]!.reason.length, 40)
  })

  test('上限先分池再截：无关项挤不掉今天待办（R1-I3 / 复验 P4）', async t => {
    const h = harness(t)
    /* 60 条无关的 high：既不是今天待办也不是候选。如果先对整个池截 60 再分池，
     * 它们会把真正的今天待办挤出去——复验 P4 就是这么打穿的。 */
    for (let i = 0; i < 60; i++) seed(h, { id: `irr${String(i).padStart(2, '0')}`, priority: 'high' })
    seed(h, { id: 'a', myDayDate: DAY })
    seed(h, { id: 'b', myDayDate: DAY })
    seed(h, { id: 'c', myDayDate: DAY })
    const ai = new FakeAi()
    ai.result = { ok: true, provider: 'P', providerId: 'p', model: 'M', ms: 1, json: { first: [], addToday: [] } }
    const r = await assistMyDayFirst(deps(h, ai), { day: DAY, domain: 'all' })
    assert.ok(r.ok)
    const body = JSON.parse(ai.calls[0]!.req.messages.at(-1)!.content) as {
      todo: { id: string }[]; notToday: { id: string }[]
    }
    assert.deepEqual(body.todo.map(x => x.id).toSorted(), ['a', 'b', 'c'],
      '今天待办一条都不许被截掉')
    assert.deepEqual(body.notToday, [], '无关项本就不在候选里')
  })

  test('上限 60 作用于两池并集：todo + 候选一起截，排序规则同四象限（R1-I3）', async t => {
    const h = harness(t)
    /* 3 条今天待办（逾期，排最前）+ 70 条候选（以前排过没做完）→ 并集 73，截到 60。
     * todo 全保住；候选按「逾期→7天内→重要→最近更新」排队，挤掉队尾。 */
    for (const id of ['a', 'b', 'c']) seed(h, { id, myDayDate: DAY, dueAt: '2026-02-01' })
    for (let i = 0; i < 70; i++) {
      seed(h, { id: `cand${String(i).padStart(2, '0')}`, myDayDate: '2026-02-01', updatedAtMs: 2000 + i })
    }
    const ai = new FakeAi()
    ai.result = { ok: true, provider: 'P', providerId: 'p', model: 'M', ms: 1, json: { first: [], addToday: [] } }
    await assistMyDayFirst(deps(h, ai), { day: DAY, domain: 'all' })
    const body = JSON.parse(ai.calls[0]!.req.messages.at(-1)!.content) as {
      todo: { id: string }[]; notToday: { id: string }[]
    }
    assert.equal(body.todo.length + body.notToday.length, 60, '并集必须截到 60')
    assert.deepEqual(body.todo.map(x => x.id).toSorted(), ['a', 'b', 'c'], '今天待办排最前，全保住')
    assert.equal(body.notToday.length, 57)
    /* 候选全都不紧急不重要，按最近更新排——最新的 cand69 该在，最旧的 cand00~12 被挤掉 */
    const sent = new Set(body.notToday.map(x => x.id))
    assert.ok(sent.has('cand69') && sent.has('cand13'), '最近更新的候选该留下')
    assert.ok(!sent.has('cand00') && !sent.has('cand12'), '最旧的候选该被截掉')
  })
})

describe('assist.quadCheckup', () => {
  test('没配好零请求；失败透传', async t => {
    const h = harness(t)
    const ai = new FakeAi()
    assert.deepEqual(await assistQuadCheckup(deps(h, null), { day: DAY, domain: 'all' }),
      { ok: false, reason: 'not-configured' })
    ai.on = false
    assert.deepEqual(await assistQuadCheckup(deps(h, ai), { day: DAY, domain: 'all' }),
      { ok: false, reason: 'not-configured' })
    ai.on = true
    ai.result = { ok: false, reason: 'timeout', message: '超时：没等到回应' }
    assert.deepEqual(await assistQuadCheckup(deps(h, ai), { day: DAY, domain: 'all' }),
      { ok: false, reason: 'failed', error: '超时：没等到回应' })
    assert.equal(ai.calls.length, 1)
    assert.equal(ai.calls[0]!.purpose, 'fast')
  })

  test('up/down 对不上现状、plan 越界、id 不在集合：逐条丢', async t => {
    const h = harness(t)
    const hi = seed(h, { id: 'hi', priority: 'high' })
    const lo = seed(h, { id: 'lo', priority: 'normal' })
    const free = seed(h, { id: 'free', priority: 'normal' })
    seed(h, { id: 'planned', myDayDate: '2026-02-05' })
    const ai = new FakeAi()
    ai.result = { ok: true, provider: 'P', providerId: 'p', model: 'M', ms: 1, json: {
      suggestions: [
        { kind: 'up', id: hi, reason: '已重要还给 up', date: null },
        { kind: 'up', id: lo, reason: '合格 up', date: null },
        { kind: 'down', id: lo, reason: '同 id 重复 + 不重要给 down', date: null },
        { kind: 'down', id: hi, reason: '合格 down', date: null },
        { kind: 'plan', id: 'free', reason: '昨天', date: '2026-02-01' },
        { kind: 'plan', id: 'free', reason: '越界', date: '2026-02-20' },
        { kind: 'plan', id: 'free', reason: '坏格式', date: '明天' },
        { kind: 'plan', id: 'free', reason: '缺 date', date: null },
        { kind: 'plan', id: 'planned', reason: '已经排了以后', date: '2026-02-06' },
        { kind: 'plan', id: 'free', reason: '合格 plan', date: '2026-02-10' },
        { kind: 'up', id: 'ghost', reason: '编的 id', date: null },
        { kind: 'sideways', id: 'lo', reason: '不认识的 kind', date: null },
      ],
    } }
    const r = await assistQuadCheckup(deps(h, ai), { day: DAY, domain: 'all' })
    assert.ok(r.ok)
    if (!r.ok) return
    assert.deepEqual(r.suggestions, [
      { kind: 'up', id: lo, reason: '合格 up' },
      { kind: 'down', id: hi, reason: '合格 down' },
      { kind: 'plan', id: free, reason: '合格 plan', date: '2026-02-10' },
    ])
  })

  test('down 只给「重要且没截止日」的：有截止日的程序强拒（D-5）', async t => {
    const h = harness(t)
    /* 重要 + 有截止日——「很久没动」可以交给 AI 判断，没截止日是程序钉死的 */
    const due = seed(h, { id: 'due', priority: 'high', dueAt: '2026-02-10' })
    const free = seed(h, { id: 'free', priority: 'high' })
    const ai = new FakeAi()
    ai.result = { ok: true, provider: 'P', providerId: 'p', model: 'M', ms: 1, json: {
      suggestions: [
        { kind: 'down', id: due, reason: '有截止日还给 down', date: null },
        { kind: 'down', id: free, reason: '合格 down', date: null },
      ],
    } }
    const r = await assistQuadCheckup(deps(h, ai), { day: DAY, domain: 'all' })
    assert.ok(r.ok)
    if (!r.ok) return
    assert.deepEqual(r.suggestions, [{ kind: 'down', id: free, reason: '合格 down' }],
      '有截止日的重要项不许被 down')
  })

  test('down 只能给「重要且没截止日」：普通项给 down 直接丢（独立用例，R1-M2）', async t => {
    const h = harness(t)
    /* 用独立的事项，不靠「同 id 已有 up」的去重路径拦——
     * 删掉 assist.ts 里 `it.priority !== 'high'` 这条判断，本用例必须变红。 */
    const hi = seed(h, { id: 'hi', priority: 'high' })           // 合格 down
    const mid = seed(h, { id: 'mid', priority: 'normal' })      // normal 给 down → 程序强拒
    const upok = seed(h, { id: 'upok', priority: 'normal' })    // 合格 up，证明 mid 没被别的原因误伤
    const ai = new FakeAi()
    ai.result = { ok: true, provider: 'P', providerId: 'p', model: 'M', ms: 1, json: {
      suggestions: [
        { kind: 'up', id: upok, reason: '合格 up', date: null },
        { kind: 'down', id: hi, reason: '合格 down', date: null },
        { kind: 'down', id: mid, reason: '不重要还给 down', date: null },
      ],
    } }
    const r = await assistQuadCheckup(deps(h, ai), { day: DAY, domain: 'all' })
    assert.ok(r.ok)
    if (!r.ok) return
    assert.deepEqual(r.suggestions, [
      { kind: 'up', id: upok, reason: '合格 up' },
      { kind: 'down', id: hi, reason: '合格 down' },
    ], 'normal 事项拿到的 down 建议必须被丢弃')
  })

  test('载荷最多 60 条：逾期 → 7 天内截止 → 重要 → 最近更新（D-7）', async t => {
    const h = harness(t)
    /* 65 条：1 逾期 + 2 个 7 天内 + 3 个重要 + 59 个普通——截到 60，
     * 排最后的是「普通里最旧更新的」那批。 */
    seed(h, { id: 'ov', dueAt: '2026-02-01' })
    seed(h, { id: 'soon1', dueAt: '2026-02-05' })
    seed(h, { id: 'soon2', dueAt: '2026-02-09' })
    for (let i = 0; i < 3; i++) seed(h, { id: `hi${i}`, priority: 'high' })
    for (let i = 0; i < 59; i++) seed(h, { id: `n${String(i).padStart(2, '0')}`, updatedAtMs: 1000 + i })
    const ai = new FakeAi()
    ai.result = { ok: true, provider: 'P', providerId: 'p', model: 'M', ms: 1, json: { suggestions: [] } }
    await assistQuadCheckup(deps(h, ai), { day: DAY, domain: 'all' })
    const body = JSON.parse(ai.calls[0]!.req.messages.at(-1)!.content) as { items: { id: string }[] }
    assert.equal(body.items.length, 60, '超了也得截到 60')
    const sent = new Set(body.items.map(x => x.id))
    /* 优先级最高的四类全在：逾期、7 天内、重要、最近更新的普通项 */
    for (const id of ['ov', 'soon1', 'soon2', 'hi0', 'hi1', 'hi2', 'n58']) {
      assert.ok(sent.has(id), `${id} 该发出去`)
    }
    /* 被挤掉的该是「不紧急不重要、更新最旧」的 n00~n04（60-6=54 个普通名额，n05~n58） */
    for (const id of ['n00', 'n01', 'n02', 'n03', 'n04']) assert.ok(!sent.has(id), `${id} 该被截掉`)
    assert.ok(sent.has('n05'), 'n05 是第 60 个，该留下')
  })

  test('理由截 40 字；suggestions 不是数组按空处理', async t => {
    const h = harness(t)
    seed(h, { id: 'lo', priority: 'normal' })
    const ai = new FakeAi()
    ai.result = { ok: true, provider: 'P', providerId: 'p', model: 'M', ms: 1, json: {
      suggestions: [{ kind: 'up', id: 'lo', reason: '长'.repeat(80), date: null }],
    } }
    const r = await assistQuadCheckup(deps(h, ai), { day: DAY, domain: 'all' })
    assert.ok(r.ok)
    if (!r.ok) return
    assert.equal(r.suggestions[0]!.reason.length, 40)

    ai.result = { ok: true, provider: 'P', providerId: 'p', model: 'M', ms: 1, json: { suggestions: 'oops' } }
    const r2 = await assistQuadCheckup(deps(h, ai), { day: DAY, domain: 'all' })
    assert.ok(r2.ok)
    if (!r2.ok) return
    assert.deepEqual(r2.suggestions, [])
  })

  test('title 关掉零泄漏；其余字段永远不发', async t => {
    const h = harness(t)
    seed(h, { id: 'a', text: '绝密标题-换水管', priority: 'normal' })
    const ai = new FakeAi()
    ai.scope = { title: false, steps: true, note: true, timeline: true }
    await assistQuadCheckup(deps(h, ai), { day: DAY, domain: 'all' })
    const raw = JSON.stringify(ai.calls[0]!.req)
    assert.ok(!raw.includes('绝密标题'), `标题泄漏：${raw}`)
    for (const k of ['"title"', '"steps"', '"note"', '"timeline"', '"photos"']) {
      assert.ok(!raw.includes(k), `不该有 ${k}：${raw}`)
    }
  })

  test('done / 随手记 / 另一侧归属不进载荷', async t => {
    const h = harness(t)
    seed(h, { id: 'keep', domain: 'work' })
    seed(h, { id: 'done', status: 'DONE' })
    seed(h, { id: 'note', type: 'WORK_NOTE' })
    seed(h, { id: 'daily', domain: 'daily' })
    const ai = new FakeAi()
    await assistQuadCheckup(deps(h, ai), { day: DAY, domain: 'work' })
    const body = JSON.parse(ai.calls[0]!.req.messages.at(-1)!.content) as { items: { id: string }[] }
    assert.deepEqual(body.items.map(x => x.id), ['keep'])
  })
})

describe('assist RPC 接线', () => {
  test('三条都是 local-only、kind read、不带 AI 标记', () => {
    for (const m of ['assist.available', 'assist.myDayFirst', 'assist.quadCheckup']) {
      const def = METHODS[m]
      assert.ok(def, `${m} 没注册`)
      assert.equal(def!.permission, 'local-only')
      assert.equal(def!.kind, 'read')
      assert.equal(def!.ai, undefined, 'assist 不是给 AI 调的方法，不能带标记')
    }
  })

  test('assist.available：只回网关的 available，不发任何请求', async t => {
    const h = harness(t)
    const ai = new FakeAi()
    const rpc = aiRpc(h, ai)
    assert.deepEqual(await rpc.dispatch('assist.available', {}), { fast: true, deep: true })
    ai.on = false
    assert.deepEqual(await rpc.dispatch('assist.available', {}), { fast: false, deep: false })
    assert.equal(ai.calls.length, 0, '探测不许够到网关')
    /* 门面都没接：照样回 false，不报 INTERNAL */
    const rpc2 = aiRpc(h, null)
    assert.deepEqual(await rpc2.dispatch('assist.available', {}), { fast: false, deep: false })
    /* 远程一样 FORBIDDEN */
    assert.throws(() => rpc.dispatch('assist.available', {}, 'remote'),
      (e: unknown) => e instanceof RpcError && e.code === 'FORBIDDEN')
  })

  test('远程调用一律 FORBIDDEN', async t => {
    const h = harness(t)
    const rpc = aiRpc(h, new FakeAi())
    for (const m of ['assist.available', 'assist.myDayFirst', 'assist.quadCheckup']) {
      assert.throws(() => rpc.dispatch(m, { day: DAY, domain: 'all' }, 'remote'),
        (e: unknown) => e instanceof RpcError && e.code === 'FORBIDDEN')
    }
  })

  test('带 __ai 信封调用被拒（不在 AI 标记集合里），库一点没动', async t => {
    const h = harness(t)
    seed(h, { id: 'a', myDayDate: DAY })
    const rpc = aiRpc(h, new FakeAi())
    const envelope = { __ai: { opId: 'op-1', provider: 'p', model: 'm' } }
    const before = snapshot(h.db)
    for (const m of ['assist.available', 'assist.myDayFirst', 'assist.quadCheckup']) {
      assert.throws(() => rpc.dispatch(m, { day: DAY, domain: 'all', ...envelope }),
        (e: unknown) => e instanceof RpcError && e.code === 'FORBIDDEN')
    }
    assert.deepEqual(snapshot(h.db), before, '被拒的调用不该碰库')
    assert.deepEqual(h.broadcasts, [], 'read 不广播')
  })

  test('本机正常调通：参数校验、结果形状', async t => {
    const h = harness(t)
    seed(h, { id: 'a', myDayDate: DAY, text: '甲' })
    const ai = new FakeAi()
    ai.result = { ok: true, provider: 'P', providerId: 'p', model: 'M', ms: 1, json: { first: [{ id: 'a', reason: 'x' }], addToday: [] } }
    const rpc = aiRpc(h, ai)
    const r = await rpc.dispatch('assist.myDayFirst', { day: DAY, domain: 'all' }) as { ok: boolean; first: { id: string }[] }
    assert.equal(r.ok, true)
    assert.equal(r.first[0]!.id, 'a')

    for (const bad of [{}, { day: '2026-2-2', domain: 'all' }, { day: DAY, domain: 'other' }, { day: DAY, domain: 'all', extra: 1 }]) {
      assert.throws(() => rpc.dispatch('assist.myDayFirst', bad),
        (e: unknown) => e instanceof RpcError && e.code === 'BAD_PARAMS')
    }
    assert.equal(ai.calls.length, 1, '参数不对的调用不该够到网关')
  })
})
