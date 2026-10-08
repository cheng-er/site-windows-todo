/* 桌面组件「隐藏时暂停刷新」（1.4.3 D 批-2，性能复核 I4）——jsdom 整页 + 假桥，
 * 打法同 widget.test.tsx：断言落在「bridge 实际收到了什么」上。
 *
 * 守的是任务单 §1：
 *   · 组件不可见（document.visibilityState = 'hidden'：窗口 hide、最小化、
 *     ✕/Alt+F4 关而不毁都算）时收到 app:changed 只记「有变化」，不调 items.list；
 *   · 重新可见时攒过变化就补拉一次——拿到的是最新数据；没攒过就不拉；
 *   · 可见状态下每次变化照旧即时刷新，行为不变。
 */
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import WidgetApp from '../src/widget/WidgetApp'
import { installFakeBridge, type WidgetBridge, type Envelope } from '../src/widget/bridge'
import { businessToday } from '../src/widget/logic'
import type { Item } from '../src/types'
import type { WidgetSettingsView } from '@core/types.ts'

const T = businessToday()

let seq = 0
function item(p: Partial<Item> & { text: string }): Item {
  return {
    id: p.id ?? `it-${++seq}`,
    type: 'WORK_TASK',
    status: 'OPEN',
    businessDate: T,
    createdBy: 'pc',
    createdAtMs: Date.now() + seq,
    updatedAtMs: Date.now(),
    statusUpdatedAtMs: Date.now(),
    photos: [],
    tags: [],
    domain: 'work',
    timeline: [],
    ...p,
  }
}

function makePrefs(patch: Partial<WidgetSettingsView> = {}): WidgetSettingsView {
  return {
    accelerator: 'Ctrl+Alt+D', status: 'ok',
    view: 'quad', domain: 'work', pinned: false, open: true, theme: 'light',
    ...patch,
  }
}

interface Rig {
  calls: { method: string; params?: unknown }[]
  items: Item[]
  change(): void
}

function mount(items: Item[] = [item({ text: '原有的事' })], prefs = makePrefs()): Rig {
  let changeCb: ((n: number) => void) | null = null
  const rig: Rig = {
    calls: [],
    items,
    change: () => { act(() => changeCb?.(1)) },
  }
  const bridge: WidgetBridge = {
    call: async (method, params): Promise<Envelope> => {
      rig.calls.push({ method, params })
      switch (method) {
        case 'widget.settings': return { ok: true, value: prefs }
        case 'items.list': return { ok: true, value: rig.items }
        case 'widget.configure': return { ok: true, value: prefs }
        default: return { ok: false, code: 'FORBIDDEN', message: '不在白名单' }
      }
    },
    openItem: () => {},
    openMain: () => {},
    onChanged: cb => { changeCb = cb; return () => { changeCb = null } },
    onTheme: () => () => {},
  }
  installFakeBridge(bridge)
  render(<WidgetApp />)
  return rig
}

const listCalls = (rig: Rig): number => rig.calls.filter(c => c.method === 'items.list').length
const flush = async (): Promise<void> => { await act(async () => { await Promise.resolve() }) }

/* jsdom 的 document.visibilityState 恒 'visible'——改成自有属性模拟，
 * 同时派一个 visibilitychange（组件靠它补拉）。 */
function setVis(state: 'visible' | 'hidden'): void {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
  act(() => { document.dispatchEvent(new Event('visibilitychange')) })
}

beforeEach(() => {
  /* 每个用例都从「可见」起步——上一个用例留下的 hidden 不能带过来 */
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
})
afterEach(() => {
  cleanup()
  delete window.widget
  /* 删掉自有属性，回落到 jsdom 原型上的 'visible' */
  delete (document as { visibilityState?: string }).visibilityState
})

describe('隐藏时暂停刷新（I4）', () => {
  test('隐藏中连变 5 次：一次库都不查；重新可见补拉一次并显示最新数据', async () => {
    const rig = mount()
    await waitFor(() => expect(document.querySelector('.qg')).not.toBeNull())
    const baseList = listCalls(rig)
    const baseAll = rig.calls.length

    setVis('hidden')
    for (let i = 0; i < 5; i++) {
      rig.items = [...rig.items, item({ text: `藏时新增 ${i}` })]
      rig.change()
    }
    await flush()
    /* 5 次广播：items.list 一个没多打——整个桥面都不该有新调用 */
    expect(listCalls(rig)).toBe(baseList)
    expect(rig.calls.length).toBe(baseAll)
    expect(screen.queryByText('藏时新增 4')).toBeNull()

    setVis('visible')
    /* 补拉拿到的是变化攒完后的最新列表，不是快照 */
    await waitFor(() => expect(screen.queryByText('藏时新增 4')).not.toBeNull())
    await flush()
    expect(listCalls(rig)).toBe(baseList + 1)
  })

  test('隐藏期间没有变化：重新可见不查库', async () => {
    const rig = mount()
    await waitFor(() => expect(document.querySelector('.qg')).not.toBeNull())
    const baseList = listCalls(rig)
    const baseAll = rig.calls.length

    setVis('hidden')
    await flush()
    setVis('visible')
    await flush()
    await flush()
    expect(listCalls(rig)).toBe(baseList)
    expect(rig.calls.length).toBe(baseAll)
  })

  test('可见状态下每次变化照旧即时刷新（行为不变）', async () => {
    const rig = mount()
    await waitFor(() => expect(document.querySelector('.qg')).not.toBeNull())
    const base = listCalls(rig)

    rig.items = [...rig.items, item({ text: '新来的甲' })]
    rig.change()
    await waitFor(() => expect(screen.queryByText('新来的甲')).not.toBeNull())
    rig.items = [...rig.items, item({ text: '新来的乙' })]
    rig.change()
    await waitFor(() => expect(screen.queryByText('新来的乙')).not.toBeNull())
    await flush()
    expect(listCalls(rig)).toBe(base + 2)
  })

  test('补拉后再藏再放：没有新变化不重复拉', async () => {
    const rig = mount()
    await waitFor(() => expect(document.querySelector('.qg')).not.toBeNull())
    const base = listCalls(rig)

    setVis('hidden')
    rig.items = [...rig.items, item({ text: '攒了一条' })]
    rig.change()
    rig.change()
    await flush()
    setVis('visible')
    await waitFor(() => expect(screen.queryByText('攒了一条')).not.toBeNull())
    const afterCatchUp = listCalls(rig)
    expect(afterCatchUp).toBe(base + 1)

    setVis('hidden')
    await flush()
    setVis('visible')
    await flush()
    expect(listCalls(rig)).toBe(afterCatchUp)
  })
})
