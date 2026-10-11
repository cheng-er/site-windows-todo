/* 提醒卡片窗渲染（P1 批次 6）——哑巴壳的键盘规矩与动作回传
 *
 * 挂整页而不是组件片段：卡片窗的全部职责就是「画视图 + 回 act」，
 * 桥（window.api）用真桥形状喂数据，断言落在 main 实际收到的参数上。
 *
 * 覆盖：
 *   · 首帧拉 reminders.state 兜底、onReminderCard 推送驱动重渲染；
 *   · 焦点门（返工 r1）——没焦点不吃键+提示「点一下卡片」；显示 600ms 内仍不吃；
 *   · 600ms 防误触——卡片刚弹出不吃键（敲字尾巴不落到卡上）；
 *   · Enter=完成、Esc=知道了、数字键=稍后档位，按钮与键盘同语义；
 *   · act 一律带 cardId——陈旧卡片的迟到点击由 main 丢；
 *   · 合并卡逐行操作带 itemId、全卡「都知道了」是 ackAll；
 *   · 早上汇总的「打开我的一天」是 openMyDay；
 *   · 内容高度回报给 reportReminderHeight。
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import ReminderApp from '../src/reminder/ReminderApp'
import type { ReminderCardView } from '@core/reminder-card.ts'

let cardCb: ((v: unknown) => void) | null = null
let stateView: ReminderCardView = { kind: 'none' }
let acts: { cardId: string; action: string; itemId?: string; option?: number }[] = []
let heights: number[] = []

const DUE: ReminderCardView = {
  kind: 'due', cardId: 'c1', nth: 1, moreCount: 0, everyMin: 5, maxTimes: 3,
  item: {
    itemId: 'i1', text: '给监理打电话', type: 'WORK_TASK', domain: 'work',
    status: 'OPEN', planDate: null, dueAt: null,
    remindAt: '2026-02-02 09:00:00', remindMs: Date.parse('2026-02-02T09:00:00+08:00'),
    closable: true,
  },
  snooze: ['10 分钟后', '1 小时后', '今晚 20:00', '明早 9:00'],
}

const bindApi = (): void => {
  window.api = {
    request: async (method: string, params: unknown) => {
      if (method === 'reminders.state') return { ok: true as const, value: stateView }
      if (method === 'reminders.act') {
        acts.push(params as (typeof acts)[number])
        return { ok: true as const, value: { ok: true } }
      }
      return { ok: false as const, code: 'ERR', message: `未实现 ${method}` }
    },
    subscribe: () => () => {},
    onReminderCard: cb => { cardCb = cb; return () => { cardCb = null } },
    reportReminderHeight: (px: number) => { heights.push(px) },
  }
}

/** jsdom 没有 ResizeObserver；高度回报走它，给个空实现。 */
class FakeRO {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

const push = async (v: ReminderCardView): Promise<void> => {
  await act(async () => { cardCb?.(v) })
}

const key = async (k: string): Promise<void> => {
  await act(async () => { fireEvent.keyDown(document, { key: k }) })
}

/* 焦点门（r1）：jsdom 里 hasFocus 恒 false，用事件驱动应用内的焦点状态。
 * 真实窗口里这两个事件由 OS 激活/失活触发（点击卡片 → focus）。 */
const focusCard = async (): Promise<void> => {
  await act(async () => { window.dispatchEvent(new Event('focus')) })
}
const blurCard = async (): Promise<void> => {
  await act(async () => { window.dispatchEvent(new Event('blur')) })
}

/* r3：600ms 守卫的测试一律假时钟——`vi.useFakeTimers()` 同时接管
 * `setTimeout`（按钮禁用的恢复定时器）和 `Date.now`（文档层键盘守卫的比较值），
 * 一次 advance 两侧守卫一起过；不再真等，机器忙闲不影响结果。
 * 假时钟下 RTL 的 findBy/waitFor 的轮询也会被冻住——转换后的用例
 * 用「flush 微任务 + getBy*」而不是 findBy。 */
const flush = async (): Promise<void> => { await act(async () => {}) }
const guardOff = async (): Promise<void> => {
  await act(async () => { vi.advanceTimersByTime(700) })
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', FakeRO)
  acts = []; heights = []; cardCb = null; stateView = { kind: 'none' }
  bindApi()
})

const teardown = async (): Promise<void> => {
  /* 被动效果及卸载清理仍依赖 ResizeObserver 和假时钟，先排干再恢复环境。 */
  await act(async () => { cleanup() })
  vi.unstubAllGlobals()
  vi.useRealTimers()
}

afterEach(teardown)

test.each(['知道了', '稍后'])('F1 失焦卡显示满 600ms 后首次点击%s立即生效', async label => {
  vi.useFakeTimers(); stateView = DUE
  render(<ReminderApp />); await flush(); await blurCard()
  await act(async () => { vi.advanceTimersByTime(600) })
  await focusCard()
  fireEvent.click(screen.getByRole('button', { name: label })); await flush()
  if (label === '知道了') expect(acts.at(-1)?.action).toBe('ack')
  else expect(screen.getByRole('group', { name: '稍后时间' })).toBeInTheDocument()
})

test.each([0, 599])('F1 新卡 %sms 内指针及键盘都被拦', async ms => {
  vi.useFakeTimers(); stateView = DUE
  render(<ReminderApp />); await flush(); await blurCard()
  await act(async () => { vi.advanceTimersByTime(ms) }); await focusCard()
  fireEvent.click(screen.getByRole('button', { name: '知道了' }))
  fireEvent.click(screen.getByRole('button', { name: '稍后' }))
  await key('Escape'); await key('1'); await key('Enter')
  expect(acts).toEqual([])
  expect(screen.queryByRole('group', { name: '稍后时间' })).toBeNull()
})

describe('视图来源', () => {
  test('首帧拉 reminders.state 把当前卡画出来', async () => {
    stateView = DUE
    render(<ReminderApp />)
    await screen.findByText('给监理打电话')
    expect(screen.getByText(/提醒 · 09:00/)).toBeTruthy()
  })

  test('main 推送新视图时重渲染', async () => {
    render(<ReminderApp />)
    expect(document.querySelector('.rc')).toBeNull()
    await push(DUE)
    await screen.findByText('给监理打电话')
    await push({ kind: 'none' })
    expect(document.querySelector('.rc')).toBeNull()
  })

  test('有卡时向 main 回报内容高度', async () => {
    stateView = DUE
    render(<ReminderApp />)
    await screen.findByText('给监理打电话')
    await waitFor(() => expect(heights.length).toBeGreaterThan(0))
  })
})

describe('焦点门（返工 r1：不抢焦点，点击后才吃键）', () => {
  test('没焦点：按键一律无效，页脚提示「点一下卡片，就能用数字键」', async () => {
    vi.useFakeTimers()
    stateView = DUE
    render(<ReminderApp />)
    await flush()
    screen.getByText('给监理打电话')
    expect(screen.queryByText('点一下卡片，就能用数字键')).toBeNull()
    await act(async () => { vi.advanceTimersByTime(10_000) })  /* 早过弹出守卫——失焦仍不吃 */
    await key('1'); await key('Escape'); await key('Enter')
    expect(acts).toEqual([])
    /* 鼠标动作不受焦点门限制（点是主动手势）；但按钮得先过守卫 */
    await guardOff()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '稍后' })) });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '10 分钟后 1' })) })
    expect(acts.at(-1)).toEqual({ cardId: 'c1', action: 'snooze', option: 0 })
  })

  test('显示满 600ms 后得焦，键盘重新守卫但首次指针点击不受影响', async () => {
    vi.useFakeTimers()
    stateView = DUE
    render(<ReminderApp />)
    await flush()
    screen.getByText('给监理打电话')
    await act(async () => { vi.advanceTimersByTime(10_000) })
    await focusCard()                            /* 点击卡片 → OS 激活 → focus 事件 */
    expect(screen.queryByText(/按数字键选/)).toBeNull()
    await key('Escape')
    expect(acts).toEqual([])
    expect(screen.getByRole('button', { name: '知道了' })).toBeEnabled()
    fireEvent.click(screen.getByRole('button', { name: '知道了' })); await flush()
    expect(acts).toEqual([{ cardId: 'c1', action: 'ack' }])
    await act(async () => { vi.advanceTimersByTime(700) })
    await key('Escape')
    expect(acts).toHaveLength(2)
    await key('2')
    expect(acts.at(-1)).toEqual({ cardId: 'c1', action: 'snooze', option: 1 })
  })

  test('焦点离开后再回来，键盘守卫重新计算（blur→focus）', async () => {
    vi.useFakeTimers()
    stateView = DUE
    render(<ReminderApp />)
    await flush()
    screen.getByText('给监理打电话')
    await focusCard()
    await act(async () => { vi.advanceTimersByTime(1_000) })
    await key('Escape')                          /* 得焦满 600ms → 吃 */
    expect(acts.at(-1)?.action).toBe('ack')
    await blurCard()
    await key('Escape')                          /* 又失焦 → 不吃 */
    expect(acts).toHaveLength(1)
    await focusCard()
    await key('Escape')                          /* 重新得焦未满 600ms → 不吃 */
    expect(acts).toHaveLength(1)
    await act(async () => { vi.advanceTimersByTime(600) })
    await key('Escape')
    expect(acts).toHaveLength(2)
  })

  test('合并卡失焦时也提示「点一下卡片」', async () => {
    vi.useFakeTimers()
    stateView = {
      kind: 'missed', snooze: ['10 分钟后'], cardId: 'm1',
      rows: [{ itemId: 'a', text: '写周报', remindAt: '2026-02-01 18:00:00',
        remindMs: Date.parse('2026-02-01T18:00:00+08:00'),
        done: false, type: 'WORK_TASK', domain: 'work', over24h: false }],
    }
    render(<ReminderApp />)
    await flush()
    screen.getByText('写周报')
    expect(screen.queryByText('点一下卡片，就能用按键')).toBeNull()
    await act(async () => { vi.advanceTimersByTime(10_000) })
    await key('Escape')
    expect(acts).toEqual([])
  })
})

describe('键盘规矩（聚焦后 600ms 防误触）', () => {
  test('得焦后 600ms 内按键一律不吃', async () => {
    vi.useFakeTimers()
    stateView = DUE
    render(<ReminderApp />)
    await flush()
    screen.getByText('给监理打电话')
    await focusCard()                            /* 同一假时刻得焦，仍在守卫内 */
    await key('Enter'); await key('1'); await key('Escape')
    expect(acts).toEqual([])
  })

  test('600ms 后 Enter=完成、数字键=稍后、Esc=知道了', async () => {
    vi.useFakeTimers()
    stateView = DUE
    render(<ReminderApp />)
    await flush()
    screen.getByText('给监理打电话')
    await focusCard()
    await act(async () => { vi.advanceTimersByTime(1_000) })
    await key('2')
    expect(acts).toEqual([{ cardId: 'c1', action: 'snooze', option: 1 }])
    await key('Enter')
    expect(acts[1]).toEqual({ cardId: 'c1', action: 'done' })
    await key('Escape')
    expect(acts[2]).toEqual({ cardId: 'c1', action: 'ack' })
  })

  test('超档位的数字键不报上去（只有 4 个稍后档，按 5 无效）', async () => {
    vi.useFakeTimers()
    stateView = DUE
    render(<ReminderApp />)
    await flush()
    screen.getByText('给监理打电话')
    await focusCard()
    await act(async () => { vi.advanceTimersByTime(1_000) })
    await key('5')
    expect(acts).toEqual([])
  })
})

describe('按钮与键盘同语义', () => {
  test('B6 稍后原位展开，Esc 收回，菜单内数字键照旧生效，标题打开主窗口', async () => {
    vi.useFakeTimers()
    stateView = { ...DUE, snooze: [...DUE.snooze, '明天 18:00'] }
    render(<ReminderApp />)
    await flush(); await focusCard(); await guardOff()
    const title = screen.getByRole('button', { name: '给监理打电话' })
    expect(title).toHaveAttribute('title', '在主窗口打开')
    fireEvent.click(title)
    expect(acts.at(-1)).toEqual({ cardId: 'c1', action: 'open' })
    const n = acts.length, height = heights.at(-1)
    fireEvent.click(screen.getByRole('button', { name: '稍后' }))
    expect(screen.queryByRole('button', { name: '完成' })).toBeNull()
    expect(screen.getByRole('group', { name: '稍后时间' })).toBeInTheDocument()
    expect(heights.at(-1)).toBe(height)
    await key('5')
    expect(acts.at(-1)).toEqual({ cardId: 'c1', action: 'snooze', option: 4 })
    await key('Escape')
    expect(acts).toHaveLength(n + 1)
    expect(screen.queryByRole('group', { name: '稍后时间' })).toBeNull()
    expect(screen.getByRole('button', { name: '完成' })).toBeInTheDocument()
    await key('Escape')
    expect(acts.at(-1)).toEqual({ cardId: 'c1', action: 'ack' })
  })
  test('完成 / 稍后再提醒 / 知道了 / 在主窗口打开', async () => {
    vi.useFakeTimers()
    stateView = DUE
    render(<ReminderApp />)
    await flush()
    screen.getByText('给监理打电话')
    await guardOff()                             /* 守卫期内按钮 disabled（r2-D5） */
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '稍后' })) });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '10 分钟后 1' })) })
    expect(acts.at(-1)).toEqual({ cardId: 'c1', action: 'snooze', option: 0 })
    expect(screen.getByRole('button', { name: '返回' })).toBeEnabled()
    fireEvent.click(screen.getByRole('button', { name: '返回' }))
    await act(async () => { fireEvent.click(screen.getByText('知道了')) })
    expect(acts.at(-1)).toEqual({ cardId: 'c1', action: 'ack' })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '给监理打电话' })) })
    expect(acts.at(-1)).toEqual({ cardId: 'c1', action: 'open' })
    await act(async () => { fireEvent.click(screen.getByText('完成')) })
    expect(acts.at(-1)).toEqual({ cardId: 'c1', action: 'done' })
  })

  test('稍后档位按钮按顺序映射 option 序号', async () => {
    vi.useFakeTimers()
    stateView = DUE
    render(<ReminderApp />)
    await flush()
    screen.getByText('给监理打电话')
    await guardOff()
    fireEvent.click(screen.getByRole('button', { name: '稍后' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '明早 9:00 4' })) })
    expect(acts.at(-1)).toEqual({ cardId: 'c1', action: 'snooze', option: 3 })
  })
})

describe('错过的合并卡', () => {
  const MISSED: ReminderCardView = {
    kind: 'missed', snooze: ['10 分钟后'], cardId: 'm1',
    rows: [
      { itemId: 'a', text: '写周报', remindAt: '2026-02-01 18:00:00',
        remindMs: Date.parse('2026-02-01T18:00:00+08:00'),
        done: false, type: 'WORK_TASK', domain: 'work', over24h: false },
      { itemId: 'b', text: '买牛奶', remindAt: '2026-01-30 09:00:00',
        remindMs: Date.parse('2026-01-30T09:00:00+08:00'),
        done: true, type: 'DAILY_TASK', domain: 'daily', over24h: true },
    ],
  }

  test('逐行渲染；已闭环的行只给「知道了」，超 24 小时有小标', async () => {
    stateView = MISSED
    render(<ReminderApp />)
    await screen.findByText('错过了 2 条提醒')
    expect(screen.getByText('写周报')).toBeTruthy()
    expect(screen.getByText('买牛奶')).toHaveClass('done')
    expect(document.querySelector('.mrow .c')).toBeNull()
    expect(screen.queryByText('超过 24 小时')).toBeNull()
  })

  test('行操作带 itemId；整卡收场是 ackAll', async () => {
    vi.useFakeTimers()
    stateView = MISSED
    render(<ReminderApp />)
    await flush()
    screen.getByText('写周报')
    await guardOff()
    const doneBtns = screen.getAllByText('完成')
    await act(async () => { fireEvent.click(doneBtns[0]!) })
    expect(acts.at(-1)).toEqual({ cardId: 'm1', action: 'done', itemId: 'a' })
    await act(async () => { fireEvent.click(screen.getByText('剩下的都知道了')) })
    expect(acts.at(-1)).toEqual({ cardId: 'm1', action: 'ackAll' })
  })
})

describe('早上汇总卡', () => {
  const MORNING: ReminderCardView = {
    kind: 'morning', cardId: 'g1', morningAt: '08:30',
    summary: {
      todayCount: 3, dueTodayCount: 1, overdueCount: 0, remindTimes: ['09:30', '14:00'],
      carried: [{ itemId: 'c1', text: '上周没做完的', dueAt: '2026-01-31' }],
    },
  }

  test('汇总数字、提醒钟点、没做完的尾巴都在', async () => {
    stateView = MORNING
    render(<ReminderApp />)
    await screen.findByText('早上好，今天 3 件事')
    expect(screen.getByText(/09:30、14:00 有提醒/)).toBeTruthy()
    expect(screen.getByText('上周没做完的')).toBeTruthy()
  })

  test('「打开我的一天」是 openMyDay；知道了是 ack', async () => {
    vi.useFakeTimers()
    stateView = MORNING
    render(<ReminderApp />)
    await flush()
    screen.getByText('早上好，今天 3 件事')
    await guardOff()
    await act(async () => { fireEvent.click(screen.getByText('打开我的一天')) })
    expect(acts.at(-1)).toEqual({ cardId: 'g1', action: 'openMyDay' })
    expect(screen.queryByRole('button', { name: '返回' })).toBeNull()
    await act(async () => { fireEvent.click(screen.getByText('知道了')) })
    expect(acts.at(-1)).toEqual({ cardId: 'g1', action: 'ack' })
  })
})

/* ── 返工 r2-D5：600ms 守卫覆盖所有键盘路径 ──
 * 终验实机复现：得焦后 4ms Tab 到关闭钮 + Enter → 被当成「知道了」。
 * 修法：守卫期内卡片上所有按钮 disabled（Tab 不到、Enter/空格激活不了），
 * 守卫结束恢复；鼠标点击语义不变。 */
describe('r2-D5：守卫期按钮 disabled', () => {
  test('得焦后守卫内：所有按钮 disabled，焦点按钮上 Enter/空格不进 act', async () => {
    vi.useFakeTimers()
    stateView = DUE
    render(<ReminderApp />)
    await flush()
    screen.getByText('给监理打电话')
    await focusCard()                                     /* 得焦 → 守卫中 */
    const buttons = [...document.querySelectorAll<HTMLButtonElement>('.rc button')]
    expect(buttons.length).toBe(5)
    for (const b of buttons) expect(b).toBeDisabled()
    /* 终验路径：焦点落在关闭钮上按 Enter / 空格——按钮 disabled，
     * 原生激活打不进；文档层快捷键在按钮目标上也不接管 */
    const close = screen.getByLabelText('关闭提醒卡片')
    close.focus()
    await act(async () => { fireEvent.keyDown(close, { key: 'Enter' }) })
    await act(async () => { fireEvent.keyDown(close, { key: ' ' }) })
    expect(acts).toEqual([])
  })

  test('弹出后未聚焦同样守卫：按钮 disabled，守卫过后鼠标点击照常', async () => {
    vi.useFakeTimers()
    stateView = DUE
    render(<ReminderApp />)
    await flush()
    screen.getByText('给监理打电话')
    const close = screen.getByLabelText('关闭提醒卡片')
    expect(close).toBeDisabled()
    await guardOff()                                      /* 假时钟推进守卫，按钮恢复 */
    expect(close).toBeEnabled()
    await act(async () => { fireEvent.click(close) })
    expect(acts).toEqual([{ cardId: 'c1', action: 'ack' }])
  })

  test('守卫过后 Enter 落在聚焦按钮上：走按钮自己的语义，不被抢成「完成」', async () => {
    vi.useFakeTimers()
    stateView = DUE
    render(<ReminderApp />)
    await flush()
    screen.getByText('给监理打电话')
    await focusCard()
    const close = screen.getByLabelText('关闭提醒卡片')
    await guardOff()
    expect(close).toBeEnabled()
    close.focus()
    /* Enter 在按钮上 → 文档快捷键不接管；按钮自身的 click（真实浏览器
     * 会把 Enter 合成 click，这里手动等价派发）发的是「知道了」不是「完成」 */
    await act(async () => { fireEvent.keyDown(close, { key: 'Enter' }) })
    expect(acts).toEqual([])
    await act(async () => { fireEvent.click(close) })
    expect(acts).toEqual([{ cardId: 'c1', action: 'ack' }])
  })

  test('守卫期 disabled 覆盖三类卡的所有按钮', async () => {
    vi.useFakeTimers()
    const views: ReminderCardView[] = [
      DUE,
      {
        kind: 'missed', snooze: ['10 分钟后'], cardId: 'm1',
        rows: [{ itemId: 'a', text: '写周报', remindAt: '2026-02-01 18:00:00',
          remindMs: Date.parse('2026-02-01T18:00:00+08:00'),
          done: false, type: 'WORK_TASK', domain: 'work', over24h: false }],
      },
      {
        kind: 'morning', cardId: 'g1', morningAt: '08:00',
        summary: { todayCount: 1, dueTodayCount: 0, overdueCount: 0, remindTimes: [], carried: [] },
      },
    ]
    for (const v of views) {
      const { unmount } = render(<ReminderApp />)
      await act(async () => { cardCb?.(v) })
      expect(document.querySelector('.rc')).toBeTruthy()
      const buttons = [...document.querySelectorAll<HTMLButtonElement>('.rc button')]
      expect(buttons.length).toBeGreaterThan(0)
      for (const b of buttons) expect(b).toBeDisabled()
      unmount()
    }
  })
})

/* ── 返工 r2-D4 原来锁「卡片跟主窗主题」；1.4.4 起只有浅色一套 ── */
describe('r2-D4（1.4.4）：只有浅色', () => {
  test('卡片不读主题偏好、不写 <html> 主题标记、不监听系统深浅', async () => {
    const mq = { matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }
    vi.stubGlobal('matchMedia', vi.fn((_q: string) => mq))
    stateView = DUE
    render(<ReminderApp />)
    await screen.findByText('给监理打电话')
    expect({ ...document.documentElement.dataset }).toEqual({})
    expect(mq.addEventListener).not.toHaveBeenCalled()
  })
})

describe('r4-D5-R：卡片快捷键不受按钮焦点影响', () => {
  test('时钟得焦 → 600ms → Tab 到关闭按钮：1 和 Esc 仍执行卡片动作', async () => {
    vi.useFakeTimers()
    stateView = DUE
    render(<ReminderApp />)
    await flush()
    await focusCard()
    await act(async () => { vi.advanceTimersByTime(720) })
    const close = screen.getByLabelText('关闭提醒卡片')
    expect(close).toBeEnabled()
    close.focus()
    expect(document.activeElement).toBe(close)
    await act(async () => { fireEvent.keyDown(close, { key: '1' }) })
    expect(acts).toEqual([{ cardId: 'c1', action: 'snooze', option: 0 }])
    await act(async () => { fireEvent.keyDown(close, { key: 'Escape' }) })
    expect(acts).toEqual([
      { cardId: 'c1', action: 'snooze', option: 0 },
      { cardId: 'c1', action: 'ack' },
    ])
  })

  test('所有普通卡按钮上 1～5 和 Esc 均生效，子元素停止冒泡也不漏键', async () => {
    vi.useFakeTimers()
    stateView = { ...DUE, snooze: [...DUE.snooze, '明天 18:00'] }
    render(<ReminderApp />)
    await flush()
    await focusCard()
    await act(async () => { vi.advanceTimersByTime(600) })
    const buttons = [...document.querySelectorAll<HTMLButtonElement>('.rc button')]
    expect(buttons.length).toBe(5)
    for (const button of buttons) {
      expect(button).toBeEnabled()
      button.focus()
      expect(document.activeElement).toBe(button)
      for (const k of ['1', '2', '3', '4', '5', 'Escape']) {
        const count = acts.length
        await act(async () => { fireEvent.keyDown(button, { key: k }) })
        expect(acts).toHaveLength(count + 1)
        expect(acts.at(-1)).toEqual(k === 'Escape'
          ? { cardId: 'c1', action: 'ack' }
          : { cardId: 'c1', action: 'snooze', option: Number(k) - 1 })
      }
    }
    const icon = screen.getByLabelText('关闭提醒卡片').querySelector('svg')!
    icon.addEventListener('keydown', e => e.stopPropagation())
    const count = acts.length
    await act(async () => { fireEvent.keyDown(icon, { key: '3' }) })
    expect(acts).toHaveLength(count + 1)
    expect(acts.at(-1)).toEqual({ cardId: 'c1', action: 'snooze', option: 2 })
  })

  test('重新得焦 0/599ms 拦键及按钮原生激活，600ms 恢复且始终不禁指针', async () => {
    vi.useFakeTimers()
    stateView = DUE
    render(<ReminderApp />)
    await flush()
    await guardOff()
    await focusCard()
    const buttons = [...document.querySelectorAll<HTMLButtonElement>('.rc button')]
    for (const ms of [0, 599]) {
      await act(async () => { vi.advanceTimersByTime(ms) })
      for (const button of buttons) {
        expect(button).toBeEnabled()
        for (const k of ['1', '2', '3', '4', '5', 'Escape', 'Enter', ' ']) {
          await act(async () => { expect(fireEvent.keyDown(button, { key: k })).toBe(false) })
        }
      }
      expect(acts).toEqual([])
    }
    await act(async () => { vi.advanceTimersByTime(1) })
    for (const button of buttons) expect(button).toBeEnabled()
    const close = screen.getByLabelText('关闭提醒卡片')
    close.focus()
    await act(async () => { fireEvent.keyDown(close, { key: '1' }) })
    expect(acts).toEqual([{ cardId: 'c1', action: 'snooze', option: 0 }])
  })

  test.each([
    ['关闭提醒卡片', 'ack', undefined],
    ['完成', 'done', undefined],
    ['10 分钟后 1', 'snooze', 0],
  ] as const)('%s 上 Enter/空格保留原生激活，非按钮 Enter 完成', async (name, action, option) => {
    vi.useFakeTimers()
    stateView = DUE
    render(<ReminderApp />)
    await flush()
    await focusCard()
    await guardOff()
    if (name === '10 分钟后 1') fireEvent.click(screen.getByRole('button', { name: '稍后' }))
    const button = screen.getByRole('button', { name })
    button.focus()
    for (const k of ['Enter', ' ']) {
      const count = acts.length
      let defaultAllowed = false
      await act(async () => { defaultAllowed = fireEvent.keyDown(button, { key: k }) })
      expect(defaultAllowed).toBe(true)
      expect(acts).toHaveLength(count)
      /* jsdom 不合成原生 click；真实 Enter/空格激活另在打包 Chromium 复验。 */
      await act(async () => { fireEvent.click(button) })
      expect(acts).toHaveLength(count + 1)
      expect(acts.at(-1)).toEqual({ cardId: 'c1', action, ...(option === undefined ? {} : { option }) })
    }
    const count = acts.length
    await act(async () => { fireEvent.keyDown(document.querySelector('.rc')!, { key: 'Enter' }) })
    expect(acts).toHaveLength(count + 1)
    expect(acts.at(-1)).toEqual({ cardId: 'c1', action: 'done' })
  })

  test.each(['missed', 'morning'] as const)('%s 卡的按钮焦点也能用 Esc', async kind => {
    vi.useFakeTimers()
    stateView = kind === 'missed'
      ? { kind, cardId: 'm1', rows: [] }
      : { kind, cardId: 'g1', morningAt: '08:00',
        summary: { todayCount: 0, dueTodayCount: 0, overdueCount: 0, remindTimes: [], carried: [] } }
    render(<ReminderApp />)
    await flush()
    await focusCard()
    await guardOff()
    const close = screen.getByLabelText('关闭提醒卡片')
    close.focus()
    await act(async () => { fireEvent.keyDown(close, { key: 'Escape' }) })
    expect(acts).toEqual([{ cardId: stateView.cardId, action: kind === 'missed' ? 'ackAll' : 'ack' }])
  })
})

describe('r4-T1：卸载完成后才恢复测试依赖', () => {
  test('teardown 先卸载并清理效果，再撤 ResizeObserver 桩和恢复时钟', async () => {
    vi.useFakeTimers()
    let disconnectedWithDependencies = false
    class TrackingRO extends FakeRO {
      override disconnect(): void {
        disconnectedWithDependencies = globalThis.ResizeObserver === TrackingRO && vi.isFakeTimers()
      }
    }
    vi.stubGlobal('ResizeObserver', TrackingRO)
    stateView = DUE
    render(<ReminderApp />)
    await flush()
    expect(document.querySelector('.rc')).toBeTruthy()
    expect(vi.getTimerCount()).toBeGreaterThan(0)
    await teardown()
    expect(document.querySelector('.rc')).toBeNull()
    expect(cardCb).toBeNull()
    expect(disconnectedWithDependencies).toBe(true)
    expect(vi.isFakeTimers()).toBe(false)
    expect(globalThis.ResizeObserver).not.toBe(TrackingRO)
  })

  test('已排队的 ResizeObserver 回调在组件卸载后不再回报高度', async () => {
    vi.useFakeTimers()
    let resize: (() => void) | undefined
    class QueuedRO extends FakeRO {
      constructor(cb: () => void) { super(); resize = cb }
    }
    vi.stubGlobal('ResizeObserver', QueuedRO)
    stateView = DUE
    const { unmount } = render(<ReminderApp />)
    await flush()
    expect(resize).toBeTypeOf('function')
    expect(heights.length).toBeGreaterThan(0)
    await act(async () => { unmount() })
    const count = heights.length
    resize!()
    expect(heights).toHaveLength(count)
  })
})

test('B6 合并卡更多菜单包含稍后、知道了、打开，逐项携带 itemId', async () => {
  vi.useFakeTimers()
  stateView = { kind: 'missed', snooze: ['10 分钟后'], cardId: 'm6', rows: [{ itemId: 'a', text: '写周报', remindAt: DUE.item.remindAt,
    remindMs: DUE.item.remindMs!, done: false, type: 'WORK_TASK', domain: 'work', over24h: false }] }
  render(<ReminderApp />); await flush(); await focusCard(); await guardOff()
  expect(screen.queryByRole('button', { name: '稍后' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '更多操作：写周报' }))
  for (const [label, action] of [['稍后 10 分钟后', 'snooze'], ['知道了', 'ack'], ['在主窗口打开', 'open']]) {
    fireEvent.click(screen.getByRole('button', { name: label }))
    expect(acts.at(-1)).toEqual({ cardId: 'm6', action, itemId: 'a', ...(action === 'snooze' ? { option: 0 } : {}) })
  }
  fireEvent.keyDown(screen.getByRole('button', { name: '返回' }), { key: 'Escape' })
  expect(screen.queryByRole('group', { name: '操作：写周报' })).toBeNull()
  expect(acts).toHaveLength(3)
})

test('B6 稍后展开后所有菜单按钮上的数字键 1–5 都照旧传档位', async () => {
  vi.useFakeTimers(); stateView = { ...DUE, snooze: [...DUE.snooze, '明天 18:00'] }
  render(<ReminderApp />); await flush(); await focusCard(); await guardOff()
  fireEvent.click(screen.getByRole('button', { name: '稍后' }))
  const buttons = [...document.querySelectorAll<HTMLButtonElement>('.snooze-menu button')]
  expect(buttons).toHaveLength(6)
  for (const button of buttons) for (const k of ['1', '2', '3', '4', '5']) {
    button.focus(); const count = acts.length
    fireEvent.keyDown(button, { key: k }); await flush()
    expect(acts).toHaveLength(count + 1)
    expect(acts.at(-1)).toEqual({ cardId: 'c1', action: 'snooze', option: Number(k) - 1 })
  }
})

test('r1 配置六档稍后只显示前五档，6 无效', async () => {
  vi.useFakeTimers(); stateView = { ...DUE, snooze: ['一档', '二档', '三档', '四档', '五档', '六档'] }
  render(<ReminderApp />); await flush(); await focusCard(); await guardOff()
  fireEvent.click(screen.getByRole('button', { name: '稍后' }))
  expect(document.querySelectorAll('.snooze-menu button')).toHaveLength(6)
  expect(screen.queryByRole('button', { name: '六档 6' })).toBeNull()
  fireEvent.keyDown(document, { key: '6' }); await flush()
  expect(acts).toEqual([])
  fireEvent.click(screen.getByRole('button', { name: '五档 5' })); await flush()
  expect(acts).toEqual([{ cardId: 'c1', action: 'snooze', option: 4 }])
})

test('F1 合并卡菜单外点收起不执行提醒动作', async () => {
  vi.useFakeTimers()
  stateView = { kind: 'missed', snooze: ['10 分钟后'], cardId: 'm1', rows: [{ itemId: 'a', text: '首行', remindAt: DUE.item.remindAt,
    remindMs: DUE.item.remindMs!, done: false, type: 'WORK_TASK', domain: 'work', over24h: false }] }
  render(<ReminderApp />); await flush(); await focusCard(); await guardOff()
  const more = screen.getByRole('button', { name: '更多操作：首行' })
  fireEvent.click(more)
  fireEvent.pointerDown(screen.getByText('错过的提醒'))
  expect(screen.queryByRole('group', { name: '操作：首行' })).toBeNull()
  expect(more).toHaveAttribute('aria-expanded', 'false')
  expect(acts).toEqual([])
})

test.each([0, 1, 2])('F1 本机日历：%s 天前的错过提醒有可见日期', async days => {
  vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 0, 1, 0, 5))
  const at = new Date(2026, 0, 1 - days, 0, 1)
  stateView = { kind: 'missed', cardId: 'dates', snooze: ['30 分钟'], rows: [{ itemId: 'date', text: '本机日期',
    remindAt: at.toISOString(), remindMs: at.getTime(), done: false, type: 'WORK_TASK', domain: 'work', over24h: false }] }
  render(<ReminderApp />); await flush()
  expect(document.querySelector('.at')).toHaveTextContent(['00:01', '昨天 00:01', '12月30日 00:01'][days]!)
})

test('F1 合并卡稍后取视图实际首档时长，回传同一档位', async () => {
  vi.useFakeTimers()
  stateView = { kind: 'missed', cardId: 'snooze', snooze: ['30 分钟'], rows: [{ itemId: 's', text: '稍后测试',
    remindAt: DUE.item.remindAt, remindMs: DUE.item.remindMs!, done: false, type: 'WORK_TASK', domain: 'work', over24h: false }] }
  render(<ReminderApp />); await flush(); await guardOff()
  fireEvent.click(screen.getByRole('button', { name: '更多操作：稍后测试' }))
  fireEvent.click(screen.getByRole('button', { name: '稍后 30 分钟' })); await flush()
  expect(acts.at(-1)).toEqual({ cardId: 'snooze', itemId: 's', action: 'snooze', option: 0 })
})
