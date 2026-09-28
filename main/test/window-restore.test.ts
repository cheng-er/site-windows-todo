// @vitest-environment node
/* 窗口首次显示的恢复顺序 —— R9
 *
 * 盯住的是**调用顺序**，不是状态：
 *   · 正常启动 + maximized → ready-to-show 里先 maximize 再 show
 *   · 隐藏启动（--hidden）→ ready-to-show 什么都不做，
 *     但首次 'show' 必须把欠下的最大化补上
 *   · 不欠最大化的窗口，show 之后不许再多一次 maximize
 */
import { describe, expect, test } from 'vitest'
import { installWindowReveal, type RevealWin } from '../src/window-restore.ts'

/** 桩窗口：记录回调，按事件名手动派发；maximize/show 进调用日志。 */
function stubWin() {
  const calls: string[] = []
  const handlers = new Map<string, (() => void)[]>()
  const win: RevealWin = {
    once: (ev, cb) => { handlers.set(ev, [...(handlers.get(ev) ?? []), cb]) },
    on: (ev, cb) => { handlers.set(ev, [...(handlers.get(ev) ?? []), cb]) },
    maximize: () => { calls.push('maximize') },
    show: () => { calls.push('show'); for (const cb of handlers.get('show') ?? []) cb() },
  }
  return {
    win, calls,
    ready: () => { for (const cb of handlers.get('ready-to-show') ?? []) cb() },
  }
}

describe('installWindowReveal', () => {
  test('正常启动 + maximized：先 maximize 再 show，一帧普通窗都不出', () => {
    const { win, calls, ready } = stubWin()
    installWindowReveal(win, { maximized: true, startedHidden: () => false })
    ready()
    expect(calls).toEqual(['maximize', 'show'])
  })

  test('正常启动 + 非最大化：直接 show', () => {
    const { win, calls, ready } = stubWin()
    installWindowReveal(win, { maximized: false, startedHidden: () => false })
    ready()
    expect(calls).toEqual(['show'])
  })

  test('隐藏启动：ready-to-show 静默，首次 show 时先补最大化（R9 核心）', () => {
    const { win, calls, ready } = stubWin()
    installWindowReveal(win, { maximized: true, startedHidden: () => true })
    ready()
    /* 隐藏启动不该有任何可见动作——旧实现在这里就把 maximized 丢了 */
    expect(calls).toEqual([])
    /* 托盘/通知把窗口叫出来：'show' 派发时补最大化，发生在绘制前 */
    win.show()
    expect(calls).toEqual(['show', 'maximize'])
  })

  test('隐藏启动 + 非最大化：首次 show 也不补多余的 maximize', () => {
    const { win, calls, ready } = stubWin()
    installWindowReveal(win, { maximized: false, startedHidden: () => true })
    ready()
    win.show()
    expect(calls).toEqual(['show'])
  })

  test('最大化只补一次：后续 show 不重复最大化', () => {
    const { win, calls, ready } = stubWin()
    installWindowReveal(win, { maximized: true, startedHidden: () => true })
    ready()
    win.show()
    win.show()
    expect(calls).toEqual(['show', 'maximize', 'show'])
  })
})
