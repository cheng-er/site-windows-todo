import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { parseCapture, type ParseContext } from '../src/capture/parse.ts'

const BASE: ParseContext = { today: '2026-09-29', now: '10:00', side: 'work' }

function one(text: string, changes: Partial<ParseContext> = {}) {
  const drafts = parseCapture(text, { ...BASE, ...changes })
  assert.equal(drafts.length, 1)
  return drafts[0]!
}

describe('随手记规则识别', () => {
  test('明天下午三点：待办、安排日、提醒和清理后的标题', () => {
    const draft = one('明天下午三点给监理回电话')
    assert.equal(draft.original, '明天下午三点给监理回电话')
    assert.equal(draft.title, '给监理回电话')
    assert.equal(draft.type, 'WORK_TASK')
    assert.equal(draft.typeBy, 'default')
    assert.equal(draft.planDate, '2026-09-30')
    assert.equal(draft.due, null)
    assert.deepEqual(draft.remind, { date: '2026-09-30', time: '15:00' })
    assert.equal(draft.domain, 'work')
  })

  test('周五前是截止，不是安排日', () => {
    const draft = one('周五前报下周劳务人数')
    assert.equal(draft.due, '2026-10-02')
    assert.equal(draft.planDate, null)
    assert.equal(draft.remind, null)
    assert.equal(draft.title.includes('周五前'), false)
  })

  test('下周二提前：前一天安排并解释推断', () => {
    const draft = one('下周二停水，提前跟班组说一声')
    assert.equal(draft.planDate, '2026-10-05')
    assert.equal(draft.planDateUnsure, true)
    assert.match(draft.planDateReason!, /提前.*前一天/)
  })

  test('过两天提醒我：日常、模糊日期和默认提醒时间都解释清楚', () => {
    const draft = one('过两天提醒我给家里交电费', { side: 'all' })
    assert.equal(draft.domain, 'daily')
    assert.equal(draft.planDate, '2026-10-01')
    assert.equal(draft.planDateUnsure, true)
    assert.match(draft.planDateReason!, /过两天/)
    assert.deepEqual(draft.remind, { date: '2026-10-01', time: '09:00' })
    assert.equal(draft.remindUnsure, true)
    assert.match(draft.remindReason!, /没说几点/)
    assert.equal(draft.title, '给家里交电费')
  })

  test('楼号不当日期；外架缺件判为安全问题并锁定工程', () => {
    const draft = one('5号楼外架连墙件缺两处', { side: 'daily' })
    assert.equal(draft.type, 'SITE_ISSUE')
    assert.equal(draft.typeBy, 'rule')
    assert.equal(draft.category, '安全')
    assert.equal(draft.domain, 'work')
    assert.equal(draft.domainLocked, true)
    assert.equal(draft.planDate, null)
    assert.equal(draft.title, draft.original)
  })

  test('三点开会：下午三点已过，提醒推到明天并说明猜测', () => {
    const draft = one('三点开会', { now: '16:00' })
    assert.deepEqual(draft.remind, { date: '2026-09-30', time: '15:00' })
    assert.equal(draft.remindUnsure, true)
    assert.match(draft.remindReason!, /没说上午还是下午|今天这个时间已经过了/)
    assert.equal(draft.remindReason!.match(/今天这个时间已经过了/g)?.length, 1)
    assert.equal(draft.planDate, '2026-09-30')
    assert.equal(draft.planDateUnsure, true)
  })

  test('只说钟点时，默认今天的安排日也说明日期推断', () => {
    const draft = one('三点开会')
    assert.equal(draft.planDate, '2026-09-29')
    assert.equal(draft.planDateUnsure, true)
    assert.match(draft.planDateReason!, /没说哪天.*今天/)
    assert.match(draft.remindReason!, /没说哪天.*今天/)
  })

  test('本周已过的周一推到下周', () => {
    const draft = one('周一交资料')
    assert.equal(draft.planDate, '2026-10-05')
    assert.equal(draft.planDateUnsure, true)
    assert.match(draft.planDateReason!, /本周这天已经过了/)
  })

  test('本月已过的号数推到下月，跨年时仍是有效日期', () => {
    const draft = one('5号交资料', { today: '2026-12-30' })
    assert.equal(draft.planDate, '2027-01-05')
    assert.equal(draft.planDateUnsure, true)
    assert.match(draft.planDateReason!, /本月这天已经过了/)
  })

  test('今年已过的月日推到明年', () => {
    const draft = one('1月5日前交结算资料')
    assert.equal(draft.due, '2027-01-05')
    assert.equal(draft.dueUnsure, true)
    assert.match(draft.dueReason!, /今年这天已经过了/)
  })

  test('月底前是当月最后一天', () => {
    const draft = one('月底前整理照片')
    assert.equal(draft.due, '2026-09-30')
    assert.equal(draft.planDate, null)
  })

  test('之前和以前也都是截止词', () => {
    assert.equal(one('周五之前交资料').due, '2026-10-02')
    assert.equal(one('明天以前交资料').due, '2026-09-30')
  })

  test('今晚未说几点默认 20:00', () => {
    const draft = one('今晚给家里打电话')
    assert.deepEqual(draft.remind, { date: '2026-09-29', time: '20:00' })
    assert.equal(draft.remindUnsure, true)
    assert.match(draft.remindReason!, /今晚.*没说几点/)
  })

  test('圈号拆成三条并去掉抬头', () => {
    const drafts = parseCapture('王工：①明天上午把三楼卫生间闭水试验记录发我②周五前报下周劳务人数③物业说下周二停水，提前跟班组说一声', BASE)
    assert.equal(drafts.length, 3)
    assert.equal(drafts[0]!.original, '明天上午把三楼卫生间闭水试验记录发我')
    assert.equal(drafts[1]!.due, '2026-10-02')
    assert.equal(drafts[2]!.planDate, '2026-10-05')
    assert.equal(drafts.some(d => d.title.includes('王工')), false)
  })

  test('多行粘贴逐行拆；短冒号抬头丢弃', () => {
    const drafts = parseCapture('王工：\n明天报材料\n周五前交资料', BASE)
    assert.deepEqual(drafts.map(d => d.original), ['明天报材料', '周五前交资料'])
  })

  test('阿拉伯数字编号拆成多条', () => {
    const drafts = parseCapture('1. 明天报材料 2. 周五前交资料', BASE)
    assert.deepEqual(drafts.map(d => d.original), ['明天报材料', '周五前交资料'])
  })

  test('用户选择记录后类型不改；记录日期取识别值或今天', () => {
    const ctx = { type: 'WORK_NOTE', typeManual: true } as const
    const dated = one('明天开会', ctx)
    assert.equal(dated.type, 'WORK_NOTE')
    assert.equal(dated.typeBy, 'user')
    assert.equal(dated.date, '2026-09-30')
    const undated = one('现场情况良好', ctx)
    assert.equal(undated.date, '2026-09-29')
  })

  test('记录的模糊日期也带推断说明', () => {
    const draft = one('下周记录现场情况', { type: 'WORK_NOTE', typeManual: true })
    assert.equal(draft.date, '2026-10-05')
    assert.equal(draft.dateUnsure, true)
    assert.match(draft.dateReason!, /下周.*周一/)
  })

  test('用户选择问题和分类后都不改', () => {
    const draft = one('外架连墙件缺两处', {
      type: 'SITE_ISSUE', typeManual: true, category: '协调', categoryManual: true,
    })
    assert.equal(draft.type, 'SITE_ISSUE')
    assert.equal(draft.typeBy, 'user')
    assert.equal(draft.category, '协调')
    assert.equal(draft.categoryUnsure, undefined)
    assert.equal(draft.domainLocked, true)
  })

  test('12 月 30 日的后天跨年', () => {
    const draft = one('后天交资料', { today: '2026-12-30' })
    assert.equal(draft.planDate, '2027-01-01')
  })

  test('空输入和全空白输入返回空数组', () => {
    assert.deepEqual(parseCapture('', BASE), [])
    assert.deepEqual(parseCapture(' \n \t ', BASE), [])
  })

  test('全部视图两边词都有或都没有时按工程并标出原因', () => {
    const both = one('给家里和监理打电话', { side: 'all' })
    assert.equal(both.domain, 'work')
    assert.equal(both.domainUnsure, true)
    assert.match(both.domainReason!, /两边的词都有/)
    const neither = one('整理照片', { side: 'all' })
    assert.equal(neither.domain, 'work')
    assert.equal(neither.domainUnsure, true)
    assert.match(neither.domainReason!, /看不出属于哪一边/)
  })

  test('问题分类无词表命中时按质量并标出原因', () => {
    const draft = one('墙面破损')
    assert.equal(draft.category, '质量')
    assert.equal(draft.categoryUnsure, true)
    assert.match(draft.categoryReason!, /看不出属于哪一类/)
  })

  test('今晚有明确钟点时应按晚上解释', () => {
    const draft = one('今晚8点给家里打电话')
    assert.deepEqual(draft.remind, { date: '2026-09-29', time: '20:00' })
  })

  test('无效钟点和无效月日不静默滚动到别的日期', () => {
    const badTime = one('25:80开会')
    assert.equal(badTime.remind, null)
    assert.equal(badTime.title, '25:80开会')
    const badDate = one('2月31日前交资料')
    assert.equal(badDate.due, null)
    assert.equal(badDate.title, '2月31日前交资料')
  })

  test('今晚带了无效钟点时不误用“没说几点”的默认 20:00', () => {
    const draft = one('今晚25点给家里打电话')
    assert.equal(draft.remind, null)
    assert.equal(draft.title, '25点给家里打电话')
  })

  test('没有日期的“提醒我”默认明天时解释日期和钟点', () => {
    const draft = one('提醒我交资料')
    assert.deepEqual(draft.remind, { date: '2026-09-30', time: '09:00' })
    assert.equal(draft.remindUnsure, true)
    assert.match(draft.remindReason!, /没说哪天.*明天/)
    assert.match(draft.remindReason!, /没说几点.*9:00/)
  })

  test('清理“记得”后仍去掉首尾标点；清空时回退原文', () => {
    assert.equal(one('记得，明天给监理回电话！').title, '给监理回电话')
    assert.equal(one('提醒我').title, '提醒我')
  })

  test('跨月与闰年按真实日历加天数', () => {
    assert.equal(one('后天交资料', { today: '2027-02-27' }).planDate, '2027-03-01')
    assert.equal(one('后天交资料', { today: '2028-02-28' }).planDate, '2028-03-01')
  })

  test('闰日已过时不生成下一年的无效 2 月 29 日', () => {
    const draft = one('2月29日前交资料', { today: '2028-03-01' })
    assert.equal(draft.due, null)
    assert.equal(draft.title, '2月29日前交资料')
  })
})

describe('返工 r1：终验 D1 数字片段必须完整匹配', () => {
  test('明天9:100开会：100 分钟无效', () => {
    const draft = one('明天9:100开会')
    assert.equal(draft.remind, null)
    assert.equal(draft.title, '9:100开会')
  })

  test('明天100点开会：不能截取尾部 00 点', () => {
    const draft = one('明天100点开会')
    assert.equal(draft.remind, null)
    assert.equal(draft.title, '100点开会')
  })

  test('今晚123点开会：不能截取尾部 23 点或回退默认', () => {
    const draft = one('今晚123点开会')
    assert.equal(draft.remind, null)
    assert.equal(draft.title, '123点开会')
  })

  test('明天9:000开会：不能截取前两位分钟', () => {
    const draft = one('明天9:000开会')
    assert.equal(draft.remind, null)
    assert.equal(draft.title, '9:000开会')
  })

  test('112月1日前交资料：不能截出 12 月', () => {
    const draft = one('112月1日前交资料')
    assert.equal(draft.due, null)
    assert.equal(draft.title, draft.original)
  })

  test('2月310日前交资料：不能截出其他日号', () => {
    const draft = one('2月310日前交资料')
    assert.equal(draft.due, null)
    assert.equal(draft.title, draft.original)
  })

  test('123号前交资料：不能截出 23 号', () => {
    const draft = one('123号前交资料')
    assert.equal(draft.due, null)
    assert.equal(draft.title, draft.original)
  })
})

describe('返工 r1：终验 D2 先选年份再验证闰日', () => {
  test('2027-12-30：目标是 2028 闰日', () => {
    const draft = one('2月29日前交资料', { today: '2027-12-30' })
    assert.equal(draft.due, '2028-02-29')
    assert.equal(draft.dueUnsure, true)
    assert.match(draft.dueReason!, /今年这天已经过了，先按明年/)
    assert.equal(draft.title, '交资料')
  })

  test('2027-03-01：目标仍是 2028 闰日', () => {
    const draft = one('2月29日前交资料', { today: '2027-03-01' })
    assert.equal(draft.due, '2028-02-29')
    assert.equal(draft.dueUnsure, true)
    assert.match(draft.dueReason!, /今年这天已经过了，先按明年/)
  })

  test('2095-09-29：目标是 2096 闰日', () => {
    const draft = one('2月29日前交资料', { today: '2095-09-29' })
    assert.equal(draft.due, '2096-02-29')
    assert.equal(draft.dueUnsure, true)
    assert.match(draft.dueReason!, /今年这天已经过了，先按明年/)
  })

  test('2399-12-31：目标是 2400 闰日', () => {
    const draft = one('2月29日前交资料', { today: '2399-12-31' })
    assert.equal(draft.due, '2400-02-29')
    assert.equal(draft.dueUnsure, true)
    assert.match(draft.dueReason!, /今年这天已经过了，先按明年/)
  })

  test('2099-12-31：2100 不是闰年，应拒绝', () => {
    const draft = one('2月29日前交资料', { today: '2099-12-31' })
    assert.equal(draft.due, null)
    assert.equal(draft.title, draft.original)
  })
})
