import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseCapture } from '../src/capture/parse.ts'
import { setup, aiDraft } from './capture-ai-fixture.ts'

test('B1 D1 恢复单日期规则，不挖掉内容中的第二个日期', () => {
  const d = parseCapture('周五前把明天的材料准备好', { today: '2026-10-04', now: '10:00', side: 'work' })[0]!
  assert.equal(d.title, '把明天的材料准备好'); assert.equal(d.planDate, null); assert.equal(d.due, '2026-10-09')
})
test('I4 D5 P1 单条全半角标点直接对齐，截止交给 AI 并标黄', async t => {
  const text = '后天上午约质监站验收，周五前要约好'
  const x = setup(t, { drafts: [aiDraft({ original: text.replace('，', ','), planDate: '2026-10-04', due: '2026-10-09' })], duplicates: [] })
  const d = (await x.run(text)).drafts[0]
  assert.equal(d.planDate, '2026-10-06'); assert.equal(d.planDateUnsure, undefined)
  assert.equal(d.due, '2026-10-09'); assert.equal(d.dueReason, '规则没认出来，按 AI 的，核对一下')
})
test('I4 D5 P2 编号与 NFKC 规范化后用规则日期', async t => {
  const text = '王工：①明天上午把闭水试验记录发我 ②周五前把进度计划给我看一下'
  const x = setup(t, { drafts: [aiDraft({ original: '①明天上午把闭水试验记录发我', planDate: '2026-10-04' }),
    aiDraft({ original: '②周五前把进度计划给我看一下', planDate: null, due: '2026-10-03' })], duplicates: [] })
  const d = (await x.run(text)).drafts
  assert.equal(d[0].planDate, '2026-10-05'); assert.equal(d[1].due, '2026-10-09')
  assert.equal(d[0].planDateUnsure, undefined); assert.equal(d[1].dueReason, '本周这天已经过了，先按下周')
})
test('I4 D5 P3 AI 额外拆分分别解析片段，两条均用规则日期', async t => {
  const text = '明天给王工打电话，后天去现场看钢筋'
  const x = setup(t, { drafts: [aiDraft({ original: '明天给王工打电话', planDate: '2026-10-04' }),
    aiDraft({ original: '后天去现场看钢筋', planDate: '2026-10-05' })], duplicates: [] })
  const d = (await x.run(text)).drafts
  assert.deepEqual(d.map((r: any) => r.planDate), ['2026-10-05', '2026-10-06'])
  assert.ok(d.every((r: any) => !r.planDateUnsure))
})
test('D5 非原话片段丢弃，查重索引随有效草稿重排', async t => {
  const text = '１、明天联系监理\n（２）后天买菜'
  const x = setup(t, { drafts: [aiDraft({ original: '1.明天联系监理' }), aiDraft({ original: '北京出差' }),
    aiDraft({ original: '(2)后天买菜' })], duplicates: [{ draftIndex: 2, earlierIndex: 0, itemId: null }] })
  const r = await x.run(text)
  assert.equal(r.drafts.length, 2); assert.equal(r.drafts[1].planDate, '2026-10-06')
  assert.deepEqual(r.duplicates, [{ kind: 'batch', draftIndex: 1, earlierIndex: 0 }])
})
test('I5 D3 D4 日常问题转待办提示一致，AI 归属完全忽略', async t => {
  const text = '卫生间漏水'
  const x = setup(t, { drafts: [aiDraft({ original: text, type: 'SITE_ISSUE', category: '质量', domain: 'work' })], duplicates: [] })
  const d = (await x.run(text, 'daily')).drafts[0]
  assert.equal(d.type, 'WORK_TASK'); assert.equal(d.domain, 'daily'); assert.equal(d.domainLocked, false)
  assert.equal(d.typeHint, parseCapture(text, { today: '2026-10-04', now: '10:00', side: 'daily' })[0]!.typeHint)
  assert.equal(d.category, undefined)
})
test('D4 工程忽略 AI 日常归属，最终类型重新计算提示', async t => {
  const x = setup(t, { drafts: [aiDraft({ domain: 'daily' })], duplicates: [] })
  const d = (await x.run()).drafts[0]; assert.equal(d.domain, 'work'); assert.equal(d.domainUnsure, undefined)
})
test('D3 AI 问题拿不准不遮盖日常转换提示', async t => {
  const text = '卫生间漏水'
  const x = setup(t, { drafts: [aiDraft({ original: text, type: 'SITE_ISSUE', typeUnsure: true, typeReason: 'AI 类型推测' })], duplicates: [] })
  const d = (await x.run(text, 'daily')).drafts[0]
  assert.equal(d.type, 'WORK_TASK'); assert.equal(d.typeUnsure, undefined); assert.equal(d.typeReason, undefined)
  assert.equal(d.typeHint, '日常一边不记问题，要记问题请切到工程')
})
test('D4 全部一边的规则归属拿不准保留，AI 不能掩盖', async t => {
  const text = '整理清单'
  const x = setup(t, { drafts: [aiDraft({ original: text, domain: 'daily' })], duplicates: [] })
  const d = (await x.run(text, 'all')).drafts[0]
  const rule = parseCapture(text, { today: '2026-10-04', now: '10:00', side: 'all' })[0]!
  assert.equal(d.domain, rule.domain); assert.equal(d.domainUnsure, true); assert.equal(d.domainReason, rule.domainReason)
})
