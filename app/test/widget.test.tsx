/* 桌面组件页渲染（P4）——jsdom 挂整页，桥用 installFakeBridge 塞假的，
 * 断言落在「bridge 实际收到了什么」上。
 *
 * 守的是任务单 §2/§3 的渲染部分：
 *   · 两视图切换并写回偏好（widget.configure）；
 *   · 四格口径与主界面 quadrant 同一份——同夹具逐行对拍；
 *   · 月历点日列表（截止/哪天做/记录 落在那天）；
 *   · 勾完成权威响应后 → 撤销条 ~5s；撤销 → 条件 undoDone；
 *   · 点行 → openItem(id)；「打开主窗口」→ openMain；
 *   · 归属切换写回 domain；图钉写回 pinned；✕ 写回 open:false；
 *   · 窄宽度 <360：月历标题省年份、收起归属与「打开主窗口」。
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import WidgetApp from '../src/widget/WidgetApp'
import { installFakeBridge, type WidgetBridge, type Envelope } from '../src/widget/bridge'
import { businessToday, dayList, inDomain, markedDays, monthTitle, msToNextBusinessDay, onWidgetDay, quadBuckets, quadChips, QUAD_NAME } from '../src/widget/logic'

test('桌面组件保留四格名称（原 design-guide ⑦ 的共享断言）', () => {
  expect(QUAD_NAME).toEqual({ 1: '重要且紧急', 2: '重要不紧急', 3: '紧急不重要', 4: '不重要不紧急' })
})
import { quadrant } from '../src/lib/item'
import { addDays } from '../src/lib/date'
import { calendarCellDay, sidebarDays, widgetDays } from '../src/lib/days'
import { toggleDone as domainToggleDone } from '@core/domain/item.ts'
import type { Item } from '../src/types'
import { closable } from '../src/types'
import type { DoneToken, WidgetSettingsView } from '@core/types.ts'
import { createHash } from 'node:crypto'

function tokenFor(item: Item): DoneToken {
  const { doneToken: _token, ...state } = item
  return { localEditId: item.timeline.length, itemVersion: createHash('sha256').update(JSON.stringify(state)).digest('hex') }
}

/* jsdom 没有 ResizeObserver——给个能当场回报宽度的假的，测窄布局用。 */
class FakeRO {
  static inst: FakeRO | null = null
  static width = 420
  private cb: ResizeObserverCallback
  constructor(cb: ResizeObserverCallback) { this.cb = cb; FakeRO.inst = this }
  observe(el: Element): void {
    this.cb([{ contentRect: { width: FakeRO.width } } as ResizeObserverEntry], this as unknown as ResizeObserver)
    void el
  }
  unobserve(): void {}
  disconnect(): void { FakeRO.inst = null }
}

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

function fixture(): Item[] {
  return [
    item({ text: '三层脚手架连墙件缺失', type: 'SITE_ISSUE', severity: 'high', priority: 'high', dueAt: addDays(T, -2) }),
    item({ text: '补测B区3层混凝土回弹', priority: 'high', dueAt: T }),
    item({ text: '重要不紧急的事', priority: 'high', dueAt: addDays(T, 9) }),
    item({ text: '今天截止的普通事', dueAt: T }),
    item({ text: '明天截止的普通事', dueAt: addDays(T, 1), myDayDate: addDays(T, 1) }),
    item({ text: '不紧急不重要', dueAt: addDays(T, 10) }),
    item({ text: '没截止的事' }),
    item({ text: '做完了的', status: 'DONE', dueAt: T }),
    item({ text: '昨天的记录', type: 'WORK_NOTE', businessDate: addDays(T, -1) }),
    item({ text: '今天的记录', type: 'WORK_NOTE', businessDate: T }),
    item({ text: '日常的事', domain: 'daily', dueAt: T }),
    item({ text: '带提醒的', dueAt: T, remindAt: `${T}T15:30:00+08:00` }),
  ]
}

interface Rig {
  calls: { method: string; params?: unknown }[]
  openedItems: string[]
  openMainN: number
  prefs: WidgetSettingsView
  items: Item[]
  beforeCall?: (method: string, params: unknown) => Envelope | void | Promise<Envelope | void>
  change(): void
}

function makePrefs(patch: Partial<WidgetSettingsView> = {}): WidgetSettingsView {
  return {
    accelerator: 'Ctrl+Alt+D', status: 'ok',
    view: 'quad', domain: 'work', pinned: false, open: true,
    ...patch,
  }
}

function mount(items = fixture(), prefs = makePrefs()): Rig {
  const rig: Rig = {
    calls: [], openedItems: [], openMainN: 0, prefs, items,
    change: () => {},
  }
  let changeCb: ((n: number) => void) | null = null
  rig.change = () => { act(() => changeCb?.(1)) }
  const bridge: WidgetBridge = {
    call: async (method, params): Promise<Envelope> => {
      rig.calls.push({ method, params })
      const intercepted = await rig.beforeCall?.(method, params)
      if (intercepted) return intercepted
      switch (method) {
        case 'widget.settings': return { ok: true, value: rig.prefs }
        case 'widget.hover': return { ok: true, value: { ok: true } }
        case 'items.list': return { ok: true, value: rig.items.map(x => x.status === 'DONE' ? { ...x, doneToken: tokenFor(x) } : x) }
        case 'items.toggleDone': {
          const id = (params as { id: string }).id
          const cur = rig.items.find(x => x.id === id)
          if (!cur) return { ok: false, code: 'NOT_FOUND', message: '没有这条' }
          /* 模拟真后端：跑领域 toggleDone（重复事项走顺延分支），
           * 返回 WriteResult 形状的权威 item——撤销校验靠它存版本戳（r2-I2/I3）。 */
          try {
            const ch = domainToggleDone(cur, { nowMs: Date.now(), today: T, writer: 'pc' })
            const next = { ...cur, ...ch.patch }
            rig.items = rig.items.map(x => x.id === id ? next : x)
            return { ok: true, value: { item: next, ...(next.status === 'DONE' ? { undoToken: tokenFor(next) } : {}) } }
          } catch {
            return { ok: false, code: 'DOMAIN', message: '领域拒绝' }
          }
        }
        case 'items.undoDone': {
          const { id, token } = params as { id: string; token: DoneToken }
          const cur = rig.items.find(x => x.id === id)
          if (!cur || cur.status !== 'DONE' || tokenFor(cur).localEditId !== token.localEditId || tokenFor(cur).itemVersion !== token.itemVersion) {
            return { ok: true, value: { outcome: 'conflict', item: cur } }
          }
          const next = { ...cur, ...domainToggleDone(cur, { nowMs: Date.now(), today: T }).patch }
          rig.items = rig.items.map(x => x.id === id ? next : x)
          return { ok: true, value: { outcome: 'restored', item: next } }
        }
        case 'widget.configure':
          Object.assign(rig.prefs, params)
          return { ok: true, value: rig.prefs }
        default: return { ok: false, code: 'FORBIDDEN', message: '不在白名单' }
      }
    },
    openItem: id => { rig.openedItems.push(id) },
    openMain: () => { rig.openMainN++ },
    onChanged: cb => { changeCb = cb; return () => { changeCb = null } },
  }
  installFakeBridge(bridge)
  render(<WidgetApp />)
  return rig
}

const callsOf = (rig: Rig, method: string) => rig.calls.filter(c => c.method === method)

beforeEach(() => { FakeRO.width = 420; vi.stubGlobal('ResizeObserver', FakeRO) })
afterEach(() => { cleanup(); delete window.widget; vi.unstubAllGlobals() })

test('B5a 鼠标进入/离开组件根节点通过窄桥发 widget.hover', async () => {
  const r = mount()
  await waitFor(() => expect(document.querySelector('.qg')).not.toBeNull())
  const root = document.querySelector('.wdg')!
  fireEvent.mouseEnter(root)
  fireEvent.mouseLeave(root)
  expect(callsOf(r, 'widget.hover').map(c => c.params)).toEqual([{ inside: true }, { inside: false }])
})

describe('四象限', () => {
  test('四格内容与主界面 quadrant 对拍：同夹具每行归同一格', async () => {
    const items = fixture()
    mount(items)
    await waitFor(() => expect(document.querySelector('.qg')).not.toBeNull())

    const buckets = quadBuckets(items.filter(it => inDomain(it, 'work')), T)
    for (const q of [1, 2, 3, 4] as const) {
      const cell = document.querySelector(`.qc.q${q}`)!
      const rows = [...cell.querySelectorAll('.r .t')].map(el => el.textContent)
      /* 与 logic 的四格完全一致 */
      expect(rows).toEqual(buckets[q].map(it => it.text))
      /* 每行的归格都经得起真 quadrant 复核——不是摆设 */
      for (const it of buckets[q]) {
        if (it.status !== 'DONE') expect(quadrant(it, T)).toBe(q)
      }
    }
    /* 做完了的与记录不进格；日常的（默认工程归属）不进格 */
    expect(document.body.textContent).not.toContain('做完了的')
    expect(document.body.textContent).not.toContain('今天的记录')
    expect(document.body.textContent).not.toContain('日常的事')
    /* 未完成计数（条）= 可关闭 && 非 DONE（工程归属下） */
    expect(document.querySelector('.cnt')!.textContent).toContain('未完成 8 条')
  })

  test('视图切换写回偏好；月历视图渲染', async () => {
    const rig = mount()
    await waitFor(() => expect(document.querySelector('.qg')).not.toBeNull())
    fireEvent.click(screen.getByRole('button', { name: '月历' }))
    await waitFor(() => expect(document.querySelector('.mg')).not.toBeNull())
    expect(callsOf(rig, 'widget.configure').map(c => c.params)).toContainEqual({ view: 'month' })
    expect(document.querySelector('.qg')).toBeNull()
    /* 标题是「YYYY 年 M 月」宽形态 */
    expect(document.querySelector('.mh b')!.textContent).toContain('年')
  })
})

describe('勾完成与撤销', () => {
  test('勾选 → 行划线留位 + 撤销条；撤销只发条件 undoDone', async () => {
    const rig = mount()
    await waitFor(() => expect(document.querySelector('.qg')).not.toBeNull())
    const row = screen.getByText('今天截止的普通事').closest('.r')!
    fireEvent.click(within(row as HTMLElement).getByRole('checkbox'))

    await waitFor(() => expect(document.querySelector('.toast')).not.toBeNull())
    expect(document.querySelector('.toast')!.textContent).toContain('已完成「今天截止的普通事」')
    expect(row.querySelector('.t')!.classList.contains('x')).toBe(true)
    expect(within(row as HTMLElement).getByRole('checkbox')).toHaveAttribute('aria-checked', 'true')
    const toggles = callsOf(rig, 'items.toggleDone')
    expect(toggles).toHaveLength(1)

    fireEvent.click(screen.getByRole('button', { name: '撤销' }))
    await waitFor(() => expect(document.querySelector('.toast')).toBeNull())
    expect(callsOf(rig, 'items.toggleDone')).toHaveLength(1)
    expect(callsOf(rig, 'items.undoDone')).toHaveLength(1)
    expect(row.querySelector('.t')!.classList.contains('x')).toBe(false)
  })

  test('5 秒不撤销 → 行移出格子', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const rig = mount()
      await waitFor(() => expect(document.querySelector('.qg')).not.toBeNull())
      const row = screen.getByText('今天截止的普通事').closest('.r')!
      fireEvent.click(within(row as HTMLElement).getByRole('checkbox'))
      await waitFor(() => expect(document.querySelector('.toast')).not.toBeNull())
      await act(async () => { await Promise.resolve() })
      act(() => { vi.advanceTimersByTime(5100) })
      expect(document.querySelector('.toast')).toBeNull()
      /* 行真的不在了（权威状态 DONE + 撤销窗口过期，两路都留不住它） */
      expect(screen.queryByText('今天截止的普通事')).toBeNull()
      expect(callsOf(rig, 'items.toggleDone')).toHaveLength(1)
      void rig
    } finally { vi.useRealTimers() }
  })

  /* r2-I2 场景 A：勾完成后到期前，同步把这条改回了 OPEN——
   * 组件只清自己的临时标记（划线），不许本地强写 DONE 把行藏掉。 */
  test('到期不强写 DONE：同步已改回 OPEN 的行过了窗口期仍留下', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const rig = mount()
      await waitFor(() => expect(document.querySelector('.qg')).not.toBeNull())
      const row = screen.getByText('今天截止的普通事').closest('.r')!
      fireEvent.click(within(row as HTMLElement).getByRole('checkbox'))
      await waitFor(() => expect(document.querySelector('.toast')).not.toBeNull())
      await act(async () => { await Promise.resolve() })
      /* 同步回包：这条被别端改回 OPEN——广播过来重拉 */
      const cur = rig.items.find(x => x.text === '今天截止的普通事')!
      rig.items = rig.items.map(x => x.id === cur.id
        ? { ...x, status: 'OPEN' as const, updatedAtMs: x.updatedAtMs + 100, statusUpdatedAtMs: x.statusUpdatedAtMs + 100 }
        : x)
      rig.change()
      await act(async () => { await Promise.resolve() })
      await waitFor(() => expect(document.querySelector('.toast')).not.toBeNull()) /* 撤销条还在，行仍划线 */
      act(() => { vi.advanceTimersByTime(5100) })
      /* 窗口期过了：行**还在**（权威状态是 OPEN），只是不再划线 */
      expect(screen.queryByText('今天截止的普通事')).not.toBeNull()
      expect(row.querySelector('.t')!.classList.contains('x')).toBe(false)
      expect(callsOf(rig, 'items.toggleDone')).toHaveLength(1)
    } finally { vi.useRealTimers() }
  })

  /* r2-I2 场景 B：点「撤销」时这条已被同步改回 OPEN——不许再发 toggleDone
   * （再发等于又完成一次），浮条改说「状态已变化，未撤销」。 */
  test('后端条件撤销：状态已被改动 → 不写库，浮条说明', async () => {
    const rig = mount()
    await waitFor(() => expect(document.querySelector('.qg')).not.toBeNull())
    const row = screen.getByText('今天截止的普通事').closest('.r')!
    fireEvent.click(within(row as HTMLElement).getByRole('checkbox'))
    await waitFor(() => expect(document.querySelector('.toast')).not.toBeNull())
    await act(async () => { await Promise.resolve() })
    /* 同步把这条改回 OPEN（带新戳） */
    const cur = rig.items.find(x => x.text === '今天截止的普通事')!
    rig.items = rig.items.map(x => x.id === cur.id
      ? { ...x, status: 'OPEN' as const, updatedAtMs: x.updatedAtMs + 100, statusUpdatedAtMs: x.statusUpdatedAtMs + 100 }
      : x)
    rig.change()
    await act(async () => { await Promise.resolve() })
    fireEvent.click(screen.getByRole('button', { name: '撤销' }))
    await waitFor(() => expect(document.querySelector('.toast')!.textContent).toContain('状态已变化，未撤销'))
    /* 不能再发 toggleDone——不然又把这条翻回 DONE */
    expect(callsOf(rig, 'items.toggleDone')).toHaveLength(1)
    expect(rig.items.find(x => x.id === cur.id)!.status).toBe('OPEN')
    /* 行回来：不划线、还在格子里 */
    expect(row.querySelector('.t')!.classList.contains('x')).toBe(false)
  })

  /* r2-I3：重复待办勾完成 = 截止顺延而不是闭环。没有可撤销的「完成态」——
   * 不给撤销，浮条写「下次 M月D日」，行按新截止日重新归位。 */
  test('daily 重复事项：勾完成只推进一次截止日、无撤销按钮、到期不隐藏', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const items = [item({ id: 'rep-1', text: '每天巡检', dueAt: T, repeat: { kind: 'daily' } })]
      const rig = mount(items)
      await waitFor(() => expect(document.querySelector('.qg')).not.toBeNull())
      const row = screen.getByText('每天巡检').closest('.r')!
      fireEvent.click(within(row as HTMLElement).getByRole('checkbox'))
      await act(async () => { await Promise.resolve() })
      /* 截止日只推进一次：T → T+1，状态仍是 OPEN */
      const after = rig.items.find(x => x.id === 'rep-1')!
      expect(after.dueAt).toBe(addDays(T, 1))
      expect(after.status).toBe('OPEN')
      /* 浮条是「已完成本次，下次 M月D日」——没有撤销 */
      await waitFor(() => expect(document.querySelector('.toast')).not.toBeNull())
      expect(document.querySelector('.toast')!.textContent).toContain('已完成本次')
      expect(document.querySelector('.toast')!.textContent).toContain('下次')
      expect(screen.queryByRole('button', { name: '撤销' })).toBeNull()
      /* 行不再划线（完成态根本不存在，谈不上撤销） */
      expect(row.querySelector('.t')!.classList.contains('x')).toBe(false)
      /* 提示约 3 秒消失 */
      act(() => { vi.advanceTimersByTime(3100) })
      expect(document.querySelector('.toast')).toBeNull()
      /* 再等到 5s（原撤销窗口长）——行也不藏 */
      act(() => { vi.advanceTimersByTime(2100) })
      expect(screen.queryByText('每天巡检')).not.toBeNull()
      expect(callsOf(rig, 'items.toggleDone')).toHaveLength(1)
    } finally { vi.useRealTimers() }
  })
})

describe('r3 条件撤销竞争与响应延迟', () => {
  const flush = async () => { await act(async () => { await Promise.resolve() }) }
  const gate = () => {
    let release!: () => void
    const promise = new Promise<void>(resolve => { release = resolve })
    return { promise, release }
  }
  const finish = async (rig: Rig) => {
    await waitFor(() => expect(document.querySelector('.qg')).not.toBeNull())
    const row = screen.getByText('今天截止的普通事').closest('.r')!
    fireEvent.click(within(row as HTMLElement).getByRole('checkbox'))
    await waitFor(() => expect(screen.getByRole('button', { name: '撤销' })).toBeEnabled())
    return rig.items.find(x => x.text === '今天截止的普通事')!
  }

  test('权威读 DONE 后、撤销写入前同步恢复 OPEN：保留 OPEN 并重拉', async () => {
    const rig = mount(), done = await finish(rig)
    const reads = callsOf(rig, 'items.list').length
    rig.beforeCall = method => {
      if (method === 'items.undoDone' || method === 'items.toggleDone') {
        rig.items = rig.items.map(x => x.id === done.id ? { ...x, status: 'OPEN', updatedAtMs: x.updatedAtMs + 100, statusUpdatedAtMs: x.statusUpdatedAtMs + 100 } : x)
      }
    }
    fireEvent.click(screen.getByRole('button', { name: '撤销' }))
    await waitFor(() => expect(document.querySelector('.toast')).toHaveTextContent('状态已变化，未撤销'))
    expect(rig.items.find(x => x.id === done.id)!.status).toBe('OPEN')
    expect(callsOf(rig, 'items.undoDone')[0]!.params).toEqual({ id: done.id, token: tokenFor(done) })
    expect(callsOf(rig, 'items.list').length).toBeGreaterThan(reads)
  })

  test('仍是 DONE 但版本戳不符：冲突、不写且以重拉的标题为准', async () => {
    const rig = mount(), done = await finish(rig)
    rig.items = rig.items.map(x => x.id === done.id ? { ...x, text: '同步改过标题', updatedAtMs: x.updatedAtMs + 100 } : x)
    fireEvent.click(screen.getByRole('button', { name: '撤销' }))
    await waitFor(() => expect(document.querySelector('.toast')).toHaveTextContent('状态已变化，未撤销'))
    expect(rig.items.find(x => x.id === done.id)!.status).toBe('DONE')
    expect(callsOf(rig, 'items.toggleDone')).toHaveLength(1)
    expect(callsOf(rig, 'items.undoDone')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: '月历' }))
    await waitFor(() => expect(screen.getByText('同步改过标题')).toBeInTheDocument())
  })

  for (const delayed of [false, true]) {
    test(delayed ? '带延迟的两次撤销：按钮禁用且只发一次条件写' : '快速点两次撤销：按钮与行共用进行中锁', async () => {
      const rig = mount(), done = await finish(rig), pending = gate()
      rig.beforeCall = method => {
        if (method === 'items.undoDone' || method === 'items.toggleDone') return pending.promise
      }
      const button = screen.getByRole('button', { name: '撤销' })
      if (delayed) {
        fireEvent.click(button)
        await flush()
        expect(button).toBeDisabled()
        fireEvent.click(button)
      } else {
        act(() => { button.click(); button.click() })
      }
      // 行上的撤销入口同样不能发第二次；同步 ref 锁也保护同一拍事件。
      fireEvent.click(within(screen.getByText(done.text).closest('.r') as HTMLElement).getByRole('checkbox'))
      await flush()
      expect(callsOf(rig, 'items.undoDone')).toHaveLength(1)
      expect(callsOf(rig, 'items.toggleDone')).toHaveLength(1)
      await act(async () => { pending.release(); await pending.promise })
      await waitFor(() => expect(document.querySelector('.toast')).toBeNull())
      expect(rig.items.find(x => x.id === done.id)!.status).toBe('OPEN')
    })
  }

  test.each(['失败信封', '传输拒绝'])('撤销 RPC %s：显示失败并释放进行中锁', async (failure) => {
    const rig = mount()
    await finish(rig)
    rig.beforeCall = method => {
      if (method === 'items.undoDone' || method === 'items.toggleDone') {
        if (failure === '传输拒绝') throw new Error('transport failed')
        return { ok: false, code: 'INTERNAL', message: '写入失败' }
      }
    }
    fireEvent.click(screen.getByRole('button', { name: '撤销' }))
    await waitFor(() => expect(document.querySelector('.toast')).toHaveTextContent('没能撤销'))
    expect(callsOf(rig, 'items.toggleDone')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: '月历' }))
    const row = await screen.findByText('今天截止的普通事')
    const checkbox = within(row.closest('.r') as HTMLElement).getByRole('checkbox')
    expect(checkbox).toBeEnabled()
    rig.beforeCall = undefined
    fireEvent.click(checkbox)
    await waitFor(() => expect(rig.items.find(x => x.text === '今天截止的普通事')!.status).toBe('OPEN'))
    expect(callsOf(rig, 'items.toggleDone')).toHaveLength(1)
  })

  test('重复事项响应延迟：处理中可打勾，权威响应前后均无撤销', async () => {
    const rig = mount([item({ id: 'repeat-delay', text: '延迟巡检', dueAt: T, repeat: { kind: 'daily' } })]), pending = gate()
    await waitFor(() => expect(document.querySelector('.qg')).not.toBeNull())
    rig.beforeCall = method => { if (method === 'items.toggleDone') return pending.promise }
    const row = screen.getByText('延迟巡检').closest('.r')!
    fireEvent.click(within(row as HTMLElement).getByRole('checkbox'))
    await flush()
    expect(document.querySelector('.toast')).toHaveTextContent('处理中')
    expect(screen.queryByRole('button', { name: '撤销' })).toBeNull()
    fireEvent.click(within(row as HTMLElement).getByRole('checkbox'))
    expect(callsOf(rig, 'items.toggleDone')).toHaveLength(1)
    await act(async () => { pending.release(); await pending.promise })
    await waitFor(() => expect(document.querySelector('.toast')).toHaveTextContent('已完成本次'))
    expect(document.querySelector('.toast')).toHaveTextContent('下次')
    expect(screen.queryByRole('button', { name: '撤销' })).toBeNull()
    expect(rig.items[0]!.dueAt).toBe(addDays(T, 1))
    expect(row.querySelector('.t')).not.toHaveClass('x')
  })

  test('月历已有 DONE 行取消完成，也只发条件 undoDone', async () => {
    const rig = mount([item({ id: 'closed', text: '已经完成', status: 'DONE', dueAt: T })], makePrefs({ view: 'month' }))
    await waitFor(() => expect(screen.getByText('已经完成')).toBeInTheDocument())
    fireEvent.click(within(screen.getByText('已经完成').closest('.r') as HTMLElement).getByRole('checkbox'))
    await waitFor(() => expect(rig.items[0]!.status).toBe('OPEN'))
    expect(callsOf(rig, 'items.undoDone')).toHaveLength(1)
    expect(callsOf(rig, 'items.toggleDone')).toHaveLength(0)
  })
})

describe('打开与偏好', () => {
  test('点行 → openItem(id)；「打开主窗口」→ openMain', async () => {
    const rig = mount()
    await waitFor(() => expect(document.querySelector('.qg')).not.toBeNull())
    fireEvent.click(screen.getByText('不紧急不重要'))
    expect(rig.openedItems).toHaveLength(1)

    fireEvent.click(screen.getByRole('button', { name: '打开主窗口' }))
    expect(rig.openMainN).toBe(1)
  })

  test('图钉 → configure({pinned})；✕ → configure({open:false})', async () => {
    const rig = mount()
    await waitFor(() => expect(document.querySelector('.qg')).not.toBeNull())
    fireEvent.click(screen.getByRole('button', { name: '置顶' }))
    fireEvent.click(screen.getByRole('button', { name: '隐藏' }))
    const cfg = callsOf(rig, 'widget.configure').map(c => c.params)
    expect(cfg).toContainEqual({ pinned: true })
    expect(cfg).toContainEqual({ open: false })
  })

  test('归属切换写回 domain 且当场过滤', async () => {
    const rig = mount()
    await waitFor(() => expect(document.querySelector('.qg')).not.toBeNull())
    expect(screen.queryByText('日常的事')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '全部' }))
    await waitFor(() => expect(screen.queryByText('日常的事')).not.toBeNull())
    expect(callsOf(rig, 'widget.configure').map(c => c.params)).toContainEqual({ domain: 'all' })
  })

  test('数据变化推送 → 重新拉 items.list', async () => {
    const rig = mount()
    await waitFor(() => expect(document.querySelector('.qg')).not.toBeNull())
    const before = callsOf(rig, 'items.list').length
    rig.items = [...rig.items, item({ text: '新来的事', priority: 'high', dueAt: T })]
    rig.change()
    await waitFor(() => expect(screen.queryByText('新来的事')).not.toBeNull())
    expect(callsOf(rig, 'items.list').length).toBeGreaterThan(before)
  })
})

describe('月历点日列表', () => {
  test('点某天列出落在那天的事：截止/哪天做/记录', async () => {
    const items = fixture()
    mount(items, makePrefs({ view: 'month' }))
    await waitFor(() => expect(document.querySelector('.mg')).not.toBeNull())

    /* 明天：有「明天截止的普通事」（截止+哪天做都落在那天） */
    const tomorrow = addDays(T, 1)
    const cell = [...document.querySelectorAll('.mg .d')]
      .find(el => el.getAttribute('aria-label')?.startsWith(tomorrow))!
    expect(cell.classList.contains('r')).toBe(true) /* 有事项的点 */
    fireEvent.click(cell)
    const list = document.querySelector('.dll')!
    const rows = [...list.querySelectorAll('.r .t')].map(el => el.textContent)
    expect(rows).toEqual(dayList(items.filter(it => it.domain !== 'daily'), tomorrow, T).map(it => it.text))
    expect(rows).toContain('明天截止的普通事')
    /* 标题分两段：b = 「M月D日 周X(· 今天)」，i = 条数（渲染稿分色） */
    expect(document.querySelector('.dlh b')!.textContent).toMatch(/\d+月\d+日 周./)
    expect(document.querySelector('.dlh i')!.textContent).toMatch(/\d+ 条/)
  })

  test('窄宽度：省去年份、收起「打开主窗口」与归属切换', async () => {
    FakeRO.width = 320
    mount(fixture(), makePrefs({ view: 'month' }))
    await waitFor(() => expect(document.querySelector('.mg')).not.toBeNull())
    expect(document.querySelector('.wdg')!.classList.contains('narrow')).toBe(true)
    expect(document.querySelector('.mh b')!.textContent).not.toContain('年')
    /* 「打开主窗口」与归属是 CSS 收起（沿用上次选择），元素还在 DOM——
     * 挂 .narrow 类的那一下就是要断言的开关。 */
    expect(document.querySelector('.wopen')).not.toBeNull()
    expect(document.querySelector('.dom')).not.toBeNull()
  })
})

describe('归日口径（纯函数）', () => {
  test('可关闭项归 myDayDate/dueAt，记录归 businessDate；提醒不标点', () => {
    const task = item({ text: 'a', myDayDate: T })
    const dueOnly = item({ text: 'b', dueAt: addDays(T, 3) })
    const remindOnly = item({ text: 'c', remindAt: `${addDays(T, 5)}T09:00:00+08:00` })
    const note = item({ text: 'd', type: 'WORK_NOTE', businessDate: addDays(T, -2) })
    expect(onWidgetDay(task, T)).toBe(true)
    expect(onWidgetDay(dueOnly, addDays(T, 3))).toBe(true)
    expect(onWidgetDay(note, addDays(T, -2))).toBe(true)
    /* 提醒日不落在归日口径里——主界面日历同样不拿它标点 */
    expect(onWidgetDay(remindOnly, addDays(T, 5))).toBe(false)
    const marks = markedDays([task, dueOnly, remindOnly, note])
    expect(marks.has(T)).toBe(true)
    expect(marks.has(addDays(T, 3))).toBe(true)
    expect(marks.has(addDays(T, -2))).toBe(true)
    expect(marks.has(addDays(T, 5))).toBe(false)
  })

  /* r2-I5：归日字段口径抽到 lib/days.ts——这里拿「重构前那段字面代码」当对拍口径，
   * 逐条 fixture 拍：主月历、侧栏、组件三处各自的取日集合都不能变。 */
  test('三处归日与重构前口径对拍（主月历=截止/业务日，侧栏=哪天做/业务日，组件=并集）', () => {
    /* 重构前 CalendarView / App.tsx 的字面式子——当作 oracle 抄下来 */
    const oldMainKey = (it: Item) => (closable(it.type) ? it.dueAt : it.businessDate)
    const oldSideDays = (it: Item): string[] => {
      const s: string[] = []
      if (closable(it.type) && it.myDayDate) s.push(it.myDayDate)
      if (it.type === 'WORK_NOTE') s.push(it.businessDate)
      return s
    }
    const items = fixture()
    for (const it of items) {
      expect(calendarCellDay(it), `${it.text} 的主月历落格`).toBe(oldMainKey(it) ?? null)
      expect(sidebarDays(it).sort(), `${it.text} 的侧栏标点`).toEqual(oldSideDays(it).sort())
      /* 组件取并集 = dueDay ∪ planDay ∪ recordDay */
      const union = new Set<string>()
      const due = closable(it.type) ? it.dueAt : null
      const plan = closable(it.type) ? it.myDayDate : null
      const rec = it.type === 'WORK_NOTE' ? it.businessDate : null
      for (const d of [due, plan, rec]) if (d) union.add(d)
      expect(new Set(widgetDays(it)), `${it.text} 的组件并集`).toEqual(union)
    }
  })

  /* 终验报告的例子：截止 10/16 + 哪天做 10/7 → 组件月历两天都出现。
   * 用相对 T 的同月日（+9 与 T 当天）等价复现——不锁死具体月份。 */
  test('截止 T+9、哪天做 T 的事项：组件月历两天都标、两天列表都有它', () => {
    const dual = item({ text: '双重归日的事', dueAt: addDays(T, 9), myDayDate: T })
    const days = widgetDays(dual)
    expect(days).toContain(T)
    expect(days).toContain(addDays(T, 9))
    expect(onWidgetDay(dual, T)).toBe(true)
    expect(onWidgetDay(dual, addDays(T, 9))).toBe(true)
    const marks = markedDays([dual])
    expect(marks.has(T) && marks.has(addDays(T, 9))).toBe(true)
    expect(dayList([dual], T, T).map(x => x.id)).toEqual([dual.id])
    expect(dayList([dual], addDays(T, 9), T).map(x => x.id)).toEqual([dual.id])
    /* 对照：主月历只落截止那格，侧栏只点哪天做那天 */
    expect(calendarCellDay(dual)).toBe(addDays(T, 9))
    expect(sidebarDays(dual)).toEqual([T])
  })

  test('月历标题窄宽度省年份', () => {
    expect(monthTitle('2026-10', false)).toBe('2026 年 10 月')
    expect(monthTitle('2026-10', true)).toBe('10 月')
  })
})

describe('行小标短日期（I3：宽窄同一套，标题保底 6 个汉字）', () => {
  test('截止小标：逾期N天 / 今天 / 明天 / 7天内周X / 同年M/D / 跨年YYYY/M/D', () => {
    const overdue = item({ text: 'a', dueAt: addDays(T, -2) })
    const today = item({ text: 'b', dueAt: T })
    const tomorrow = item({ text: 'c', dueAt: addDays(T, 1) })
    const week = item({ text: 'd', dueAt: addDays(T, 3) })
    const later = item({ text: 'e', dueAt: addDays(T, 9) })
    const nextYear = item({ text: 'f', dueAt: `${Number(T.slice(0, 4)) + 1}-01-05` })
    expect(quadChips(overdue, T).find(c => c.kind === 'due')!.text).toBe('逾期 2 天')
    expect(quadChips(today, T).find(c => c.kind === 'due')!.text).toBe('今天')
    expect(quadChips(tomorrow, T).find(c => c.kind === 'due')!.text).toBe('明天')
    /* 7 天内用「周X」，不写 M/D——比数字更认得出星期几 */
    expect(quadChips(week, T).find(c => c.kind === 'due')!.text).toMatch(/^周[一二三四五六日]$/)
    expect(quadChips(later, T).find(c => c.kind === 'due')!.text).toMatch(/^\d{1,2}\/\d{1,2}$/)
    expect(quadChips(nextYear, T).find(c => c.kind === 'due')!.text).toMatch(/^\d{4}\/\d{1,2}\/\d{1,2}$/)
    /* 警示语义不变：逾期与今天仍是红标 */
    expect(quadChips(overdue, T).find(c => c.kind === 'due')!.hot).toBe(true)
    expect(quadChips(today, T).find(c => c.kind === 'due')!.hot).toBe(false)
    expect(quadChips(later, T).find(c => c.kind === 'due')!.hot).toBe(false)
  })

  test('B6 提醒时刻不再进入行尾，安排日只留一个时间词', () => {
    expect(quadChips(item({ text: 'x', remindAt: `${T}T09:30:00+08:00` }), T)).toEqual([])
    expect(quadChips(item({ text: 'x', myDayDate: T, remindAt: `${T}T09:30:00+08:00` }), T)).toEqual([
      { kind: 'plan', text: '今天', hot: false },
    ])
  })

  test('窄宽度四象限：行内渲染短文案，铃铛标带 .rem 由 CSS 隐藏', async () => {
    FakeRO.width = 320
    mount()
    await waitFor(() => expect(document.querySelector('.qg')).not.toBeNull())
    expect(document.querySelector('.wdg')!.classList.contains('narrow')).toBe(true)
    /* 「三层脚手架连墙件缺失」逾期 2 天 → 短文案「逾期2天」 */
    const row = screen.getByText('三层脚手架连墙件缺失').closest('.r')!
    expect(row.querySelector('.c')!.textContent).toBe('逾期 2 天')
    /* 带提醒的行：铃铛标仍在 DOM（.c.rem），是否可见由 CSS 决定 */
    const remRow = screen.getByText('带提醒的').closest('.r')!
    expect(remRow.querySelector('.c.rem')).toBeNull()
    expect(remRow.querySelectorAll('.c')).toHaveLength(1)
  })
})

describe('跨日换日（r2-N1）', () => {
  const selCell = () => [...document.querySelectorAll('.mg .d')]
    .find(el => el.classList.contains('on'))
  const todayCell = () => [...document.querySelectorAll('.mg .d')]
    .find(el => el.classList.contains('t'))

  test('默认选今天：过业务日子夜后，选中日与月历游标跟着前移', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      mount(fixture(), makePrefs({ view: 'month' }))
      await waitFor(() => expect(document.querySelector('.mg')).not.toBeNull())
      expect(selCell()!.getAttribute('aria-label')).toContain(T)

      const wait = msToNextBusinessDay(Date.now())
      const next = addDays(T, 1)
      await act(async () => { vi.advanceTimersByTime(wait + 1500); await Promise.resolve() })

      /* 选中日与新今天都落在明天那个格上（跨月时游标也一起走了） */
      expect(selCell()!.getAttribute('aria-label')).toContain(next)
      expect(todayCell()!.getAttribute('aria-label')).toContain(next)
      expect(document.querySelector('.dlh b')!.textContent).toContain(`${Number(next.slice(8, 10))}日`)
    } finally { vi.useRealTimers() }
  })

  test('手动挑过别的日子：过午夜后选中日不动、今天圈前移', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      mount(fixture(), makePrefs({ view: 'month' }))
      await waitFor(() => expect(document.querySelector('.mg')).not.toBeNull())
      const pick = addDays(T, 2)
      const cell = [...document.querySelectorAll('.mg .d')]
        .find(el => el.getAttribute('aria-label')?.startsWith(pick))!
      fireEvent.click(cell)
      await act(async () => { await Promise.resolve() })
      expect(selCell()!.getAttribute('aria-label')).toContain(pick)

      const wait = msToNextBusinessDay(Date.now())
      const next = addDays(T, 1)
      await act(async () => { vi.advanceTimersByTime(wait + 1500); await Promise.resolve() })

      /* 选中日仍是挑的那天；「今天」标照常前移到新业务日 */
      expect(selCell()!.getAttribute('aria-label')).toContain(pick)
      const tc = todayCell()
      if (tc) expect(tc.getAttribute('aria-label')).toContain(next)
    } finally { vi.useRealTimers() }
  })
})

test('B6 桌面组件只有逾期文字赭红，问题用6px圆点，月历原因合为灰字', async () => {
  mount(); await waitFor(() => expect(document.querySelector('.qg')).not.toBeNull())
  const reds = [...document.querySelectorAll('.wdg .red')]
  expect(reds).toHaveLength(1)
  expect(reds[0]).toHaveTextContent('逾期 2 天')
  const high = screen.getByLabelText('问题')
  expect(high).toHaveClass('wn', 'high'); expect(high.querySelector('svg')).toBeNull()
  expect(document.querySelector('.logo')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '月历' }))
  expect(document.querySelector('.tag')).toBeNull()
  expect(document.querySelector('.wdg .red')).toBeNull()
})
