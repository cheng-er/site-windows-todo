import { test } from 'node:test'
import assert from 'node:assert/strict'
import { METHODS, RpcError } from '../src/rpc.ts'
import { parseCapture } from '../src/capture/parse.ts'
import { setup, aiDraft } from './capture-ai-fixture.ts'

test('C01 正常识别：结构化 fast 请求，返回来源且零写库', async t => {
  const x = setup(t)
  const before = x.h.db.all('SELECT * FROM meta')
  const r = await x.run()
  assert.equal(r.source, 'ai'); assert.equal(r.provider, '本地测试'); assert.equal(r.model, 'fake-model')
  assert.equal(r.drafts[0].title, '联系监理'); assert.equal(r.drafts[0].planDate, '2026-10-05')
  assert.ok(x.calls[0]?.schema); assert.deepEqual(x.h.db.all('SELECT * FROM meta'), before)
  assert.deepEqual(x.h.broadcasts, [])
  const request = JSON.stringify(x.calls[0])
  assert.match(request, /Asia\/Shanghai/); assert.match(request, /2026-10-04/); assert.match(request, /星期日/)
})
test('C02 非法字段回规则并标黄；规则已有的日期和钟点不因 AI 非法而标黄', async t => {
  const text = '明天下午三点检查外架隐患，月底前处理'
  const x = setup(t, { drafts: [aiDraft({ original: text, type: 'BAD', category: 'BAD', domain: 'BAD', planDate: '2026-02-30', due: '明天', remind: { date: '2026-10-05', time: '25:00' }, date: 'BAD' })], duplicates: [] })
  const d = (await x.run(text)).drafts[0]
  assert.equal(d.type, 'SITE_ISSUE'); assert.equal(d.category, '安全'); assert.equal(d.domain, 'work')
  assert.equal(d.planDate, '2026-10-05'); assert.equal(d.due, null); assert.deepEqual(d.remind, { date: '2026-10-05', time: '15:00' })
  for (const f of ['type', 'category', 'due']) {
    assert.equal(d[`${f}Unsure`], true, f); assert.equal(d[`${f}Reason`], 'AI 给的不对，按规则', f)
  }
  assert.equal(d.planDateUnsure, undefined); assert.equal(d.remindUnsure, undefined)
  assert.equal(d.domainUnsure, undefined)
  assert.equal(d.date, undefined); assert.equal(d.dateReason, undefined)
})
test('C03 工程问题锁工程，忽略 AI 返回日常', async t => {
  const x = setup(t, { drafts: [aiDraft({ original: '卫生间渗水', type: 'SITE_ISSUE', category: '质量', domain: 'daily' })], duplicates: [] })
  const d = (await x.run('卫生间渗水', 'work')).drafts[0]
  assert.equal(d.domain, 'work'); assert.equal(d.domainLocked, true)
})
test('C04 以 AI 条数为准，上限 50', async t => {
  const x = setup(t, { drafts: Array.from({ length: 55 }, (_, i) => aiDraft({ title: `事项${i}` })), duplicates: [] })
  assert.equal((await x.run()).drafts.length, 50)
})
test('C05 查重仅接受发出的 id 和合法前条索引', async t => {
  const x = setup(t, { drafts: [aiDraft(), aiDraft()], duplicates: [
    { draftIndex: 0, itemId: 'unknown', earlierIndex: null },
    { draftIndex: 0, itemId: 'it-1', earlierIndex: null },
    { draftIndex: 1, earlierIndex: 0, itemId: null },
    { draftIndex: 0, earlierIndex: 1, itemId: null },
  ] })
  x.h.svc.create({ type: 'WORK_TASK', text: '已有监理事项' })
  // harness 的创建时间早于 60 天，因此这个 id 也不能被接受。
  assert.deepEqual((await x.run()).duplicates, [{ kind: 'batch', draftIndex: 1, earlierIndex: 0 }])
})
test('C06 title 关闭：请求体没有任何已有事项标题或 id，其他开关不扩大范围', async t => {
  const x = setup(t, undefined, true, false)
  x.h.svc.create({ type: 'WORK_TASK', text: '绝不外发的已有标题', note: '绝不外发的备注' })
  await x.run()
  const body = JSON.stringify(x.calls[0])
  assert.doesNotMatch(body, /绝不外发|it-1/)
  assert.equal(Object.hasOwn(JSON.parse(x.calls[0]!.messages[0]!.content), 'existingItems'), false)
})
test('C07 未配置零请求，界面可保持规则版', async t => {
  const x = setup(t, undefined, false)
  const r = await x.run(); assert.equal(r.source, 'rules'); assert.equal(r.fail, undefined); assert.equal(x.calls.length, 0)
})
for (const reason of ['timeout', 'network', 'http', 'bad-json', 'aborted', 'not-configured'] as const) {
  test(`C08 ${reason} 失败保留规则和原因`, async t => {
    const x = setup(t); x.fail(reason)
    const r = await x.run(); assert.equal(r.source, 'rules'); assert.equal(r.fail.reason, reason); assert.equal(r.drafts[0].title, '联系监理')
  })
}
test('C09 编造标题不做不可靠拦截，原文由程序保留，提示词约束事实', async t => {
  const x = setup(t, { drafts: [aiDraft({ title: '李工在北京花了 999 元' })], duplicates: [] })
  const r = await x.run()
  assert.equal(r.drafts[0].title, '李工在北京花了 999 元'); assert.equal(r.drafts[0].original, '明天联系监理')
  assert.match(x.calls[0]!.system!, /不能编造.*人名.*地点.*数字/)
})
test('C10 recognize 是 local-only read 且无 AI 标记；远程与信封被拒', t => {
  const x = setup(t)
  assert.equal(METHODS['capture.recognize']?.kind, 'read'); assert.equal(METHODS['capture.recognize']?.permission, 'local-only'); assert.equal(METHODS['capture.recognize']?.ai, undefined)
  for (const [params, caller] of [[{}, 'remote'], [{ text: 'x', side: 'work', __ai: { opId: 'o', provider: 'p', model: 'm' } }, 'local']] as const) {
    assert.throws(() => x.rpc.dispatch('capture.recognize', params, caller), (e: unknown) => e instanceof RpcError && e.code === 'FORBIDDEN')
  }
})
test('C12 已有候选限定当前侧、未闭环、60 天、最多 200，外发仅标题与 id', async t => {
  const x = setup(t, { drafts: [aiDraft()], duplicates: [{ draftIndex: 0, earlierIndex: null, itemId: 'current-1' }] })
  const now = Date.now()
  for (let i = 0; i < 205; i++) {
    const id = x.h.seed({ id: `current-${i}`, text: `工程候选${i}` })
    x.h.db.run('UPDATE items SET created_at_ms = ?, note = ? WHERE id = ?', now - i * 1000, '禁止外发备注', id)
  }
  const daily = x.h.seed({ id: 'daily', text: '其他侧标题' })
  x.h.db.run("UPDATE items SET domain = 'daily', created_at_ms = ? WHERE id = ?", now, daily)
  x.h.seed({ id: 'old', text: '太老的标题' })
  const closed = x.h.seed({ id: 'closed', text: '闭环标题', status: 'DONE' })
  x.h.db.run('UPDATE items SET created_at_ms = ? WHERE id = ?', now, closed)
  const r = await x.run()
  const body = JSON.parse(x.calls[0]!.messages[0]!.content)
  assert.equal(body.existingItems.length, 200)
  assert.deepEqual(body.existingItems[0], { id: 'current-0', title: '工程候选0' })
  assert.doesNotMatch(JSON.stringify(body), /禁止外发|其他侧标题|太老的标题|闭环标题/)
  assert.deepEqual(r.duplicates, [{ kind: 'existing', draftIndex: 0, itemId: 'current-1', title: '工程候选1' }])
})
test('C13 AI 标题超出保存接口上限回规则标题；空响应返回 bad-json', async t => {
  const x = setup(t, { drafts: [aiDraft({ title: '长'.repeat(5001) })], duplicates: [] })
  assert.equal((await x.run()).drafts[0].title, '联系监理')
  const empty = setup(t, { drafts: [], duplicates: [] })
  assert.equal((await empty.run()).fail.reason, 'bad-json')
})

test('C14 r1 规则有安排日、AI 给错：规则优先，不继承 AI 的拿不准', async t => {
  const x = setup(t, { drafts: [aiDraft({ planDate: '2026-10-04', planDateUnsure: true, planDateReason: 'AI 算错' })], duplicates: [] })
  const d = (await x.run()).drafts[0]
  assert.equal(d.planDate, '2026-10-05'); assert.equal(d.planDateUnsure, undefined); assert.equal(d.planDateReason, undefined)
})
test('C15 r1 规则有安排日、AI 漏了：保留规则及规则原有拿不准', async t => {
  const text = '过两天联系监理'
  const x = setup(t, { drafts: [aiDraft({ original: text, planDate: null })], duplicates: [] })
  const d = (await x.run(text)).drafts[0]
  assert.equal(d.planDate, '2026-10-06'); assert.equal(d.planDateUnsure, true)
  assert.equal(d.planDateReason, '「过两天」没说哪天，先按后天')
})
test('C16 r1 规则没有安排日、AI 有：合法值采用并标黄，非法值仍拒绝', async t => {
  const text = '2026-10-08联系监理'
  const x = setup(t, { drafts: [aiDraft({ original: text, planDate: '2026-10-08' })], duplicates: [] })
  const d = (await x.run(text)).drafts[0]
  assert.equal(d.planDate, '2026-10-08'); assert.equal(d.planDateUnsure, true); assert.equal(d.planDateReason, '规则没认出来，按 AI 的，核对一下')
  const bad = setup(t, { drafts: [aiDraft({ original: text, planDate: '2026-02-30' })], duplicates: [] })
  const invalid = (await bad.run(text)).drafts[0]
  assert.equal(invalid.planDate, null); assert.equal(invalid.planDateReason, 'AI 给的不对，按规则')
})
test('C17 r2 后天由规则兜住，第二日期截止采用 AI 并标黄', async t => {
  const text = '后天上午约质监站验收，周五前要约好'
  const x = setup(t, { drafts: [aiDraft({ original: text, planDate: '2026-10-04', due: '2026-10-09', remind: null })], duplicates: [] })
  const d = (await x.run(text)).drafts[0]
  assert.equal(d.planDate, '2026-10-06'); assert.equal(d.due, '2026-10-09')
  assert.deepEqual(d.remind, { date: '2026-10-06', time: '09:00' }); assert.equal(d.dueUnsure, true)
  assert.equal(d.dueReason, '规则没认出来，按 AI 的，核对一下')
  assert.equal(d.remindReason, '「上午」没说几点，先按 9:00')
})
test('C18 r1 规则明确提醒：AI 给错或漏给都保留规则日期与钟点', async t => {
  const text = '明天下午三点联系监理'
  for (const remind of [null, { date: '2026-10-04', time: '09:00' }]) {
    const x = setup(t, { drafts: [aiDraft({ original: text, remind })], duplicates: [] })
    const d = (await x.run(text)).drafts[0]
    assert.deepEqual(d.remind, { date: '2026-10-05', time: '15:00' }); assert.equal(d.remindUnsure, undefined)
  }
})
test('C19 E-r1-D4 AI 识别为记录时，业务日期默认记下这天，不借安排日', async t => {
  const text = '后天记录材料进场情况'
  const x = setup(t, { drafts: [aiDraft({ original: text, type: 'WORK_NOTE', date: '2026-10-04' })], duplicates: [] })
  const d = (await x.run(text)).drafts[0]
  assert.equal(d.type, 'WORK_NOTE'); assert.equal(d.date, '2026-10-04'); assert.equal(d.dateUnsure, undefined)
})
test('C20 r1 多条按原文片段对齐：重排仍匹配；额外拆分不借用数组序号的日期', async t => {
  const first = '明天给王工发闭水试验记录', second = '后天联系监理确认验收'
  const x = setup(t, { drafts: [aiDraft({ original: second, planDate: null }), aiDraft({ original: first, planDate: '2026-10-04' }),
    aiDraft({ original: '联系监理确认验收', planDate: '2026-10-08' })], duplicates: [] })
  const d = (await x.run(`${first}\n${second}`)).drafts
  assert.equal(d.length, 3); assert.equal(d[0].planDate, '2026-10-06'); assert.equal(d[1].planDate, '2026-10-05')
  assert.equal(d[0].original, second); assert.equal(d[1].original, first)
  assert.equal(d[2].planDate, null); assert.equal(d[2].planDateReason, undefined)
})
test('C21 r2 原文片段不属于输入丢弃，全部无效则格式失败降级', async t => {
  const text = '后天联系监理'
  const x = setup(t, { drafts: [aiDraft({ original: '明天去北京' })], duplicates: [] })
  const r = await x.run(text), d = r.drafts[0]
  assert.equal(r.source, 'rules'); assert.equal(r.fail.reason, 'bad-json'); assert.equal(d.original, text); assert.equal(d.planDate, '2026-10-06')
})
test('C22 E-R1 未识别但有明确原文依据的 AI 截止和提醒标黄；记录业务日期默认今天', async t => {
  const text = '2026-10-08以前整理材料记录，零点联系监理'
  const x = setup(t, { drafts: [aiDraft({ original: text, type: 'WORK_NOTE', planDate: null,
    due: '2026-10-08', remind: { date: '2026-10-08', time: '00:00' }, date: '2026-10-07' })], duplicates: [] })
  const d = (await x.run(text)).drafts[0]
  assert.equal(d.due, '2026-10-08'); assert.deepEqual(d.remind, { date: '2026-10-08', time: '00:00' }); assert.equal(d.date, '2026-10-04')
  for (const f of ['due', 'remind']) { assert.equal(d[`${f}Unsure`], true); assert.equal(d[`${f}Reason`], '规则没认出来，按 AI 的，核对一下') }
  assert.equal(d.dateUnsure, undefined)
})
test('C22 旧全角例句现在走规则路径', () => {
  const d = parseCapture('２０２６-１０-０８以前整理材料记录，１５：３０联系监理', { today: '2026-10-04', now: '10:00', side: 'work' })[0]
  assert.ok(d)
  assert.equal(d.planDate, '2026-10-04')
  assert.equal(d.due, null)
  assert.deepEqual(d.remind, { date: '2026-10-04', time: '15:30' })
  assert.equal(d.date, undefined)
})
test('C23 r1 规则提醒有日期时，沿用规则界面的安排日，AI 不能通过安排日改掉提醒日期', async t => {
  const text = '周五前下午三点联系监理'
  const x = setup(t, { drafts: [aiDraft({ original: text, planDate: '2026-10-06' })], duplicates: [] })
  const d = (await x.run(text)).drafts[0]
  assert.equal(d.planDate, '2026-10-09'); assert.equal(d.planDateReason, '没说哪天，按提醒那天')
  assert.deepEqual(d.remind, { date: '2026-10-09', time: '15:00' })
})
test('C24 r2 截止在前不扫描第二日期；原文片段首尾分隔标点可对齐', async t => {
  const text = '周五前交资料，明天联系监理；\n后天整理材料。'
  const x = setup(t, { drafts: [aiDraft({ original: '周五前交资料，明天联系监理；', planDate: null }),
    aiDraft({ original: '后天整理材料。', planDate: null })], duplicates: [] })
  const d = (await x.run(text)).drafts
  assert.equal(d[0].due, '2026-10-09'); assert.equal(d[0].planDate, null); assert.equal(d[1].planDate, '2026-10-06')
})
