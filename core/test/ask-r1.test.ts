import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { makeHarness } from './helpers.ts'
import { askRun } from '../src/ask/run.ts'
import { checkedQuery } from '../src/ask/query.ts'
import { ANSWER_SCHEMA, checkedAnswer } from '../src/ask/answer.ts'
import type { AiContentScope, AiGateway, AiGatewayRequest } from '../src/service/ai-gateway.ts'

const now = Date.parse('2026-10-04T10:00:00+08:00')
const ON = { title: true, steps: true, note: true, timeline: true }
const Q = { keywords: ['闭水'], domain: 'work', types: [], status: 'any', dateField: null, from: null, to: null, sort: null }
function fixture(t: import('node:test').TestContext, scope: AiContentScope = ON, query: unknown = Q) {
  const h = makeHarness(); t.after(() => h.db.close())
  const calls: { purpose: string; req: AiGatewayRequest }[] = []
  const gateway: AiGateway = { available: () => true, contentScope: () => scope,
    complete: async (purpose, req) => { calls.push({ purpose, req }); return { ok: true, provider: '本地测试', providerId: 'fake', model: `fake-${purpose}`, ms: 1,
      json: purpose === 'fast' ? query : { answer: '结论', sources: [{ id: 'a', reason: '依据' }], notFound: false } } } }
  let sequence = 0
  const timeline = (content: string, action = 'note', at = now + sequence++) => h.db.run(
    'INSERT INTO timeline(item_id,at_ms,action,content,event_id) VALUES (?,?,?,?,?)', 'a', at, action, content, `r1-${sequence++}`)
  const run = (question = '闭水') => askRun({ text: question, side: 'work' }, h.svc, gateway, now)
  const body = () => { const raw = calls.find(c => c.purpose === 'deep')!.req.messages[0]!.content; return { raw, item: JSON.parse(raw).items[0] } }
  return { h, timeline, run, body, calls }
}

test('R101 时间线动作映射覆盖 TimelineAction 全部字面量，新增动作未归类就失败', async () => {
  const { ASK_TIMELINE_ACTION_CATEGORY } = await import('../src/ask/timeline.ts')
  const source = ts.createSourceFile('types.ts', readFileSync(new URL('../src/types.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true)
  const alias = source.statements.find(s => ts.isTypeAliasDeclaration(s) && s.name.text === 'TimelineAction')
  assert(alias && ts.isTypeAliasDeclaration(alias) && ts.isUnionTypeNode(alias.type))
  const actions = alias.type.types.map(n => { assert(ts.isLiteralTypeNode(n) && ts.isStringLiteral(n.literal)); return n.literal.text })
  assert.deepEqual(Object.keys(ASK_TIMELINE_ACTION_CATEGORY).toSorted(), actions.toSorted())
  assert.deepEqual(ASK_TIMELINE_ACTION_CATEGORY, { create: 'timeline', status: 'timeline', note: 'timeline', append_photo: 'never', due: 'timeline', remind: 'timeline', delay: 'timeline' })
})
for (const off of ['title', 'steps', 'note', 'timeline'] as const) {
  test(`R102-${off} 五处命中逐项关闭：键和该类命中不发，其余仅命中片段，秘密与照片不发`, async t => {
    const s = fixture(t, { ...ON, [off]: false }); s.h.seed({ id: 'a', text: '闭水标题秘密T' })
    s.h.db.run('UPDATE items SET next_steps=?,note=?,tags=?,photos=? WHERE id=?',
      JSON.stringify([{ id: 's1', text: '闭水步骤。步骤秘密S1', done: false }, { id: 's2', text: '另一步骤秘密S2', done: false }]),
      '闭水备注。备注秘密N', JSON.stringify(['闭水标签秘密G']), JSON.stringify(['C:/photos/秘密照片P.jpg']), 'a')
    s.timeline('闭水时间线。时间线秘密L'); s.timeline('无关时间线秘密L2')
    const result = await s.run(), { raw, item } = s.body()
    assert(!Object.hasOwn(item, off), off)
    assert(!raw.includes({ title: '闭水标题', steps: '闭水步骤', note: '闭水备注', timeline: '闭水时间线' }[off]))
    for (const secret of ['步骤秘密S1', '步骤秘密S2', '备注秘密N', '时间线秘密L', '秘密照片P', '标签秘密G']) assert(!raw.includes(secret), secret)
    if (off !== 'title') assert.equal(item.title, '闭水标题秘密T')
    if (off !== 'steps') assert.match(JSON.stringify(item.steps), /闭水步骤/)
    if (off !== 'note') assert.deepEqual(item.note, ['闭水备注。…'])
    assert(!Object.hasOwn(item, 'timeline')) // 任一正文权限关闭，未知时间线文案也不得外发。
    assert(!raw.includes('闭水时间线')); assert(!result.usage.categories.includes('时间线片段'))
    assert(!result.usage.categories.includes({ title: '标题', steps: '步骤片段', note: '备注片段', timeline: '时间线片段' }[off]))
  })
}
test('R103 无关键词且时间线关闭：有真实时间线也没有 timeline 键或内容', async t => {
  const s = fixture(t, { ...ON, timeline: false }, { ...Q, keywords: [] }); s.h.seed({ id: 'a' }); s.timeline('时间线保密内容')
  const result = await s.run(); const { raw, item } = s.body()
  assert(!Object.hasOwn(item, 'timeline')); assert(!raw.includes('时间线保密内容')); assert(!result.usage.categories.includes('最近时间线'))
})
for (const keywords of [true, false]) {
  test(`R104-${keywords} 备注关时间线开：真实改备注的时间线原文不经第二步外发`, async t => {
    const s = fixture(t, { ...ON, note: false }, { ...Q, keywords: keywords ? ['闭水'] : [] }); s.h.seed({ id: 'a', text: '某事项' })
    s.h.svc.patch('a', { note: '闭水报告业主要求保密的备注全文X' })
    await s.run(); const { raw } = s.body(); assert(!raw.includes('保密的备注全文X')); assert(!raw.includes('备注改为'))
  })
  test(`R105-${keywords} append_photo 与未知动作不发，结构变化仍可发`, async t => {
    const s = fixture(t, ON, { ...Q, keywords: keywords ? ['闭水'] : [] }); s.h.seed({ id: 'a' })
    s.timeline('闭水结构变化', 'status'); s.timeline('闭水未知动作秘密', 'future_action'); s.timeline('C:/闭水/照片路径秘密.jpg', 'append_photo')
    await s.run(); const { raw } = s.body(); assert(!raw.includes('照片路径秘密')); assert(!raw.includes('未知动作秘密'))
    if (!keywords) assert(raw.includes('闭水结构变化'))
  })
  for (const category of ['title', 'steps'] as const) {
    test(`R106-${category}-${keywords} 关闭标题或步骤：对应改为时间线也不发`, async t => {
      const s = fixture(t, { ...ON, [category]: false }, { ...Q, keywords: keywords ? ['闭水'] : [] }); s.h.seed({ id: 'a', text: '某事项' })
      s.timeline(category === 'title' ? '标题改为 闭水标题原文秘密' : '步骤改为 闭水步骤原文秘密')
      await s.run(); assert(!s.body().raw.includes('原文秘密'))
    })
  }
}
test('R107 混合改动和截断片段按原始条目分类，同毫秒歧义不能绕过类别过滤', async t => {
  const s = fixture(t, { ...ON, note: false }); s.h.seed({ id: 'a', text: '闭水' })
  s.timeline(`改标题、备注改为 ${'秘密'.repeat(50)}闭水隐藏备注`)
  await s.run(); assert(!s.body().raw.includes('隐藏备注'))
  const same = fixture(t, ON); same.h.seed({ id: 'a', text: '闭水' })
  same.timeline('闭水同一片段', 'status', now); same.timeline('闭水同一片段', 'append_photo', now)
  await same.run(); assert(!Object.hasOwn(same.body().item, 'timeline'))
})
test('R108 坏关键词和只有domain合法退回原话，70条无关事项不发第二步', async t => {
  for (const keywords of [undefined, 'bad', [3], ['字'.repeat(21)], Array(6).fill('词')]) {
    assert.deepEqual(checkedQuery({ ...Q, keywords }, 'work', false, '原话整句').keywords, ['原话整句'])
  }
  assert.deepEqual(checkedQuery({ domain: 'work' }, 'work', false, '原话整句').keywords, ['原话整句'])
  const s = fixture(t, ON, { ...Q, keywords: Array(6).fill('词') })
  for (let i = 0; i < 70; i++) s.h.seed({ text: `无关事项${i}` })
  const r = await s.run('闭水发了吗'); assert.equal(r.items.length, 0); assert.deepEqual(s.calls.map(c => c.purpose), ['fast'])
})
test('R109 0条记录第一步实际服务商模型，未发送事项', async t => {
  const s = fixture(t); const r = await s.run()
  assert.equal(r.usage.count, 0); assert.equal(r.usage.provider, '本地测试'); assert.equal(r.usage.model, 'fake-fast')
  assert.deepEqual(s.calls.map(c => c.purpose), ['fast'])
})
test('R110 回答schema没有maxLength/maxItems，本地仍限制200/40/10', () => {
  assert(!/"maxLength"|"maxItems"/.test(JSON.stringify(ANSWER_SCHEMA)))
  const ids = new Set(Array.from({ length: 12 }, (_, i) => String(i)))
  const result = checkedAnswer({ answer: '😀'.repeat(220), sources: [...ids].map(id => ({ id, reason: '😀'.repeat(50) })), notFound: false }, ids)!
  assert.equal([...result.answer].length, 200); assert.equal(result.sources.length, 10); assert(result.sources.every(s => [...s.reason].length === 40))
})
test('R111 人工toggleDone保留重复系列并推进下一次', t => {
  const h = makeHarness(); t.after(() => h.db.close())
  const id = h.seed({ dueAt: '2026-02-02', repeat: JSON.stringify({ kind: 'weekly' }) })
  const result = h.rpc.dispatch('items.toggleDone', { id }) as { item: { status: string; dueAt: string } }
  assert.equal(result.item.status, 'OPEN'); assert.equal(result.item.dueAt, '2026-02-09')
  assert(h.svc.get(id).timeline.some(e => e.content.includes('完成一次')))
})
