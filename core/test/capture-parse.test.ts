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
    const draft = one('5号楼外架连墙件缺两处', { side: 'all' })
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

describe('1.4.3 冒号写法后无分钟不算钟点', () => {
  for (const text of ['08：开会', '08:开会', '设备08：检查', '03：开会']) {
    test(`${text}：不产生时间和提醒`, () => {
      const draft = one(text)
      assert.equal(draft.remind, null)
      assert.equal(draft.planDate, null)
    })
  }

  test('明天08：开会：日期照常识别，时间为空', () => {
    const draft = one('明天08：开会')
    assert.equal(draft.planDate, '2026-09-30')
    assert.equal(draft.remind, null)
  })

  test('冒号后有两位分钟的写法仍是钟点', () => {
    assert.deepEqual(one('08:30开会').remind, { date: '2026-09-30', time: '08:30' })
    assert.deepEqual(one('08：30开会').remind, { date: '2026-09-30', time: '08:30' })
    assert.deepEqual(one('设备08:30检查').remind, { date: '2026-09-30', time: '08:30' })
  })

  test('明天8:05提醒我：带分钟的冒号写法不变', () => {
    const draft = one('明天8:05提醒我')
    assert.equal(draft.planDate, '2026-09-30')
    assert.deepEqual(draft.remind, { date: '2026-09-30', time: '08:05' })
  })

  test('下午3点开会、明天8点：非冒号写法不变', () => {
    assert.deepEqual(one('下午3点开会').remind, { date: '2026-09-29', time: '15:00' })
    assert.deepEqual(one('明天8点').remind, { date: '2026-09-30', time: '08:00' })
  })
})

describe('1.4.3 设计方决定：冒号后无分钟但紧挨时段词按「X点」', () => {
  test('下午8：开会 与 下午8点开会 同为 20:00，确定程度一致', () => {
    const colon = one('下午8：开会')
    assert.deepEqual(colon.remind, { date: '2026-09-29', time: '20:00' })
    assert.deepEqual(colon.remind, one('下午8点开会').remind)
    assert.equal(colon.remindUnsure, one('下午8点开会').remindUnsure)
  })

  test('今晚8:开会 为 20:00，不拿不准，与今晚8点开会一致', () => {
    const draft = one('今晚8:开会')
    assert.deepEqual(draft.remind, { date: '2026-09-29', time: '20:00' })
    assert.deepEqual(draft.remind, one('今晚8点开会').remind)
  })

  test('上午8：开会 为 08:00，与上午8点开会一致', () => {
    const draft = one('上午8：开会')
    assert.deepEqual(draft.remind, { date: '2026-09-30', time: '08:00' })
    assert.deepEqual(draft.remind, one('上午8点开会').remind)
  })

  test('明天下午8：开会：日期照常识别，时间 20:00', () => {
    const draft = one('明天下午8：开会')
    assert.equal(draft.planDate, '2026-09-30')
    assert.deepEqual(draft.remind, { date: '2026-09-30', time: '20:00' })
  })

  test('无时段词的冒号写法仍无时间（反例不变）', () => {
    assert.equal(one('08：开会').remind, null)
    assert.equal(one('设备08：检查').remind, null)
    assert.equal(one('03：开会').remind, null)
    assert.equal(one('明天08：开会').remind, null)
  })
})
// 去掉 original 后比较两条草稿的全部字段。
const withoutOrigin = (draft: ReturnType<typeof one>) => {
  const { original: _original, ...rest } = draft
  return rest
}

describe('1.4.3 r1：冒号钟点的时段词例外覆盖全部现有时段词', () => {
  const words = ['早上', '上午', '中午', '下午', '晚上', '傍晚', '凌晨', '夜里', '午夜', '半夜', '深夜', '清晨', '早晨', '夜晚', '今晚']
  const hoursByWord: Record<string, string[]> = { 夜里: ['1'], 清晨: ['8'], 早晨: ['8'], 凌晨: ['0'], 午夜: ['0'], 半夜: ['0'], 深夜: ['0'] }
  for (const word of words) {
    for (const hour of hoursByWord[word] ?? ['0', '8']) {
      for (const colon of [':', '：']) {
        test(`${word}${hour}${colon}开会 与 ${word}${hour}点开会 结果一致`, () => {
          assert.deepEqual(withoutOrigin(one(`${word}${hour}${colon}开会`)), withoutOrigin(one(`${word}${hour}点开会`)))
        })
      }
    }
  }

  test('凌晨0：开会 给出次日 00:00 提醒（与凌晨0点开会一致）', () => {
    assert.deepEqual(one('凌晨0：开会').remind, { date: '2026-09-30', time: '00:00' })
  })

  test('没有时段词的 08：、设备08： 仍不算钟点', () => {
    assert.equal(one('08：开会').remind, null)
    assert.equal(one('设备08：检查').remind, null)
  })
})

describe('1.4.3 r1：放弃的冒号钟点在标题末尾保留冒号', () => {
  test('08：、第3：、１：、价格08：、明天08：（日期照常识别）的标题保留半角冒号', () => {
    assert.equal(one('08：').title, '08:')
    assert.equal(one('第3：').title, '第3:')
    assert.equal(one('１：').title, '1:')
    assert.equal(one('价格08：').title, '价格08:')
    assert.equal(one('明天08：').title, '08:')
  })

  test('其他标题不受影响：中间冒号保留、其他末尾标点照常剪掉', () => {
    assert.equal(one('08：开会').title, '08:开会')
    assert.equal(one('设备08：检查').title, '设备08:检查')
    assert.equal(one('开会：').title, '开会')
    assert.equal(one('开会。').title, '开会')
  })

  test('冒号钟点被采用时（下午8：开会）标题不带冒号', () => {
    assert.equal(one('下午8：开会').title, '开会')
  })
})

describe('1.4.3 r2：时段词与冒号钟点之间的空白不受回看窗口限制', () => {
  const words = ['早上', '上午', '中午', '下午', '晚上', '傍晚', '凌晨', '夜里', '午夜', '半夜', '深夜', '清晨', '早晨', '夜晚', '今晚']
  for (const word of words) {
    for (const spaces of [15, 40]) {
      for (const colon of [':', '：']) {
        test(`${word}与8之间${spaces}个空格、${colon}：整份草稿与X点一致`, () => {
          const prefix = word + ' '.repeat(spaces)
          assert.deepEqual(withoutOrigin(one(`${prefix}8${colon}开会`)), withoutOrigin(one(`${prefix}8点开会`)))
        })
      }
    }
  }

  test('长空白可以包含制表符和全角空格，正文和标点仍隔断时段词', () => {
    const prefix = '清晨' + '\t\u3000 '.repeat(20)
    assert.deepEqual(withoutOrigin(one(`${prefix}8：开会`)), withoutOrigin(one(`${prefix}8点开会`)))
    assert.equal(one(`清晨${' '.repeat(40)}设备8：开会`).remind, null)
    assert.equal(one(`清晨${' '.repeat(40)}，8：开会`).remind, null)
  })
})

describe('1.4.3 r2：放弃的冒号不受其他已采用时间影响', () => {
  for (const [text, title, time] of [
    ['下午开会08：', '开会08:', '14:00'],
    ['08：检查，下午开会03：', '08:检查， 开会03:', '14:00'],
    ['08：检查，下午3点开会03：', '08:检查， 开会03:', '15:00'],
    ['下午8：开会设备08：', '开会设备08:', '20:00'],
    ['08:30开会设备03：', '开会设备03:', '08:30'],
  ]) {
    test(`${text}：所有放弃位置保留，其他提醒仍为${time}`, () => {
      const draft = one(text!)
      assert.equal(draft.title, title)
      assert.equal(draft.remind?.time, time)
    })
  }
})

describe('1.4.3 r2：用户原有私用区字符不与冒号保护标记碰撞', () => {
  for (const text of ['开会\uE000', '\uE000', '\uE0000\uE001', '开会\uE0000\uE001', '\uE00008：', '08：\uE000', '明天\uE00008：', '下午开会\uE00008：', '\uE000\uE00108：', '\uE0000\uE00108：', '\uE0000\uE001\uE0001\uE00108：']) {
    test(`${JSON.stringify(text)}：原字符保留且内部标记不泄漏`, () => {
      const draft = one(text)
      const expected = text.replace('明天', '').replace('下午', '').replace(/：/g, ':')
      assert.equal(draft.title, expected)
      assert.equal(draft.original, text)
    })
  }
})


describe('1.4.3 r3：冒号例外仅跨横向空白，换行立即隔断', () => {
  for (const word of ['清晨', '今晚']) {
    for (const [name, linebreak] of [['LF', '\n'], ['CRLF', '\r\n'], ['CR', '\r'], ['LS', '\u2028'], ['PS', '\u2029']]) {
      for (const spaces of [0, 15, 40]) {
        for (const colon of [':', '：']) {
          test(`带圈 ${word} ${name} ${spaces}空格 ${colon}：保留8:和独立时段默认`, () => {
            const first = `${word}${linebreak}${' '.repeat(spaces)}8${colon}开会`
            const drafts = parseCapture(`①${first}②检查`, BASE)
            assert.equal(drafts.length, 2)
            assert.equal(drafts[0]!.original, first)
            assert.ok(drafts[0]!.title.includes('8:开会'))
            if (word === '清晨') {
              assert.equal(drafts[0]!.planDate, null)
              assert.equal(drafts[0]!.remind, null)
            } else {
              assert.deepEqual(drafts[0]!.remind, { date: BASE.today, time: '20:00' })
              assert.equal(drafts[0]!.remindUnsure, true)
              assert.ok(drafts[0]!.remindReason?.includes('没说几点'))
            }
            assert.deepEqual(drafts[1], one('检查'))
          })
        }
      }
    }
  }
  for (const linebreak of ['\r', '\u2028', '\u2029', '\v', '\f', '\u0085']) {
    test(`单条 ${JSON.stringify(linebreak)}：不能跨换行或其他非横向空白`, () => {
      const draft = one(`清晨${linebreak}${' '.repeat(40)}8：开会`)
      assert.ok(draft.title.includes('8:开会'))
      assert.equal(draft.remind, null)
    })
  }
  test('横向空格、制表符、全角空格仍与X点一致', () => {
    for (const gap of [' ', '\t', '\u3000', ' \t\u3000'.repeat(1024)]) {
      assert.deepEqual(withoutOrigin(one(`清晨${gap}8：开会`)), withoutOrigin(one(`清晨${gap}8点开会`)))
    }
  })
})

describe('1.4.3 r3：冒号标记选择保持线性且不碰撞', () => {
  test('20000个已有候选标记的148905字符输入小于250ms', t => {
    const markers = Array.from({ length: 20000 }, (_, i) => `\uE000${i}\uE001 `).join('')
    const text = `明天08:30开会，${markers}设备03:`
    assert.equal(text.length, 148905)
    parseCapture(text, BASE)
    const samples = Array.from({ length: 3 }, () => {
      const start = performance.now()
      const draft = one(text)
      const elapsed = performance.now() - start
      assert.equal(draft.title, `开会，${markers}设备03:`)
      assert.equal(draft.original, text)
      assert.deepEqual(draft.remind, { date: '2026-09-30', time: '08:30' })
      return elapsed
    }).toSorted((a, b) => a - b)
    t.diagnostic(`候选标记中位数 ${samples[1]!.toFixed(3)}ms；上限250ms`)
    assert.ok(samples[1]! < 250, `${samples[1]!.toFixed(3)}ms >= 250ms`)
  })
  test('BMP私用区全占用时仍保留原字符和冒号', () => {
    const payload = Array.from({ length: 0x1900 }, (_, i) => String.fromCharCode(0xE000 + i)).join('')
    const text = `${payload}\uE0000\uE001\uE0001\uE00108：`
    const draft = one(text)
    assert.equal(draft.title, text.replace('：', ':'))
    assert.equal(draft.original, text)
    assert.equal(draft.remind, null)
  })
})

describe('1.4.4 F2（上屏次要-2）：标题首尾成对的括号/引号保留，只去不成对或装饰性的标点', () => {
  test('结尾的成对括号不吃掉', () => {
    assert.equal(one('临边防护栏杆缺失（3号楼西侧）').title, '临边防护栏杆缺失（3号楼西侧）')
    assert.equal(one('临边防护栏杆缺失(3号楼西侧)').title, '临边防护栏杆缺失(3号楼西侧)')
  })

  test('开头的成对括号不去', () => {
    assert.equal(one('（重要）明天交资料').title, '（重要）交资料')
    assert.equal(one('【急】整理验收资料').title, '【急】整理验收资料')
    assert.equal(one('[待定]整理验收资料').title, '[待定]整理验收资料')
  })

  test('各种成对符号首尾都保留', () => {
    assert.equal(one('复核「隐蔽验收」').title, '复核「隐蔽验收」')
    assert.equal(one('学习《安全生产法》').title, '学习《安全生产法》')
    assert.equal(one('“三检制”落实情况').title, '“三检制”落实情况')
    assert.equal(one('复核【B区】').title, '复核【B区】')
  })

  test('句末标点、装饰性首尾标点照旧去掉', () => {
    assert.equal(one('材料进场。').title, '材料进场')
    assert.equal(one('！！材料进场！！').title, '材料进场')
    assert.equal(one('——材料进场…').title, '材料进场')
  })

  test('不成对的括号照旧去掉', () => {
    assert.equal(one('临边防护栏杆缺失（3号楼西侧').title, '临边防护栏杆缺失（3号楼西侧')
    assert.equal(one('（整理验收资料').title, '整理验收资料')
    assert.equal(one('整理验收资料）').title, '整理验收资料')
    assert.equal(one('整理验收资料（').title, '整理验收资料')
    assert.equal(one('》整理验收资料《').title, '整理验收资料')
  })

  test('成对括号外的句末标点去掉、括号留下', () => {
    assert.equal(one('临边防护栏杆缺失（3号楼西侧）。').title, '临边防护栏杆缺失（3号楼西侧）')
    assert.equal(one('，（重要）整理验收资料').title, '（重要）整理验收资料')
  })

  test('剪掉日期/时间后不在保留下来的括号旁边留空格', () => {
    assert.equal(one('明天（八点建议领校准仪）').title, '（建议领校准仪）')
    assert.equal(one('明天【八点建议】').title, '【建议】')
    assert.equal(one('整理明天资料').title, '整理 资料')   /* 不贴括号的空格不在这次范围里，照旧 */
  })

  test('只有标点时仍回退原话', () => {
    assert.equal(one('（）').title, '（）')
  })

  test('返工 r1（终验 M1）：首尾没有正文的空括号、空引号是装饰，照样去掉', () => {
    assert.equal(one('（）复核资料（）').title, '复核资料')
    assert.equal(one('“”复核资料“”').title, '复核资料')
    assert.equal(one('【 】复核资料').title, '复核资料')
    assert.equal(one('（（））复核资料').title, '复核资料')
    assert.equal(one('（（重要））复核资料').title, '（（重要））复核资料')   /* 里面有正文就保留，含外层 */
  })

  test('返工 r1（终验 M1）：剪掉日期后剩下的空括号不留，安排日照常识别', () => {
    const draft = one('（明天）复核资料')
    assert.equal(draft.title, '复核资料')
    assert.equal(draft.planDate, '2026-09-30')
    assert.equal(one('复核资料（明天）').title, '复核资料')
  })

  test('返工 r1（终验 M1）：交叉的括号不配对，首尾按不成对去掉', () => {
    assert.equal(one('（【复核资料）】').title, '复核资料')
    assert.equal(one('【复核（资料】）').title, '复核（资料')
  })
})
