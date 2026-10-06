import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeHarness } from './helpers.ts'
import { Rpc, METHODS, RpcError } from '../src/rpc.ts'
import { FilterService } from '../src/service/filters.ts'
import { checkedQuery } from '../src/ask/query.ts'
import { askRun } from '../src/ask/run.ts'
import { askHitMatcher } from '../src/ask/find.ts'
import { itemHits } from '../src/service/search.ts'
import { checkedAnswer } from '../src/ask/answer.ts'
import type { AiGateway, AiGatewayRequest, AiContentScope } from '../src/service/ai-gateway.ts'

const now = Date.parse('2026-10-04T10:00:00+08:00')
const scope = { title: true, steps: true, note: true, timeline: true }
const query = { keywords: ['闭水'], domain: 'work', types: [], status: 'any', dateField: null, from: null, to: null, sort: null }
function setup(t: import('node:test').TestContext, patch: Partial<AiContentScope> = {}) {
  const h = makeHarness(); t.after(() => h.db.close())
  const calls: { purpose: string; req: AiGatewayRequest }[] = []
  let enabled = true, output: unknown = query
  let answer: unknown = { answer: '还没发。', sources: [{ id: 'a', reason: '闭水记录尚未发送' }], notFound: false }
  let fail: 'fast' | 'deep' | undefined
  const ai: AiGateway = {
    available: () => enabled, contentScope: () => ({ ...scope, ...patch }),
    complete: async (purpose, req) => {
      calls.push({ purpose, req })
      return purpose === fail ? { ok: false, reason: 'network', message: '网络错误' }
        : { ok: true, json: purpose === 'fast' ? output : answer, provider: '本地测试', providerId: 'fake', model: purpose, ms: 1 }
    },
  }
  const run = (text = '闭水', side: 'work' | 'daily' | 'all' = 'work', expand = false, searchOnly = false, signal?: AbortSignal) =>
    askRun({ text, side, expand, searchOnly }, h.svc, ai, now, signal)
  let seq = 0
  const timeline = (id: string, content: string) => h.db.run('INSERT INTO timeline(item_id, at_ms, action, content, event_id) VALUES (?, ?, ?, ?, ?)', id, now + seq++, 'note', content, `ask-t${seq}`)
  return { h, ai, calls, run, timeline, disable() { enabled = false }, output(v: unknown) { output = v }, answer(v: unknown) { answer = v }, fail(p: 'fast' | 'deep') { fail = p } }
}

test('D201 两步 fast 请求没有事项，只发原话、业务日期星期、当前边和分类', async t => {
  const s = setup(t); s.h.seed({ id: 'a', text: '闭水记录秘密标题' })
  await s.run('闭水发了吗')
  assert.deepEqual(JSON.parse(s.calls[0]!.req.messages[0]!.content), {
    question: '闭水发了吗', today: '2026-10-04', weekday: '星期日', side: '工程', categories: ['安全', '质量', '进度', '协调'],
  })
  assert(!JSON.stringify(s.calls[0]).includes('秘密标题')); assert.equal(s.calls[1]!.purpose, 'deep')
})
test('D202 查询逐字段校验，非法字段默认，整结构非法用原话', () => {
  const valid = checkedQuery(query, 'work', false, '原话')
  assert.deepEqual(valid, query)
  for (const [key, value, expected] of [
    ['keywords', ['字'.repeat(21)], ['原话']], ['keywords', Array(6).fill('a'), ['原话']], ['keywords', [1], ['原话']],
    ['domain', 'daily', 'work'], ['types', ['fake'], []], ['status', 'OPEN', 'any'],
    ['sort', 'evil', null], ['dateField', 'photos', null],
  ] as const) {
    assert.deepEqual(checkedQuery({ ...query, [key]: value }, 'work', false, '原话')[key], expected, String(key))
  }
  for (const raw of [null, [], 'bad', {}, { evil: true }, { status: 'evil' }])
    assert.deepEqual(checkedQuery(raw, 'daily', false, '完整原话').keywords, ['完整原话'])
  assert.deepEqual(checkedQuery({ ...query, keywords: [] }, 'work', false, '原话').keywords, [])
})
test('D203 范围只由用户决定，AI 不能越界，只有明确扩大允许 all', () => {
  for (const side of ['work', 'daily'] as const) {
    for (const domain of ['all', 'work', 'daily', 'evil']) assert.equal(checkedQuery({ ...query, domain }, side, false, '原话').domain, side)
    assert.equal(checkedQuery(query, side, true, '原话').domain, 'all')
  }
  assert.equal(checkedQuery(query, 'all', false, '原话').domain, 'all')
})
test('D204 日期必须真实、齐全、正向且跨度至多400天；合法字段独立保留', () => {
  for (const [from, to] of [['2026-02-30', '2026-03-01'], ['2026-10-05', '2026-10-04'], ['2025-01-01', '2026-02-06'], [null, '2026-10-04'], ['2026-10-04', 1]]) {
    const q = checkedQuery({ ...query, dateField: 'dueAt', from, to }, 'work', false, '原话')
    assert.equal(q.dateField, null); assert.equal(q.from, null); assert.equal(q.to, null); assert.deepEqual(q.keywords, ['闭水'])
  }
  assert.equal(checkedQuery({ ...query, dateField: 'dueAt', from: '2025-01-01', to: '2026-02-05' }, 'work', false, '原话').dateField, 'dueAt')
})
test('D205 没找到不发第二步；范围约束真实查库', async t => {
  const s = setup(t); const id = s.h.seed({ text: '闭水' }); s.h.svc.setDomain(id, 'daily')
  const r = await s.run(); assert.equal(r.mode, 'not-found'); assert.equal(s.calls.length, 1); assert.equal(r.usage.count, 0)
  await s.run('闭水', 'work', true); assert.equal(s.calls.length, 3)
})
test('D206 第二步仅发允许字段和命中片段，标题关闭、照片和无关内容绝不发', async t => {
  const s = setup(t, { title: false }); s.h.seed({ id: 'a', text: '私密标题' })
  s.h.svc.patch('a', { steps: [{ id: 's1', text: '闭水步骤。无关步骤秘密', done: false }, { id: 's2', text: '步骤秘密', done: false }],
    note: '闭水备注。备注秘密', photos: ['照片秘密'], tags: ['闭水标签秘密'] })
  s.timeline('a', '闭水时间线。时间线秘密')
  s.timeline('a', '无关时间线秘密')
  const r = await s.run(); const body = JSON.parse(s.calls[1]!.req.messages[0]!.content)
  assert.equal(body.items.length, 1); const it = body.items[0]
  assert(!('title' in it)); assert(!('text' in it)); assert(!('photos' in it)); assert(!('tags' in it))
  assert.equal(it.id, 'a'); assert.equal(it.type, 'WORK_TASK'); assert.equal(it.domain, 'work'); assert.equal(it.status, 'OPEN'); assert.equal(it.overdue, false)
  for (const word of ['私密标题', '照片秘密', '步骤秘密', '备注秘密', '时间线秘密', '标签秘密']) assert(!JSON.stringify(body).includes(word), word)
  assert.match(JSON.stringify(it.steps), /闭水步骤/); assert.match(JSON.stringify(it.note), /闭水备注/)
  assert(!Object.hasOwn(it, 'timeline')); assert(!JSON.stringify(body).includes('闭水时间线'))
  assert.deepEqual(r.usage.categories, ['结构字段', '步骤片段', '备注片段'])
})
test('D207 无关键词只发标题与最近三条时间线；有关键词仅标题命中时全关只剩结构', async t => {
  const s = setup(t); s.h.seed({ id: 'a' }); s.h.svc.patch('a', { note: '秘密备注', steps: [{ id: 's', text: '秘密步骤', done: false }] })
  for (let i = 0; i < 5; i++) s.timeline('a', `时间线${i}`)
  s.output({ ...query, keywords: [] }); await s.run(); const body = JSON.parse(s.calls[1]!.req.messages[0]!.content).items[0]
  assert.equal(body.timeline.length, 3); assert.equal(body.timeline[0].content, '时间线4'); assert(!('steps' in body)); assert(!('note' in body))
  const closed = setup(t, { title: false, steps: false, note: false, timeline: false }); closed.h.seed({ id: 'a', text: '闭水' })
  const r = await closed.run(); const raw = JSON.parse(closed.calls[1]!.req.messages[0]!.content).items[0]
  for (const key of ['title', 'steps', 'note', 'timeline', 'photos']) assert(!Object.hasOwn(raw, key), key)
  assert.deepEqual(r.usage.categories, ['结构字段'])
})
test('D208 依据限定发出集合，去重且最多10条，理由40码点、结论200码点；空依据和notFound丢结论', async t => {
  const s = setup(t); s.h.seed({ id: 'a', text: '闭水' })
  s.answer({ answer: '😀'.repeat(230), sources: [{ id: 'evil', reason: '瞎编' }, { id: 'a', reason: '😀'.repeat(50) }, { id: 'a', reason: '重复' }], notFound: false })
  const r = await s.run(); assert.equal(r.sources.length, 1); assert.equal([...r.sources[0]!.reason].length, 40); assert.equal([...r.answer].length, 200)
  for (const payload of [{ answer: '瞎编', sources: [{ id: 'evil', reason: '瞎编' }], notFound: false }, { answer: '瞎编', sources: [{ id: 'a', reason: '有依据' }], notFound: true }]) {
    s.answer(payload); const none = await s.run(); assert.equal(none.mode, 'not-found'); assert.equal(none.answer, ''); assert.deepEqual(none.sources, [])
  }
  s.answer({ answer: '坏结构', sources: [], notFound: 'false' }); assert.equal((await s.run()).mode, 'fallback')
})
test('D209 上限60，默认逾期→7天内→重要→更新；显式排序和日期类型状态筛选', async t => {
  const s = setup(t)
  for (let i = 0; i < 70; i++) s.h.seed({ id: `i${i}`, text: '闭水' })
  s.h.svc.patch('i0', { dueAt: '2026-10-03' }); s.h.svc.patch('i1', { dueAt: '2026-10-11' }); s.h.svc.patch('i2', { priority: 'high' })
  const r = await s.run(); assert.equal(r.items.length, 60); assert.deepEqual(r.items.slice(0, 3).map(it => it.id), ['i0', 'i1', 'i2'])
  assert.equal(JSON.parse(s.calls[1]!.req.messages[0]!.content).items.length, 60)
  s.output({ ...query, sort: 'dueAt' }); assert.deepEqual((await s.run()).items.slice(0, 2).map(it => it.id), ['i0', 'i1'])
  s.output({ ...query, dateField: 'dueAt', from: '2026-10-04', to: '2026-10-11' }); assert.deepEqual((await s.run()).items.map(it => it.id), ['i1'])
  s.h.svc.setStatus('i1', 'DONE'); s.output({ ...query, status: 'done' }); assert.deepEqual((await s.run()).items.map(it => it.id), ['i1'])
  s.output({ ...query, types: ['SITE_ISSUE'] }); assert.equal((await s.run()).items.length, 0)
})
test('D210 共用普通搜索同一命中函数，五处命中且多关键词合并', async t => {
  assert.equal(askHitMatcher, itemHits)
  const s = setup(t); for (const id of ['title', 'step', 'note', 'tag', 'timeline']) s.h.seed({ id, text: id === 'title' ? '闭水' : '无关' })
  s.h.svc.patch('step', { steps: [{ id: 's', text: '闭水', done: false }] }); s.h.svc.patch('note', { note: '闭水' }); s.h.svc.patch('tag', { tags: ['闭水'] }); s.timeline('timeline', '闭水')
  const ordinary = new Set(s.h.svc.search({ q: '闭水', domain: 'work', includeDone: true }).hits.map(h => h.item.id))
  assert.deepEqual(new Set((await s.run()).items.map(it => it.id)), ordinary)
  s.output({ ...query, keywords: ['闭水', '无关'] }); assert.equal((await s.run()).items.length, 5)
})
test('D211 没配好与手动普通搜索不发请求，第一步失败原话查库后续回答，第二步失败保留事项', async t => {
  const s = setup(t); s.h.seed({ id: 'a', text: '闭水' }); s.disable()
  assert.equal((await s.run()).mode, 'search'); assert.equal(s.calls.length, 0)
  const f = setup(t); f.h.seed({ id: 'a', text: '闭水' }); f.fail('fast'); assert.equal((await f.run()).mode, 'answer'); assert.equal(f.calls.length, 2)
  const d = setup(t); d.h.seed({ id: 'a', text: '闭水' }); d.fail('deep'); const r = await d.run(); assert.equal(r.mode, 'fallback'); assert.equal(r.items.length, 1); assert.equal(r.fail?.reason, 'network')
  const manual = setup(t); manual.h.seed({ text: '闭水' }); await manual.run('闭水', 'work', false, true); assert.equal(manual.calls.length, 0)
})
test('D212 取消早于或介于两步，不能回退并发第二步', async t => {
  const s = setup(t); s.h.seed({ id: 'a', text: '闭水' }); const c = new AbortController(); c.abort()
  await assert.rejects(s.run('闭水', 'work', false, false, c.signal), { name: 'AbortError' }); assert.equal(s.calls.length, 0)
  const midway = new AbortController(); const complete = s.ai.complete
  s.ai.complete = async (p, req) => { const r = await complete(p, req); midway.abort(); return r }
  await assert.rejects(s.run('闭水', 'work', false, false, midway.signal), { name: 'AbortError' }); assert.equal(s.calls.length, 1)
})
test('D213 ask.run仅local-only read，无AI标记，远程与AI信封均拒绝', async t => {
  const h = makeHarness(); t.after(() => h.db.close())
  const rpc = new Rpc({ items: h.svc, filters: new FilterService(h.db, () => 'f'), templates: h.templates, sync: null, remote: null, saveFile: null })
  assert.equal(METHODS['ask.run']!.permission, 'local-only'); assert.equal(METHODS['ask.run']!.kind, 'read'); assert.equal(METHODS['ask.run']!.ai, undefined)
  assert.throws(() => rpc.dispatch('ask.run', { text: '闭水', side: 'work' }, 'remote'), (e: unknown) => e instanceof RpcError && e.code === 'FORBIDDEN')
  assert.throws(() => rpc.dispatch('ask.run', { text: '闭水', side: 'work', __ai: { opId: 'o', provider: 'f', model: 'm' } }), (e: unknown) => e instanceof RpcError && e.code === 'FORBIDDEN')
  assert.throws(() => rpc.dispatch('ask.run', { text: '闭水', side: 'work', query }), (e: unknown) => e instanceof RpcError && e.code === 'BAD_PARAMS')
})
test('D216 依据最多10条，集合外包含查到却未发的第61条也拒绝', async t => {
  const s = setup(t)
  for (let i = 0; i < 61; i++) s.h.seed({ id: String(i).padStart(2, '0'), text: '闭水' })
  s.answer({ answer: '有依据', sources: [{ id: '60', reason: '未发出的' }, ...Array.from({ length: 61 }, (_, i) => ({ id: String(i).padStart(2, '0'), reason: `依据${i}` }))], notFound: false })
  const r = await s.run(); assert.equal(r.sources.length, 10); assert(!r.sources.some(src => src.id === '60'))
  assert.deepEqual(checkedAnswer({ answer: '编的', sources: [{ id: 'a', reason: '' }, { id: 'a', reason: 42 }], notFound: false }, new Set(['a'])), { notFound: true, answer: '', sources: [] })
})
test('D217 更新日按业务时区，安排日排序空值最后，FOLLOW_UP属于open', async t => {
  const s = setup(t); s.h.seed({ id: 'a', text: '闭水', myDayDate: '2026-10-05' }); s.h.seed({ id: 'b', text: '闭水', myDayDate: '2026-10-04' }); s.h.seed({ id: 'c', text: '闭水' })
  s.output({ ...query, sort: 'planDate' }); assert.deepEqual((await s.run()).items.map(it => it.id), ['b', 'a', 'c'])
  s.h.db.run('UPDATE items SET updated_at_ms = ?, canonical_status = ? WHERE id = ?', Date.parse('2026-10-03T16:30:00Z'), 'FOLLOW_UP', 'b')
  s.output({ ...query, sort: 'updatedAtMs', status: 'open', dateField: 'updatedAtMs', from: '2026-10-04', to: '2026-10-04' })
  assert.deepEqual((await s.run()).items.map(it => it.id), ['b'])
  s.output({ ...query, dateField: 'planDate', from: '2026-10-05', to: '2026-10-05' }); assert.deepEqual((await s.run()).items.map(it => it.id), ['a'])
  s.output({ ...query, dateField: 'businessDate', from: '2026-02-01', to: '2026-02-01' }); assert.equal((await s.run()).items.length, 3)
})
test('D218 任一个用途没配好都普通搜索；第二步读取当下contentScope', async t => {
  const s = setup(t); s.h.seed({ id: 'a', text: '闭水' })
  for (const purpose of ['fast', 'deep']) {
    s.ai.available = p => p === purpose; assert.equal((await s.run()).mode, 'search')
  }
  assert.equal(s.calls.length, 0)
  s.ai.available = () => true; const complete = s.ai.complete
  s.ai.complete = async (purpose, req) => {
    const response = await complete(purpose, req)
    if (purpose === 'fast') s.ai.contentScope = () => ({ title: false, steps: false, note: false, timeline: false })
    return response
  }
  const r = await s.run(); assert.deepEqual(r.usage.categories, ['结构字段'])
  assert(!JSON.stringify(s.calls[1]).includes('"title"'))
})
test('D219 标题关闭后创建时间线不能泄露标题，自由文字时间线也不外发', async t => {
  const s = setup(t, { title: false }); const title = '闭水秘密事项标题'
  const id = s.h.svc.create({ type: 'WORK_TASK', text: title }).item.id
  s.output({ ...query, keywords: [] }); await s.run()
  assert(!s.calls[1]!.req.messages[0]!.content.includes(title))
  s.timeline(id, '闭水记录已整理')
  s.output(query); await s.run()
  const body = s.calls.at(-1)!.req.messages[0]!.content
  assert(!body.includes(title)); assert(!body.includes('闭水记录已整理'))
})
