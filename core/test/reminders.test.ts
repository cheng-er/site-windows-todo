/* 阶段 2e：提醒调度
 *
 * 「该不该弹」是纯逻辑，能摆开验；「弹出来什么样」只能肉眼看。
 * 所以这一层刻意不碰 Electron 的 Notification —— 分开之后
 * **最容易出骚扰的那部分有了测试**。
 *
 * 三种骚扰各一组用例：闭环了还弹 · 反复弹同一条 · 开机涌出几十条。
 */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { makeHarness } from './helpers.ts'
import { findDueReminders, markFired, pruneFired } from '../src/reminders.ts'

const NOW = '2026-02-02T10:00:00.000Z'
const NOW_MS = Date.parse(NOW)
const iso = (offsetMs: number) => new Date(NOW_MS + offsetMs).toISOString()

/** 给一条事项设提醒。走 RPC，顺便验 patch 那条路能设提醒。 */
function withRemind(h: ReturnType<typeof makeHarness>, remindAt: string, text = '要提醒的') {
  const r = h.rpc.dispatch('items.create', { type: 'WORK_TASK', text }) as { item: { id: string } }
  h.rpc.dispatch('items.patch', { id: r.item.id, remindAt })
  return r.item.id
}

describe('该弹的', () => {
  test('已到时间的会被找出来', () => {
    const h = makeHarness()
    const id = withRemind(h, iso(-60_000))       // 一分钟前
    const due = findDueReminders(h.db, NOW, { nowMs: NOW_MS })
    assert.deepEqual(due.map(d => d.itemId), [id])
  })

  test('还没到时间的不弹', () => {
    const h = makeHarness()
    withRemind(h, iso(60_000))                   // 一分钟后
    assert.equal(findDueReminders(h.db, NOW, { nowMs: NOW_MS }).length, 0)
  })

  test('没设提醒的不弹', () => {
    const h = makeHarness()
    h.rpc.dispatch('items.create', { type: 'WORK_TASK', text: '没提醒' })
    assert.equal(findDueReminders(h.db, NOW, { nowMs: NOW_MS }).length, 0)
  })
})

describe('不该弹的', () => {
  test('已闭环的不弹 —— 事情做完了还提醒是纯骚扰', () => {
    const h = makeHarness()
    const id = withRemind(h, iso(-60_000))
    h.rpc.dispatch('items.toggleDone', { id })
    assert.equal(findDueReminders(h.db, NOW, { nowMs: NOW_MS }).length, 0)
  })

  test('弹过的不再弹 —— 不然每个轮询周期弹一次', () => {
    /* 这条不做的话，一分钟一个通知，用户会直接把通知权限关掉，
     * 于是**真正要紧的那次也收不到**。 */
    const h = makeHarness()
    const id = withRemind(h, iso(-60_000))
    const first = findDueReminders(h.db, NOW, { nowMs: NOW_MS })
    assert.equal(first.length, 1)

    markFired(h.db, first[0]!, NOW_MS)
    assert.equal(findDueReminders(h.db, NOW, { nowMs: NOW_MS }).length, 0)
    void id
  })

  test('过期太久的不补弹 —— 关了三天再打开不该涌出几十条', () => {
    const h = makeHarness()
    withRemind(h, iso(-3 * 24 * 3600_000), '三天前的')
    withRemind(h, iso(-2 * 3600_000), '两小时前的')
    const due = findDueReminders(h.db, NOW, { nowMs: NOW_MS })
    assert.deepEqual(due.map(d => d.text), ['两小时前的'])
  })
})

describe('改了提醒时间要重新弹', () => {
  test('账本按 (id, remind_at) 记，不是只按 id', () => {
    /* 只按 id 记的话，用户把提醒从今天改到明天，
     * 明天那次会被当成「弹过了」而**静默跳过**——
     * 而且没有任何迹象，用户只会觉得「提醒不好使」。 */
    const h = makeHarness()
    const id = withRemind(h, iso(-60_000))
    markFired(h.db, findDueReminders(h.db, NOW, { nowMs: NOW_MS })[0]!, NOW_MS)
    assert.equal(findDueReminders(h.db, NOW, { nowMs: NOW_MS }).length, 0)

    // 改到另一个已到的时刻
    h.rpc.dispatch('items.patch', { id, remindAt: iso(-30_000) })
    const again = findDueReminders(h.db, NOW, { nowMs: NOW_MS })
    assert.equal(again.length, 1, '换了时间就是一次新提醒，必须再弹')
  })

  test('重复 markFired 不炸', () => {
    const h = makeHarness()
    withRemind(h, iso(-60_000))
    const d = findDueReminders(h.db, NOW, { nowMs: NOW_MS })[0]!
    markFired(h.db, d, NOW_MS)
    assert.doesNotThrow(() => markFired(h.db, d, NOW_MS + 1))
  })
})

describe('账本清理', () => {
  test('很久以前的触发记录会被删掉', () => {
    const h = makeHarness()
    withRemind(h, iso(-60_000))
    markFired(h.db, findDueReminders(h.db, NOW, { nowMs: NOW_MS })[0]!, NOW_MS - 90 * 24 * 3600_000)
    pruneFired(h.db, NOW_MS - 30 * 24 * 3600_000)
    assert.equal(h.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM reminder_fired')!.n, 0)
  })

  test('清理不碰近期的', () => {
    const h = makeHarness()
    withRemind(h, iso(-60_000))
    markFired(h.db, findDueReminders(h.db, NOW, { nowMs: NOW_MS })[0]!, NOW_MS)
    pruneFired(h.db, NOW_MS - 30 * 24 * 3600_000)
    assert.equal(h.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM reminder_fired')!.n, 1)
  })
})

/* 时区形态的边界。补的是验收矩阵里点名缺的那一块。
 *
 * R1 修的是「带 offset 的提醒被按字符串比较」——字符串比较下
 * `2026-02-02T18:00:00+08:00` 会被判成晚于 `2026-02-02T10:00:00Z`，
 * 而这两个**是同一个瞬间**。所以这里一律用「同一瞬间的不同写法」当输入，
 * 断言它们的判定结果必须一致。
 *
 * 顺带说明为什么没有真正的夏令时用例：业务时区是 Asia/Shanghai，**它没有 DST**。
 * 真正会出现的是「手机在别的时区」，那表现为任意 offset，下面已经覆盖。
 */
describe('提醒的时区形态', () => {
  /* 全都是 2026-02-02T10:00:00Z 这一个瞬间的不同写法。 */
  const SAME_INSTANT = [
    '2026-02-02T10:00:00.000Z',
    '2026-02-02T18:00:00+08:00',
    '2026-02-02T05:00:00-05:00',
    '2026-02-02T11:00:00+01:00',
    '2026-02-02T19:30:00+09:30',      // 半小时 offset 也得认
  ]

  for (const form of SAME_INSTANT) {
    test(`${form} 早一分钟必弹`, () => {
      const h = makeHarness()
      const id = withRemind(h, form)
      /* 把「现在」推到那个瞬间之后一分钟。 */
      const now = NOW_MS + 60_000
      const due = findDueReminders(h.db, new Date(now).toISOString(), { nowMs: now })
      assert.deepEqual(due.map(d => d.itemId), [id], '同一瞬间的不同写法必须判成同一时刻')
    })

    test(`${form} 晚一分钟不许早弹`, () => {
      const h = makeHarness()
      withRemind(h, form)
      const now = NOW_MS - 60_000
      const due = findDueReminders(h.db, new Date(now).toISOString(), { nowMs: now })
      assert.equal(due.length, 0, '字符串比较会在这里早弹或晚弹')
    })
  }

  test('正好压在提醒时刻上要弹，不能因为「不早于」写成「早于」而漏掉', () => {
    const h = makeHarness()
    const id = withRemind(h, '2026-02-02T18:00:00+08:00')
    const due = findDueReminders(h.db, NOW, { nowMs: NOW_MS })
    assert.deepEqual(due.map(d => d.itemId), [id])
  })
})
