import { test } from 'node:test'
import assert from 'node:assert/strict'
import { scanTimeEvidence } from '../src/capture/time-evidence.ts'

for (const calendar of ['今天', '明天', '后天', '周五', '下周一', '月底', '10月8日', '2026-10-08', '三天后', '３天后']) {
  test(`E-T1 日历白名单 ${calendar}`, () => {
    assert.equal(scanTimeEvidence(`${calendar}联系监理`).planDate, true)
    assert.equal(scanTimeEvidence(`${calendar}联系监理`).due, false)
    assert.equal(scanTimeEvidence(`${calendar}联系监理`).remind, false)
    assert.equal(scanTimeEvidence(`${calendar}前交资料`).due, true)
    assert.equal(scanTimeEvidence(`截止${calendar}交资料`).due, true)
  })
}
for (const clock of ['三点', '15:30', '下午三点', '下午３点３０分', '上午九点半']) {
  test(`E-T2 明确钟点 ${clock}`, () => assert.equal(scanTimeEvidence(`${clock}联系监理`).remind, true))
}
for (const text of ['日常清单', '周工', '三点建议', '提出三点意见', '尽快', '有空', '过阵子', '3天', '10月', '25:99', '25点', '不要安排今天', '整理昨天的会议纪要', '周五的图纸', '引用“明天联系监理”', '“明天”是旧资料']) {
  test(`E-T3 无依据或歧义保守拒绝 ${text}`, () => assert.deepEqual(scanTimeEvidence(text), { planDate:false, due:false, remind:false, date:false }))
}
test('E-T4 按字段分开；截止与钟点不能放行不存在的安排依据', () => {
  assert.deepEqual(scanTimeEvidence('后天验收，周五前约好'), { planDate:true, due:true, remind:false, date:true })
  assert.deepEqual(scanTimeEvidence('① 15：30联系监理；'), { planDate:false, due:false, remind:true, date:false })
})

for (const text of ['周五截止', '10月8日截止', '截止日期：10月8日', '截止时间:周五']) {
  test(`E-r1-I2 截止语义 ${text}`, () => {
    assert.equal(scanTimeEvidence(text).due, true)
    assert.equal(scanTimeEvidence(text).planDate, false)
  })
}
for (const text of ['一点','地面有一点渗水','墙面裂了一点','快一点处理','第三点：防水','第一点要注意','提了三点问题','三点原因','两点注意事项','差一点漏掉','零点几毫米','第3点整改','重点检查','每周三次巡检','两周一次例会','每周日常检查','周日常清单','一周一次','几周一次','上周五开会说的事','2026-13-45验收','2026-02-29验收']) {
  test(`E-r1-m1 计数及非法日期拒绝 ${text}`, () => {
    assert.deepEqual(scanTimeEvidence(text),{planDate:false,due:false,remind:false,date:false})
  })
}
for(const text of ['明天前往工地','周五前期准备','明天前台交接','后天前门维修','明天前面交接']) {
  test(`E-r1-m1 前不是截止 ${text}`,()=>{
    assert.equal(scanTimeEvidence(text).due,false)
    assert.equal(scanTimeEvidence(text).planDate,true)
  })
}
test('E-r1-m1 真正钟点语境及合法闰日不被计数过滤误伤',()=>{
  for(const text of ['下午一点开会','一点钟联系监理','明天三点联系监理','8点半开会','晚上8点','15:30'])assert.equal(scanTimeEvidence(text).remind,true,text)
  assert.equal(scanTimeEvidence('2028-02-29验收').planDate,true)
})
