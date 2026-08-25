/* 业务日的时区基准 —— 固定 +08:00，不跟机器时区走
 *
 * 这组测试的价值不在「算得对」，在于**它在任何时区的机器上都得出同一个答案**。
 * 实测踩到过：开发机时区是 `America/Los_Angeles`，
 * 而协议把线上格式钉死在 `+08:00`。两者不一致时，
 * **每天有约 15 小时「今天」比北京慢一天**——
 * 而且换个时间点就复现不了，是最难查的那一类。
 */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { todayKey, BUSINESS_TZ_OFFSET_MIN, addDays, toKey, parse } from '../src/domain/date.ts'
import { isoOf } from '../src/sync/protocol.ts'

describe('todayKey：时刻 → 业务日', () => {
  test('北京基准是 480 分钟', () => {
    assert.equal(BUSINESS_TZ_OFFSET_MIN, 480)
  })

  test('**跨日边界按北京算**', () => {
    // 2026-08-24T15:59:59Z = 北京 23:59:59 当天
    assert.equal(todayKey(Date.parse('2026-08-24T15:59:59Z')), '2026-08-24')
    // 再过一秒，北京进入次日
    assert.equal(todayKey(Date.parse('2026-08-24T16:00:00Z')), '2026-08-25')
  })

  test('**这正是机器时区会算错的那个时段**', () => {
    /* 太平洋 09:47（UTC 16:47）——北京已经是次日 00:47。
     * 机器本地取年月日会得到 08-24，正确答案是 08-25。 */
    const ms = Date.parse('2026-08-24T16:47:00Z')
    assert.equal(todayKey(ms), '2026-08-25')
  })

  test('不依赖机器时区：换任何偏移，同一时刻仍是同一个业务日', () => {
    const ms = Date.parse('2026-08-24T09:47:28Z')
    /* `todayKey` 只用 `getUTC*`，机器 TZ 影响不了它。
     * 这里显式传不同的 tz 参数，验证「换基准才会变」——
     * 也就是说变化只可能来自我们自己的选择，不会来自运行环境。 */
    assert.equal(todayKey(ms), '2026-08-24', '北京 17:47')
    assert.equal(todayKey(ms, -420), '2026-08-24', '太平洋 02:47，同一天')
    assert.equal(todayKey(ms, 0), '2026-08-24', 'UTC 09:47，同一天')
    // 挑一个真会分歧的时刻
    const ms2 = Date.parse('2026-08-24T20:00:00Z')
    assert.equal(todayKey(ms2), '2026-08-25', '北京 04:00 次日')
    assert.equal(todayKey(ms2, -420), '2026-08-24', '太平洋 13:00 当天')
  })
})

describe('与协议线格式同一个基准', () => {
  test('`isoOf` 与 `todayKey` 用的是同一个常量', () => {
    /* 两者若各写各的 480，改一处漏一处时会出现
     * 「线上时间是 +08:00、业务日却按别的算」——那种不一致极难发现。 */
    const ms = Date.parse('2026-08-24T16:00:00Z')
    assert.equal(todayKey(ms), '2026-08-25')
    assert.ok(isoOf(ms).startsWith('2026-08-25'), isoOf(ms))
    assert.ok(isoOf(ms).endsWith('+08:00'))
  })
})

describe('键上的算术与时区无关（所以那部分不用改）', () => {
  test('parse 与 toKey 对称，转一圈还是自己', () => {
    for (const k of ['2026-01-01', '2026-08-24', '2026-12-31', '2026-02-28']) {
      assert.equal(toKey(parse(k)), k)
    }
  })

  test('加减天数只在键上做，不经过「现在」', () => {
    assert.equal(addDays('2026-08-24', 1), '2026-08-25')
    assert.equal(addDays('2026-12-31', 1), '2027-01-01')
    assert.equal(addDays('2026-08-24', -1), '2026-08-23')
  })
})
