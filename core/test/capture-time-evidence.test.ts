import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseCapture } from '../src/capture/parse.ts'
import { aiDraft, setup } from './capture-ai-fixture.ts'

const invented = { planDate: '2026-10-08', due: '2026-10-09', remind: { date: '2026-10-08', time: '15:30' }, date: '2026-10-07' }
for (const text of ['卫生间漏水', '日常清单', '周工联系监理', '尽快联系监理', '有空联系监理', '过阵子联系监理']) {
  test(`E-R1 无时间依据「${text}」丢掉 AI 时间且不标黄`, async t => {
    const x = setup(t, { drafts: [aiDraft({ original: text, ...invented })], duplicates: [] })
    const d = (await x.run(text)).drafts[0]
    assert.equal(d.planDate, null); assert.equal(d.due, null); assert.equal(d.remind, null); assert.equal(d.date, undefined)
    for (const f of ['planDate', 'due', 'remind', 'date']) { assert.equal(d[`${f}Unsure`], undefined); assert.equal(d[`${f}Reason`], undefined) }
  })
}
test('E-R1 同批日期依据不串用；明天不授权截止和提醒', async t => {
  const x = setup(t, { drafts: [aiDraft({ original: '明天联系监理', ...invented }), aiDraft({ original: '卫生间漏水', ...invented })], duplicates: [] })
  const d = (await x.run('明天联系监理\n卫生间漏水')).drafts
  assert.equal(d[0].planDate, '2026-10-05'); assert.equal(d[0].due, null); assert.equal(d[0].remind, null)
  assert.equal(d[0].date, undefined); assert.equal(d[0].dateReason, undefined)
  assert.equal(d[1].planDate, null); assert.equal(d[1].due, null); assert.equal(d[1].remind, null)
})
test('E-R1 后天和周五前分别支持安排与截止，第二字段仍标黄', async t => {
  const text = '后天去验收，周五前约好'
  const x = setup(t, { drafts: [aiDraft({ original: text, ...invented })], duplicates: [] })
  const d = (await x.run(text)).drafts[0]
  assert.equal(d.planDate, '2026-10-06'); assert.equal(d.due, '2026-10-09'); assert.equal(d.dueReason, '规则没认出来，按 AI 的，核对一下')
  assert.equal(d.remind, null)
})
test('E-R1 显式日期和钟点规则优先，提醒默认值保持', async t => {
  for (const [text, expected] of [['明天下午三点联系监理', { date:'2026-10-05', time:'15:00' }], ['提醒我买材料', { date:'2026-10-05', time:'09:00' }]] as const) {
    const x = setup(t, { drafts: [aiDraft({ original: text, ...invented })], duplicates: [] })
    const d = (await x.run(text)).drafts[0]
    assert.deepEqual(d.remind, expected)
  }
})
test('E-R1 记录默认业务日期今天保留，不能改成 AI 编出的日期', async t => {
  const text = '记录材料进场情况'
  const x = setup(t, { drafts: [aiDraft({ original: text, type:'WORK_NOTE', ...invented })], duplicates: [] })
  const d = (await x.run(text)).drafts[0]
  assert.equal(d.type, 'WORK_NOTE'); assert.equal(d.date, '2026-10-04'); assert.equal(d.dateUnsure, undefined)
})
test('E-r1-I2 后置截止在合并层采用合法 AI 值并标黄',async t=>{
  const text='2026-10-09截止交资料'
  const x=setup(t,{drafts:[aiDraft({original:text,...invented})],duplicates:[]})
  const d=(await x.run(text)).drafts[0]
  assert.equal(d.due,'2026-10-09');assert.equal(d.dueReason,'规则没认出来，按 AI 的，核对一下')
})
test('E-r1-I2 旧例句周五截止现在走规则路径', () => {
  const d = parseCapture('周五截止交资料', { today: '2026-10-04', now: '10:00', side: 'work' })[0]
  assert.ok(d)
  assert.equal(d.planDate, null)
  assert.equal(d.due, '2026-10-09')
  assert.equal(d.remind, null)
  assert.equal(d.date, undefined)
})
test('E-r1-D4 AI 判成记录时业务日期默认今天，不借待办安排日或 AI 日期',async t=>{
  for(const text of ['明天联系监理','记录明晚值班情况','记录2026-10-08验收情况']){
    const x=setup(t,{drafts:[aiDraft({original:text,type:'WORK_NOTE',...invented})],duplicates:[]})
    const d=(await x.run(text)).drafts[0]
    assert.equal(d.date,'2026-10-04');assert.equal(d.dateUnsure,undefined)
  }
})
