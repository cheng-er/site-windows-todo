import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { useState } from 'react'
import type { Item, Step } from '../src/types'
import type { ItemPatch } from '@core/domain/item.ts'
import { DetailPane } from '../src/components/DetailPane'
import { newItem } from '../src/lib/item'
import { createMockTransport } from '../src/lib/mock-transport'
import { ItemRow } from '../src/components/ItemRow'
import { cssSource, declared, injectAppCss } from './css-cascade'
import { createClient, ClientError } from '@core/client.ts'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ITEMS_KEY, useActions, useItems } from '../src/lib/queries'

afterEach(() => vi.restoreAllMocks())

test.each([1440, 1280, 1279, 1200, 1024])('窗口宽 %i：三处外扩随详情内边距，边缘至少保留 2px', width => {
  // CSSOM 解析真实样式；媒体查询和选择器仍由层叠工具匹配，不在测试内复制产品值。
  const style = document.createElement('style')
  style.textContent = ['v3.css', 'steps.css'].map(cssSource).join('\n')
  document.head.appendChild(style)
  try {
    const { container } = mount()
    const scroll = container.querySelector('.detail-scroll')!
    const pad = Number.parseFloat(declared(scroll, 'padding-left', '', width))
    expect(pad).toBe(width >= 1280 ? 20 : 16)
    expect(declared(scroll, 'padding-right', '', width)).toBe(`${pad}px`)
    const pixels = (value: string): number => {
      const resolved = value.replace(/var\(--detail-pad-x\)/g, declared(scroll, '--detail-pad-x', '', width))
      const calc = /^calc\((-?\d+)px\s*([+-])\s*(\d+)px\)$/.exec(resolved)
      if (calc) return Number(calc[1]) + (calc[2] === '+' ? 1 : -1) * Number(calc[3])
      expect(resolved).toMatch(/^-?\d+(?:px)?$/)
      return Number.parseFloat(resolved)
    }
    const row = container.querySelector('.step-row[data-step-id]')!
    const adder = container.querySelector('.step-adder')!
    for (const [node, state] of [[row, ':hover'], [row, ':focus-within'], [row, '.dragging'], [adder, ':focus-within']] as const) {
      const matches = node.matches.bind(node)
      const spy = vi.spyOn(node, 'matches').mockImplementation(selector => {
        if (selector.includes(':hover') || selector.includes(':focus-within') || selector.includes('.dragging')) {
          if (!selector.includes(state)) return false
          return matches(selector.replaceAll(state, ''))
        }
        return matches(selector)
      })
      try {
        const margin = declared(node, 'margin', '', width)
        const sides = margin.match(/calc\((?:[^()]|\([^()]*\))*\)|-?\d+(?:px)?/g)!
        expect(sides.length).toBeGreaterThanOrEqual(2)
        const left = -pixels(sides[3] ?? sides[1]!)
        const right = -pixels(sides[1]!)
        for (const expansion of [left, right]) {
          expect(expansion).toBeLessThanOrEqual(pad - 2)
          expect(expansion).toBe(pad - 6)
        }
        expect(pixels(declared(node, 'padding-left', '', width))).toBe(left)
        expect(pixels(declared(node, 'padding-right', '', width))).toBe(right)
        if (node === row) {
          // 从真实声明及 SVG 尺寸计算显现图标，检查行框和勾选圈之间的空间。
          const grip = node.querySelector('.step-grip')!
          const remove = node.querySelector('.step-delete')!
          const visibleIcon = (viewport: number) => [...grip.querySelectorAll('svg')]
            .find(svg => declared(svg, 'display', '', viewport) !== 'none')!
          const icon = visibleIcon(width)
          const box = node.querySelector('.step-box')!
          const inState = (target: Element) => {
            const matches = target.matches.bind(target)
            return vi.spyOn(target, 'matches').mockImplementation(selector => {
              if (selector.includes(':hover') || selector.includes(':focus-within') || selector.includes('.dragging')) {
                if (!selector.includes(state)) return false
                return matches(selector.replaceAll(state, ''))
              }
              return matches(selector)
            })
          }
          const position = inState(grip), deletion = inState(remove), iconPosition = inState(icon)
          const gripLeft = pixels(declared(grip, 'left', '', width))
          const gripWidth = pixels(declared(grip, 'width', '', width))
          const iconWidth = pixels(declared(icon, 'width', '', width) || icon.getAttribute('width')!)
          const iconLeft = gripLeft + (gripWidth - iconWidth) / 2
          const boxLeft = left + pixels(declared(box, 'margin', '', width).split(/\s+/)[1]!)
          expect(iconLeft).toBeGreaterThanOrEqual(0)
          expect(iconLeft + iconWidth).toBeLessThanOrEqual(boxLeft)
          if (width < 1280) {
            // 用实际可见 SVG、viewBox 及层叠后的圆点声明计算点阵，不复制产品坐标。
            const dotsAt = (viewport: number) => {
              const svg = visibleIcon(viewport)
              const [, , vw, vh] = svg.getAttribute('viewBox')!.split(/\s+/).map(Number)
              const size = (prop: string) => Number.parseFloat(declared(svg, prop, '', viewport) || svg.getAttribute(prop)!)
              const scale = Math.min(size('width') / vw!, size('height') / vh!)
              const dots = [...svg.querySelectorAll('circle')].map(circle => {
                const value = (prop: string) => Number.parseFloat(declared(circle, prop, '', viewport) || circle.getAttribute(prop)!) * scale
                return { x: value('cx'), y: value('cy'), r: value('r') }
              })
              const xs = [...new Set(dots.map(d => d.x))].sort((a, b) => a - b)
              const ys = [...new Set(dots.map(d => d.y))].sort((a, b) => a - b)
              const w = Math.max(...dots.map(d => d.x + d.r)) - Math.min(...dots.map(d => d.x - d.r))
              const h = Math.max(...dots.map(d => d.y + d.r)) - Math.min(...dots.map(d => d.y - d.r))
              return { dots, xs, ys, w, h, aspect: w / h }
            }
            const narrow = dotsAt(width), wide = dotsAt(1440)
            expect(narrow.dots).toHaveLength(6)
            expect(narrow.xs).toHaveLength(2)
            expect(narrow.ys).toHaveLength(3)
            const pitchX = narrow.xs[1]! - narrow.xs[0]!
            for (let i = 1; i < narrow.ys.length; i++) {
              expect(narrow.ys[i]! - narrow.ys[i - 1]!).toBeCloseTo(pitchX, 6)
            }
            expect(pitchX).toBe(4)
            for (const dot of narrow.dots) {
              expect(dot.r * 2).toBe(2)
              expect(dot.x * 2).toBe(Math.round(dot.x * 2))
              expect(dot.y * 2).toBe(Math.round(dot.y * 2))
            }
            expect(narrow.w).toBe(6)
            expect(narrow.h).toBe(10)
            expect(Math.abs(narrow.aspect - wide.aspect)).toBeLessThanOrEqual(0.05)
            expect(iconLeft).toBeGreaterThanOrEqual(2)
            expect(gripWidth - (iconLeft - gripLeft) - iconWidth).toBe(2)
            expect(iconLeft + iconWidth).toBeLessThanOrEqual(boxLeft - 2)
            expect(iconWidth).toBe(6)
            expect(gripLeft + gripWidth).toBeLessThanOrEqual(boxLeft)
          }
          expect(pad - left + gripLeft).toBeGreaterThanOrEqual(0)
          expect(pixels(declared(remove, 'right', '', width))).toBe(right + 2)
          position.mockRestore(); deletion.mockRestore(); iconPosition.mockRestore()
        }
      } finally { spy.mockRestore() }
    }
    expect(declared(scroll, '--detail-pad-x', '', width)).toBe(`${pad}px`)
  } finally { style.remove() }
})

const steps: Step[] = ['甲', '乙', '丙'].map((text, i) => ({ id: `s${i}`, text, done: false }))
const base: Item = { id: 'b2', type: 'WORK_TASK', domain: 'work', status: 'OPEN', text: '事项标题',
  businessDate: '2026-10-10', createdBy: 'pc', createdAtMs: 1, updatedAtMs: 1, statusUpdatedAtMs: 1,
  photos: [], tags: [], timeline: [], steps }
function mount(over: Partial<Item> = {}, submit = vi.fn(async (_p: ItemPatch, _label: string) => true)) {
  function Host() {
    const [item, setItem] = useState({ ...base, ...over })
    return <div className="detail-host"><DetailPane item={item} drafts={new Map()} onPatch={async (p, label) => {
      const ok = await submit(p, label)
      if (ok) setItem(x => ({ ...x, ...p }))
      return ok
    }} onToggle={() => {}} onStatus={() => {}} onDelete={() => {}} onOpenPhoto={() => {}} onClose={() => {}} /></div>
  }
  const result = render(<Host />)
  return { ...result, submit }
}
const names = (container: HTMLElement) => [...container.querySelectorAll('.step-text')].map(x => x.textContent)
const add = (text: string) => {
  const input = screen.getByRole('textbox', { name: '添加步骤' })
  fireEvent.change(input, { target: { value: text } })
  fireEvent.keyDown(input, { key: 'Enter' })
}
async function settle() { await act(async () => {}) }
/** 步骤列表（section）的区域：左上角在原点，宽 320。jsdom 没布局，松手点是否在列表内靠它判定。 */
function listArea(module: HTMLElement, height: number) {
  return vi.spyOn(module, 'getBoundingClientRect').mockReturnValue(
    { left: 0, top: 0, right: 320, bottom: height, width: 320, height, x: 0, y: 0 } as DOMRect)
}

/** jsdom 缺失的 Chromium capture 语义：持有者或其祖先被摘下/移动就失去 capture。
 * lost 在本次 DOM 操作完成后派发，避免在 React commit 中重入；下一次指针事件前已清空。
 */
function chromiumCapture(requirePressed = false) {
  const captures = new Map<number, Element>()
  const pressed = new Set<number>()
  const descriptors = ['setPointerCapture', 'hasPointerCapture', 'releasePointerCapture'].map(name =>
    [name, Object.getOwnPropertyDescriptor(Element.prototype, name)] as const)
  const lost = (element: Element, pointerId: number) => {
    const event = new Event('lostpointercapture', { bubbles: true })
    Object.defineProperty(event, 'pointerId', { value: pointerId })
    element.dispatchEvent(event)
  }
  Object.defineProperties(Element.prototype, {
    setPointerCapture: { configurable: true, value(this: Element, id: number) {
      if (!requirePressed || pressed.has(id)) captures.set(id, this)
    } },
    hasPointerCapture: { configurable: true, value(this: Element, id: number) { return captures.get(id) === this } },
    releasePointerCapture: { configurable: true, value(this: Element, id: number) {
      if (captures.get(id) === this) { captures.delete(id); lost(this, id) }
    } },
  })
  const loseOnMove = (node: Node) => {
    if (!node.parentNode) return
    for (const [id, element] of captures) {
      if (node === element || node.contains(element)) {
        captures.delete(id)
        queueMicrotask(() => lost(element, id))
      }
    }
  }
  const insert = Node.prototype.insertBefore, append = Node.prototype.appendChild, remove = Node.prototype.removeChild
  vi.spyOn(Node.prototype, 'insertBefore').mockImplementation(function (this: Node, node: Node, ref: Node | null) {
    loseOnMove(node); return insert.call(this, node, ref) as never
  })
  vi.spyOn(Node.prototype, 'appendChild').mockImplementation(function (this: Node, node: Node) {
    loseOnMove(node); return append.call(this, node) as never
  })
  vi.spyOn(Node.prototype, 'removeChild').mockImplementation(function (this: Node, node: Node) {
    loseOnMove(node); return remove.call(this, node) as never
  })
  return {
    captures,
    pressed,
    releasedOutside: (id: number) => {
      pressed.delete(id)
      const element = captures.get(id)
      if (element) { captures.delete(id); lost(element, id) }
    },
    restore: () => {
      vi.restoreAllMocks()
      for (const [name, descriptor] of descriptors) {
        if (descriptor) Object.defineProperty(Element.prototype, name, descriptor)
        else Reflect.deleteProperty(Element.prototype, name)
      }
    },
  }
}

test.each([
  { from: 0, to: 2, pointerType: 'mouse', expected: ['乙', '丙', '甲', '丁'] },
  { from: 0, to: 3, pointerType: 'touch', expected: ['乙', '丙', '丁', '甲'] },
  { from: 3, to: 0, pointerType: 'touch', expected: ['丁', '甲', '乙', '丙'] },
])('Chromium capture：$pointerType 从 $from 拖到 $to，跨行后顺序正确且只提交一次', async ({ from, to, pointerType, expected }) => {
  const simulation = chromiumCapture()
  try {
    const four = [...steps, { id: 's3', text: '丁', done: false }]
    const { container, submit } = mount({ steps: four })
    const module = screen.getByRole('region', { name: '步骤' })
    // 1.4.4 F2：松手点要在步骤列表区内才提交；jsdom 没布局，给列表一个真实区域（4 行 + 添加行）。
    listArea(module, 5 * 34)
    // 矩形跟随当前 DOM 顺序，模拟真实布局，而非固定在初始步骤上。
    for (const row of container.querySelectorAll<HTMLElement>('[data-step-id]')) {
      vi.spyOn(row, 'getBoundingClientRect').mockImplementation(() => {
        const index = [...module.querySelectorAll('[data-step-id]')].indexOf(row)
        return { top: index * 34, bottom: (index + 1) * 34, height: 34 } as DOMRect
      })
    }
    const handle = screen.getByRole('button', { name: `移动步骤：${four[from]!.text}` })
    fireEvent.pointerDown(handle, { pointerId: 9, pointerType, button: 0, clientY: from * 34 + 17 })
    expect(simulation.captures.get(9)).toBe(module)
    const delta = Math.sign(to - from)
    for (let i = from + delta; delta > 0 ? i <= to : i >= to; i += delta) {
      fireEvent.pointerMove(simulation.captures.get(9) ?? document, { pointerId: 9, pointerType, buttons: 1, clientY: i * 34 + 17 })
      await settle()
    }
    expect(submit).not.toHaveBeenCalled()
    fireEvent.pointerUp(simulation.captures.get(9) ?? document, { pointerId: 9, pointerType })
    await settle()
    expect(names(container)).toEqual(expected)
    expect(submit).toHaveBeenCalledTimes(1)
    expect(submit.mock.calls[0]![0].steps!.map(s => s.text)).toEqual(expected)
    expect(simulation.captures.size).toBe(0)
  } finally { simulation.restore() }
})

// 走真实 client / Query mutation / DetailPane 边界，避免把 NO_CHANGE 当作普通 false 模拟。
function mountServer(writeBeforeFailure: boolean, secondError?: ClientError) {
  let server = { ...base, steps: steps.map(s => ({ ...s })) }
  let writes = 0
  const send = vi.fn(async (method: string, params: unknown) => {
    if (method === 'items.list') return structuredClone([server])
    if (method !== 'items.patch') throw new Error(`意外方法：${method}`)
    writes++
    const p = params as ItemPatch
    if (writes === 1) {
      if (writeBeforeFailure) server = { ...server, ...p } as Item
      throw new ClientError('INTERNAL', '响应丢失')
    }
    if (secondError) throw secondError
    if (JSON.stringify(p.steps) === JSON.stringify(server.steps)) throw new ClientError('NO_CHANGE', '没有需要改动的内容。')
    server = { ...server, ...p } as Item
    return { item: structuredClone(server), revision: writes }
  })
  const client = createClient({ send, onChange: () => () => {} })
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  qc.setQueryData(ITEMS_KEY, [base])
  const drafts = new Map<string, string>(), toast = vi.fn()
  function Host() {
    const actions = useActions(client, toast)
    const item = useItems(client).data![0]!
    return <div className="detail-host"><DetailPane item={item} drafts={drafts}
      onPatch={(p, label, options) => actions.patch(item.id, p, label, options)}
      onToggle={() => {}} onStatus={() => {}} onDelete={() => {}} onOpenPhoto={() => {}} onClose={() => {}} /></div>
  }
  const result = render(<QueryClientProvider client={qc}><Host /></QueryClientProvider>)
  return { ...result, server: () => server, writes: () => writes, toast, qc }
}

test('探针 D 回归：失败后还原真实提交，NO_CHANGE 清除未保存提示', async () => {
  const { container, writes, toast } = mountServer(false)
  fireEvent.click(screen.getAllByRole('button', { name: '完成这一步' })[0]!)
  await screen.findByRole('status')
  toast.mockClear()
  fireEvent.click(screen.getByRole('button', { name: '取消完成' }))
  await waitFor(() => expect(screen.queryByRole('status')).toBeNull())
  expect(names(container)).toEqual(['甲', '乙', '丙'])
  expect(writes()).toBe(2)
  expect(toast).not.toHaveBeenCalled()
})

test('失败在途时排入还原操作，已确认值变为未知，排队还原也真实提交', async () => {
  const releases: ((ok: boolean) => void)[] = []
  const submit = vi.fn((_p: ItemPatch, _label: string) => new Promise<boolean>(resolve => releases.push(resolve)))
  mount({}, submit)
  fireEvent.click(screen.getAllByRole('button', { name: '完成这一步' })[0]!)
  await act(async () => releases[0]!(true)) // 服务端确认甲已完成。
  fireEvent.click(screen.getAllByRole('button', { name: '完成这一步' })[0]!) // 乙完成，请求在途。
  fireEvent.click(screen.getAllByRole('button', { name: '取消完成' })[1]!) // 乙还原，排队。
  await act(async () => releases[1]!(false))
  expect(screen.getByRole('status')).toHaveTextContent('步骤未保存')
  expect(submit).toHaveBeenCalledTimes(3)
  expect(submit.mock.calls[2]![0].steps![0]!.done).toBe(true)
  expect(submit.mock.calls[2]![0].steps![1]!.done).toBe(false)
  await act(async () => releases[2]!(true))
  expect(screen.queryByRole('status')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '取消完成' })) // 甲还原为初始值，但与最近成功值不同。
  expect(submit).toHaveBeenCalledTimes(4)
  expect(submit.mock.calls[3]![0].steps).toEqual(steps)
  await act(async () => releases[3]!(true))
})

test('容器失去 capture 且无按键时取消，不重新捕获、不保存，之后能开始新拖动', async () => {
  const simulation = chromiumCapture(true)
  try {
    const { submit } = mount()
    const module = screen.getByRole('region', { name: '步骤' })
    const handle = screen.getByRole('button', { name: '移动步骤：甲' })
    simulation.pressed.add(9)
    fireEvent.pointerDown(handle, { pointerId: 9, pointerType: 'mouse', button: 0, buttons: 1 })
    const capture = vi.spyOn(module, 'setPointerCapture')
    await act(async () => simulation.releasedOutside(9))
    expect(capture).not.toHaveBeenCalled()
    expect(simulation.captures.size).toBe(0)
    expect(handle.closest('.step-row')).not.toHaveClass('dragging')
    expect(submit).not.toHaveBeenCalled()
    simulation.pressed.add(9)
    fireEvent.pointerDown(handle, { pointerId: 9, pointerType: 'mouse', button: 0, buttons: 1 })
    expect(simulation.captures.get(9)).toBe(module)
    expect(handle.closest('.step-row')).toHaveClass('dragging')
    fireEvent.pointerCancel(module, { pointerId: 9, pointerType: 'mouse' })
    await settle()
    expect(simulation.captures.size).toBe(0)
    expect(handle.closest('.step-row')).not.toHaveClass('dragging')
    fireEvent.pointerUp(module, { pointerId: 9 })
    expect(submit).not.toHaveBeenCalled()
  } finally { simulation.restore() }
})

test.each([true, false])('探针 P2：页面外松键（lost 事件=%s），悬停不挪行，点其他步骤不提交排序', async sendLost => {
  const simulation = chromiumCapture(true)
  try {
    const { container, submit } = mount({ steps: [...steps, { id: 's3', text: '丁', done: false }] })
    const module = screen.getByRole('region', { name: '步骤' })
    for (const row of container.querySelectorAll<HTMLElement>('[data-step-id]')) {
      vi.spyOn(row, 'getBoundingClientRect').mockImplementation(() => {
        const index = [...module.querySelectorAll('[data-step-id]')].indexOf(row)
        return { top: index * 34, bottom: (index + 1) * 34, height: 34 } as DOMRect
      })
    }
    simulation.pressed.add(9)
    fireEvent.pointerDown(screen.getByRole('button', { name: '移动步骤：甲' }), { pointerId: 9, pointerType: 'mouse', button: 0, buttons: 1 })
    // 子手柄的隐式 capture 释放，以及其他 pointer 的 lost，不取消当前拖动。
    for (const [target, id] of [[screen.getByRole('button', { name: '移动步骤：甲' }), 9], [module, 8]] as const) {
      const lost = new Event('lostpointercapture', { bubbles: true })
      Object.defineProperty(lost, 'pointerId', { value: id }); fireEvent(target, lost)
    }
    expect(container.querySelector('.dragging')).not.toBeNull()
    fireEvent.pointerMove(module, { pointerId: 9, pointerType: 'mouse', buttons: 1, clientY: 51 })
    expect(names(container)).toEqual(['乙', '甲', '丙', '丁'])
    if (sendLost) await act(async () => simulation.releasedOutside(9))
    else simulation.pressed.delete(9) // 未收到 lost 时，buttons=0 保险仍须取消。
    fireEvent.pointerMove(screen.getByText('丁'), { pointerId: 9, pointerType: 'mouse', buttons: 0, clientY: 119 })
    await settle()
    expect(names(container)).toEqual(['甲', '乙', '丙', '丁'])
    expect(container.querySelector('.dragging')).toBeNull()
    expect(simulation.captures.size).toBe(0)
    expect(submit).not.toHaveBeenCalled()
    fireEvent.pointerMove(screen.getByText('丙'), { pointerId: 9, pointerType: 'mouse', buttons: 0, clientY: 85 })
    expect(names(container)).toEqual(['甲', '乙', '丙', '丁'])
    const box = within(screen.getByText('乙').closest('.step-row') as HTMLElement).getByRole('button', { name: '完成这一步' })
    fireEvent.pointerUp(box, { pointerId: 9, pointerType: 'mouse' }); fireEvent.click(box)
    await settle()
    expect(submit).toHaveBeenCalledTimes(1)
    expect(submit.mock.calls[0]![1]).toBe('修改步骤')
    expect(submit.mock.calls[0]![0].steps!.map(s => [s.text, s.done])).toEqual([
      ['甲', false], ['乙', true], ['丙', false], ['丁', false],
    ])
  } finally { simulation.restore() }
})

test('探针 P3：已落库但响应失败，接着还原仍真实提交，服务端、缓存和界面一致', async () => {
  const { container, server, writes, qc } = mountServer(true)
  fireEvent.click(screen.getAllByRole('button', { name: '完成这一步' })[0]!)
  await screen.findByRole('status')
  expect(server().steps![0]!.done).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: '取消完成' }))
  await waitFor(() => expect(writes()).toBe(2))
  await waitFor(() => expect(screen.queryByRole('status')).toBeNull())
  expect(server().steps).toEqual(steps)
  expect(qc.getQueryData<Item[]>(ITEMS_KEY)![0]!.steps).toEqual(steps)
  expect(names(container)).toEqual(['甲', '乙', '丙'])
  expect(container.querySelectorAll('.step-row.done')).toHaveLength(0)
})

test.each([
  new ClientError('NO_CHANGE', '正在同步，请稍后再切换。'),
  new ClientError('INTERNAL', '响应丢失'),
])('已确认值未知后重试仍遇到 $code / $message，保留失败提示', async error => {
  const { writes } = mountServer(false, error)
  fireEvent.click(screen.getAllByRole('button', { name: '完成这一步' })[0]!)
  await screen.findByRole('status')
  fireEvent.click(screen.getByRole('button', { name: '重试保存步骤' }))
  await waitFor(() => expect(writes()).toBe(2))
  await settle()
  expect(screen.getByRole('status')).toHaveTextContent('步骤未保存')
})

test.each([
  { patch: { steps }, options: undefined },
  { patch: { note: '备注' }, options: { acceptNoChange: true } },
  { patch: { steps, note: '备注' }, options: { acceptNoChange: true } },
])('默认提交或非纯步骤 patch 不将 NO_CHANGE 视为成功：%j', async ({ patch, options }) => {
  const client = createClient({ send: async () => { throw new ClientError('NO_CHANGE', '没有需要改动的内容。') }, onChange: () => () => {} })
  const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } }), toast = vi.fn()
  qc.setQueryData(ITEMS_KEY, [base])
  const { result } = renderHook(() => useActions(client, toast), {
    wrapper: ({ children }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>,
  })
  let ok = true
  await act(async () => { ok = await result.current.patch(base.id, patch, '修改', options) })
  expect(ok).toBe(false)
  expect(toast).toHaveBeenCalledTimes(1)
  expect(qc.getQueryData<Item[]>(ITEMS_KEY)).toEqual([base])
})

test('添加行聚焦时整行承载底色和墨色内描边，输入本身无框，提示位于框内右侧', () => {
  const remove = injectAppCss()
  try {
    mount()
    const input = screen.getByRole('textbox', { name: '添加步骤' })
    input.focus()
    const adder = input.closest('.step-adder')!
    // jsdom 对 :focus-within 的实现不完整，层叠检查将它映射为本次真实 DOM 聚焦标记。
    adder.classList.add('test-focused')
    const matches = adder.matches.bind(adder)
    vi.spyOn(adder, 'matches').mockImplementation(selector => matches(selector.replace(/:focus-within\b/g, '.test-focused')))
    expect(declared(adder, 'background')).toBe('var(--raise)')
    expect(declared(adder, 'box-shadow')).toBe('inset 0 0 0 1px var(--ink)')
    expect(declared(adder, 'margin')).toBe('2px calc(6px - var(--detail-pad-x)) 0')
    expect(declared(adder, 'padding-left')).toBe('calc(var(--detail-pad-x) - 6px)')
    expect(declared(adder, 'padding-right')).toBe('calc(var(--detail-pad-x) - 6px)')
    expect(declared(input, 'border')).toBe('0px')
    expect(declared(input, 'background')).toBe('transparent')
    expect(declared(input, 'margin')).toBe('0px')
    expect(declared(input, 'padding')).toBe('7px 0px')
    const hint = screen.getByText('↵ 添加')
    expect(hint.parentElement).toBe(adder)
    expect(adder.querySelector('.step-add')!.parentElement).toBe(adder)
    expect(declared(hint, 'margin-left')).toBe('auto')
  } finally { remove() }
})

test.each([{ type: 'SITE_ISSUE' as const }, { domain: 'daily' as const }])('%j 能添加、勾选、排序、删除，模块紧接标题', async over => {
  const { container, submit } = mount(over)
  expect(container.querySelector('.detail-hero')!.nextElementSibling).toHaveClass('steps')
  expect(screen.getByRole('region', { name: '步骤' })).not.toHaveAttribute('title')
  expect(screen.getByRole('textbox', { name: '添加步骤' }).closest('.step-adder')).toHaveAttribute('title', '步骤只保存在电脑上')
  add('丁')
  await settle()
  const row = screen.getByText('甲').closest('.step-row')!
  fireEvent.click(within(row as HTMLElement).getByRole('button', { name: '完成这一步' }))
  await settle()
  expect(row).toHaveClass('done')
  const handle = within(row as HTMLElement).getByRole('button', { name: '移动步骤：甲' })
  handle.focus()
  fireEvent.keyDown(handle, { altKey: true, key: 'ArrowDown' })
  await settle()
  expect(names(container)).toEqual(['乙', '甲', '丙', '丁'])
  expect(document.activeElement).toBe(handle)
  fireEvent.keyDown(handle, { altKey: true, key: 'ArrowUp' })
  await settle()
  expect(names(container)).toEqual(['甲', '乙', '丙', '丁'])
  // jsdom 没有布局，给每一行真实的命中区；触屏走 pointer capture 下的 pointermove。
  listArea(screen.getByRole('region', { name: '步骤' }), 5 * 34)
  for (const [i, el] of [...container.querySelectorAll<HTMLElement>('.step-row[data-step-id]')].entries()) {
    vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({ top: i * 34, bottom: (i + 1) * 34, height: 34 } as DOMRect)
  }
  const before = submit.mock.calls.length
  fireEvent.pointerDown(handle, { pointerId: 1, pointerType: 'touch', button: 0, clientY: 10 })
  fireEvent.pointerMove(handle, { pointerId: 1, pointerType: 'touch', clientY: 51 })
  fireEvent.pointerMove(handle, { pointerId: 1, pointerType: 'touch', clientY: 85 })
  expect(submit).toHaveBeenCalledTimes(before)
  fireEvent.pointerUp(handle, { pointerId: 1, pointerType: 'touch' })
  await settle()
  expect(names(container)).toEqual(['乙', '丙', '甲', '丁'])
  expect(submit).toHaveBeenCalledTimes(before + 1)
  fireEvent.click(within(row as HTMLElement).getByRole('button', { name: '删除步骤：甲' }))
  await settle()
  expect(names(container)).toEqual(['乙', '丙', '丁'])
  expect(screen.queryByRole('dialog')).toBeNull()
})

test('固定同一毫秒连续回车，id 唯一、输入保持焦点且串行提交不丢步骤', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(1234)
  const releases: ((ok: boolean) => void)[] = []
  const submit = vi.fn((_p: ItemPatch, _label: string) => new Promise<boolean>(resolve => releases.push(resolve)))
  const { container } = mount({ steps: [] }, submit)
  const input = screen.getByRole('textbox', { name: '添加步骤' })
  input.focus()
  add('一'); add('二'); add('三')
  expect(names(container)).toEqual(['一', '二', '三'])
  expect(document.activeElement).toBe(input)
  expect(input).toHaveValue('')
  expect(submit).toHaveBeenCalledTimes(1)
  for (let i = 0; i < 3; i++) { await act(async () => releases[i]!(true)) }
  const saved = submit.mock.calls[2]![0].steps!
  expect(saved.map(s => s.text)).toEqual(['一', '二', '三'])
  expect(new Set(saved.map(s => s.id)).size).toBe(3)
  expect(saved.every(s => /^s1234-/.test(s.id))).toBe(true)
})

test('提交未返回时混合勾选、添加、排序、删除，最终数组保留所有修改', async () => {
  const releases: ((ok: boolean) => void)[] = []
  const submit = vi.fn((_p: ItemPatch, _label: string) => new Promise<boolean>(resolve => releases.push(resolve)))
  const { container } = mount({}, submit)
  const row = screen.getByText('甲').closest('.step-row') as HTMLElement
  fireEvent.click(within(row).getByRole('button', { name: '完成这一步' }))
  add('丁')
  fireEvent.keyDown(within(row).getByRole('button', { name: '移动步骤：甲' }), { altKey: true, key: 'ArrowDown' })
  fireEvent.click(screen.getByRole('button', { name: '删除步骤：丙' }))
  expect(submit).toHaveBeenCalledTimes(1)
  for (let i = 0; i < 4; i++) { await act(async () => releases[i]!(true)) }
  expect(submit.mock.calls[3]![0].steps!.map(s => [s.text, s.done])).toEqual([['乙', false], ['甲', true], ['丁', false]])
  expect(names(container)).toEqual(['乙', '甲', '丁'])
})

test('取消拖动不写库，失败明确提示并可重试', async () => {
  const submit = vi.fn(async (_p: ItemPatch, _label: string) => false)
  mount({}, submit)
  const handle = screen.getByRole('button', { name: '移动步骤：甲' })
  fireEvent.pointerDown(handle, { pointerId: 1, button: 0 })
  fireEvent.pointerCancel(handle, { pointerId: 1 })
  expect(submit).not.toHaveBeenCalled()
  add('丁'); await settle()
  expect(screen.getByRole('status')).toHaveTextContent('步骤未保存')
  submit.mockResolvedValue(true)
  fireEvent.click(screen.getByRole('button', { name: '重试保存步骤' }))
  await settle()
  expect(submit.mock.calls[1]![0].steps!.map(s => s.text)).toEqual(['甲', '乙', '丙', '丁'])
  expect(screen.queryByText('步骤未保存')).toBeNull()
})

test('WORK_NOTE 不显示步骤模块，即使旧数据有 steps', () => {
  mount({ type: 'WORK_NOTE' })
  expect(screen.queryByRole('region', { name: '步骤' })).toBeNull()
  expect(screen.queryByRole('textbox', { name: '添加步骤' })).toBeNull()
})

test('触屏点步骤文字即可聚焦并显现手柄，不会误勾或写库', () => {
  const { submit } = mount()
  const text = screen.getByText('甲')
  fireEvent.pointerDown(text, { pointerType: 'touch', pointerId: 7 })
  expect(document.activeElement).toBe(text.closest('.step-row'))
  expect(text.closest('.step-row')).not.toHaveClass('done')
  expect(submit).not.toHaveBeenCalled()
})

test('关闭后重开同一事项沿用在途队列，连续添加不被旧请求覆盖', async () => {
  const drafts = new Map<string, string>()
  const releases: ((ok: boolean) => void)[] = []
  const submit = vi.fn((_p: ItemPatch) => new Promise<boolean>(resolve => releases.push(resolve)))
  function Host() {
    const [opened, setOpened] = useState(true)
    const [item, setItem] = useState({ ...base, steps: [] as Step[] })
    return <><button onClick={() => setOpened(x => !x)}>切换详情</button>{opened && <div className="detail-host">
      <DetailPane item={item} drafts={drafts} onPatch={async p => {
        const ok = await submit(p)
        if (ok) setItem(x => ({ ...x, ...p }))
        return ok
      }} onToggle={() => {}} onStatus={() => {}} onDelete={() => {}} onOpenPhoto={() => {}} onClose={() => {}} />
    </div>}</>
  }
  const { container } = render(<Host />)
  add('一')
  fireEvent.click(screen.getByRole('button', { name: '切换详情' }))
  fireEvent.click(screen.getByRole('button', { name: '切换详情' }))
  expect(names(container)).toEqual(['一'])
  add('二')
  expect(submit).toHaveBeenCalledTimes(1)
  await act(async () => releases[0]!(true))
  await act(async () => releases[1]!(true))
  expect(submit.mock.calls[1]![0].steps!.map(s => s.text)).toEqual(['一', '二'])
  expect(names(container)).toEqual(['一', '二'])
})

test.each(['WORK_TASK', 'SITE_ISSUE', 'WORK_NOTE'] as const)('%s 乐观新建与 mock 初始化步骤一致', async type => {
  const transport = createMockTransport({ scenario: 'empty', net: 'instant', today: () => '2026-10-10' })
  const result = await transport.send('items.create', { type, text: '新建' }) as { item: Item }
  expect(newItem(type, '新建').steps).toEqual(type === 'WORK_NOTE' ? undefined : [])
  expect(result.item.steps).toEqual(type === 'WORK_NOTE' ? undefined : [])
})

test.each([{ type: 'SITE_ISSUE' as const }, { domain: 'daily' as const }])('%j 沿用现有行尾 x/y 步骤', over => {
  const noop = () => {}
  render(<ItemRow item={{ ...base, ...over, steps: steps.map((s, i) => ({ ...s, done: i === 0 })) }}
    view="all" selected={false} pending={false} selecting={false} checked={false}
    onSelect={noop} onNavigate={noop} onToggle={noop} onCheck={noop} onCheckRange={noop}
    onEnterMulti={noop} onMenu={noop} onFocusRow={noop} onOpenPhoto={noop} />)
  // B3 起行尾只写「已勾/总数」，「步骤」两字放在悬停提示里
  expect(screen.getByTitle('步骤 1/3')).toHaveTextContent(/^1\/3$/)
})

test('真实层叠：完成文字提示灰与划线；手柄和删除由悬停/键盘焦点显现，输入仍遵守原聚焦约定', () => {
  const remove = injectAppCss()
  try {
    const { container } = mount({ steps: [{ ...steps[0]!, done: true }] })
    const text = container.querySelector('.step-text')!
    expect(declared(text, 'color')).toBe('var(--ink3)')
    expect(declared(text, 'text-decoration')).toBe('line-through')
    const circle = screen.getByRole('button', { name: '取消完成' })
    expect(declared(circle, 'background')).toBe('var(--ink3)')
    expect(declared(circle, 'border-color')).toBe('var(--ink3)')
    expect(declared(screen.getByRole('button', { name: '移动步骤：甲' }), 'opacity')).toBe('0')
    expect(declared(screen.getByRole('button', { name: '删除步骤：甲' }), 'opacity')).toBe('0')
    const css = cssSource('steps.css')
    expect(css).toContain('.step-row:hover .step-grip')
    expect(css).toContain('.step-row:focus-within .step-delete')
    expect(css).toContain('touch-action: none')
    expect(css).toContain('margin: 0 calc(6px - var(--detail-pad-x)); padding-left: calc(var(--detail-pad-x) - 6px); padding-right: calc(var(--detail-pad-x) - 6px)')
    const hint = screen.getByText('↵ 添加')
    expect(declared(hint, 'display')).toBe('none')
    expect(css).toContain('.step-adder:focus-within .step-add-hint { display: inline; }')
    const handle = screen.getByRole('button', { name: '移动步骤：甲' })
    fireEvent.pointerDown(handle, { pointerId: 1, button: 0 })
    const row = handle.closest('.step-row')!
    expect(declared(row, 'background')).toBe('var(--raise)')
    expect(declared(row, 'box-shadow')).toBe('var(--shadow)')
    expect(declared(row, 'transform')).toBe('translateY(-1px) rotate(-.4deg)')
    fireEvent.pointerCancel(handle, { pointerId: 1 })
    const tokens = cssSource('tokens.css')
    for (const token of css.matchAll(/var\((--[\w-]+)\)/g)) {
      const source = token[1] === '--detail-pad-x' ? cssSource('v3.css') : tokens
      expect(source).toContain(`${token[1]}:`)
    }
  } finally { remove() }
})

/* ── 1.4.4 F2（上屏次要-10）：拖动中 Esc 取消、拖出步骤列表松手取消 ── */
function dragSetup() {
  const simulation = chromiumCapture()
  const four = [...steps, { id: 's3', text: '丁', done: false }]
  const mounted = mount({ steps: four })
  const module = screen.getByRole('region', { name: '步骤' })
  listArea(module, 5 * 34)
  for (const row of mounted.container.querySelectorAll<HTMLElement>('[data-step-id]')) {
    vi.spyOn(row, 'getBoundingClientRect').mockImplementation(() => {
      const index = [...module.querySelectorAll('[data-step-id]')].indexOf(row)
      return { top: index * 34, bottom: (index + 1) * 34, height: 34 } as DOMRect
    })
  }
  return { ...mounted, simulation, module }
}

test('F2 拖动中按 Esc：回到原位、不写库、释放 capture；Esc 不再往下传（不连带关详情），之后能正常再拖', async () => {
  const { container, submit, simulation, module } = dragSetup()
  try {
    const below = vi.fn()
    document.addEventListener('keydown', below)
    fireEvent.pointerDown(screen.getByRole('button', { name: '移动步骤：甲' }), { pointerId: 9, pointerType: 'mouse', button: 0, buttons: 1, clientX: 10, clientY: 17 })
    fireEvent.pointerMove(module, { pointerId: 9, pointerType: 'mouse', buttons: 1, clientX: 10, clientY: 85 })
    await settle()
    expect(names(container)).toEqual(['乙', '丙', '甲', '丁'])
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    await settle()
    document.removeEventListener('keydown', below)
    expect(below).not.toHaveBeenCalled()
    expect(names(container)).toEqual(['甲', '乙', '丙', '丁'])
    expect(container.querySelector('.dragging')).toBeNull()
    expect(simulation.captures.size).toBe(0)
    // Esc 之后同一指针接着移动、松手：拖动已经结束，不再改顺序、不提交
    fireEvent.pointerMove(module, { pointerId: 9, pointerType: 'mouse', buttons: 1, clientX: 10, clientY: 119 })
    fireEvent.pointerUp(module, { pointerId: 9, pointerType: 'mouse', clientX: 10, clientY: 119 })
    await settle()
    expect(names(container)).toEqual(['甲', '乙', '丙', '丁'])
    expect(submit).not.toHaveBeenCalled()
    // 再拖一次正常提交
    fireEvent.pointerDown(screen.getByRole('button', { name: '移动步骤：甲' }), { pointerId: 9, pointerType: 'mouse', button: 0, buttons: 1, clientX: 10, clientY: 17 })
    fireEvent.pointerMove(module, { pointerId: 9, pointerType: 'mouse', buttons: 1, clientX: 10, clientY: 51 })
    await settle()
    fireEvent.pointerUp(module, { pointerId: 9, pointerType: 'mouse', clientX: 10, clientY: 51 })
    await settle()
    expect(submit).toHaveBeenCalledTimes(1)
    expect(submit.mock.calls[0]![0].steps!.map(s => s.text)).toEqual(['乙', '甲', '丙', '丁'])
  } finally { simulation.restore() }
})

test('F2 不在拖动时 Esc 照常往下传（不吞详情的 Esc）', async () => {
  const { simulation } = dragSetup()
  try {
    const below = vi.fn()
    document.addEventListener('keydown', below)
    fireEvent.keyDown(document.body, { key: 'Escape' })
    document.removeEventListener('keydown', below)
    expect(below).toHaveBeenCalledTimes(1)
  } finally { simulation.restore() }
})

test.each([
  ['下方，离开列表', { clientX: 10, clientY: 5 * 34 + 40 }],
  ['上方', { clientX: 10, clientY: -20 }],
  ['左侧（拖出详情）', { clientX: -200, clientY: 85 }],
  ['右侧', { clientX: 500, clientY: 85 }],
])('F2 拖出步骤列表在%s松手：判为取消，回到原位、不写库', async (_where, at) => {
  const { container, submit, simulation, module } = dragSetup()
  try {
    fireEvent.pointerDown(screen.getByRole('button', { name: '移动步骤：甲' }), { pointerId: 9, pointerType: 'mouse', button: 0, buttons: 1, clientX: 10, clientY: 17 })
    fireEvent.pointerMove(module, { pointerId: 9, pointerType: 'mouse', buttons: 1, clientX: 10, clientY: 119 })
    await settle()
    expect(names(container)).toEqual(['乙', '丙', '丁', '甲'])
    // 指针拖出列表：最后一次预览仍在，但松手不提交
    fireEvent.pointerMove(module, { pointerId: 9, pointerType: 'mouse', buttons: 1, ...at })
    fireEvent.pointerUp(module, { pointerId: 9, pointerType: 'mouse', ...at })
    await settle()
    expect(names(container)).toEqual(['甲', '乙', '丙', '丁'])
    expect(container.querySelector('.dragging')).toBeNull()
    expect(simulation.captures.size).toBe(0)
    expect(submit).not.toHaveBeenCalled()
  } finally { simulation.restore() }
})

test('F2 松在列表内最后一行下方的添加行上：仍在列表区内，照常提交（排到末尾）', async () => {
  const { container, submit, simulation, module } = dragSetup()
  try {
    fireEvent.pointerDown(screen.getByRole('button', { name: '移动步骤：甲' }), { pointerId: 9, pointerType: 'mouse', button: 0, buttons: 1, clientX: 10, clientY: 17 })
    fireEvent.pointerMove(module, { pointerId: 9, pointerType: 'mouse', buttons: 1, clientX: 10, clientY: 119 })
    await settle()
    fireEvent.pointerUp(module, { pointerId: 9, pointerType: 'mouse', clientX: 10, clientY: 4 * 34 + 10 })
    await settle()
    expect(names(container)).toEqual(['乙', '丙', '丁', '甲'])
    expect(submit).toHaveBeenCalledTimes(1)
  } finally { simulation.restore() }
})

/* ── 1.4.4 F2 返工 r1（终验 I1）：长列表超出窗口/被详情滚动区裁掉时，有效松手区 = 列表 ∩ 视口 ∩ 滚动区可见部分 ── */
const forty: Step[] = Array.from({ length: 40 }, (_, i) => ({ id: `L${i}`, text: `长步骤${i}`, done: false }))
/** 40 步长列表：列表顶在 listTop，每行 34；详情滚动区 overflow-y:auto，可见区为 scroll（不传则不设滚动区样式）。 */
function longSetup(listTop: number, scroll?: { top: number; bottom: number }) {
  const simulation = chromiumCapture()
  const mounted = mount({ steps: forty })
  const module = screen.getByRole('region', { name: '步骤' })
  const height = 41 * 34
  vi.spyOn(module, 'getBoundingClientRect').mockReturnValue(
    { left: 0, top: listTop, right: 320, bottom: listTop + height, width: 320, height, x: 0, y: listTop } as DOMRect)
  for (const row of mounted.container.querySelectorAll<HTMLElement>('[data-step-id]')) {
    vi.spyOn(row, 'getBoundingClientRect').mockImplementation(() => {
      const index = [...module.querySelectorAll('[data-step-id]')].indexOf(row)
      return { top: listTop + index * 34, bottom: listTop + (index + 1) * 34, height: 34 } as DOMRect
    })
  }
  if (scroll) {
    const pane = mounted.container.querySelector<HTMLElement>('.detail-scroll')!
    pane.style.overflowY = 'auto'
    vi.spyOn(pane, 'getBoundingClientRect').mockReturnValue(
      { left: 0, top: scroll.top, right: 360, bottom: scroll.bottom, width: 360, height: scroll.bottom - scroll.top, x: 0, y: scroll.top } as DOMRect)
  }
  return { ...mounted, simulation, module }
}
const longNames = (container: HTMLElement) => names(container).slice(0, 14)
const original = forty.slice(0, 14).map(s => s.text)

test('F2 r1 长列表（40 步）比窗口高：拖到窗口下方松手（仍在未裁剪的列表矩形内）判为取消，不写库', async () => {
  const { container, submit, simulation, module } = longSetup(100)
  try {
    expect(100 + 41 * 34).toBeGreaterThan(window.innerHeight + 20)
    fireEvent.pointerDown(screen.getByRole('button', { name: '移动步骤：长步骤0' }), { pointerId: 9, pointerType: 'mouse', button: 0, buttons: 1, clientX: 10, clientY: 117 })
    fireEvent.pointerMove(module, { pointerId: 9, pointerType: 'mouse', buttons: 1, clientX: 10, clientY: 185 })
    await settle()
    expect(names(container)[0]).toBe('长步骤1')
    const below = { clientX: 10, clientY: window.innerHeight + 20 }
    fireEvent.pointerMove(module, { pointerId: 9, pointerType: 'mouse', buttons: 1, ...below })
    fireEvent.pointerUp(module, { pointerId: 9, pointerType: 'mouse', ...below })
    await settle()
    expect(longNames(container)).toEqual(original)
    expect(container.querySelector('.dragging')).toBeNull()
    expect(simulation.captures.size).toBe(0)
    expect(submit).not.toHaveBeenCalled()
  } finally { simulation.restore() }
})

test.each([
  ['滚动区上方被裁掉的部分', 20],
  ['滚动区下方被裁掉的部分（仍在窗口内）', 600],
])('F2 r1 列表被详情滚动区裁掉一部分：在%s松手判为取消，不写库', async (_where, y) => {
  const { container, submit, simulation, module } = longSetup(-300, { top: 40, bottom: 440 })
  try {
    expect(y).toBeLessThan(window.innerHeight)
    // 第 10 步（屏上 40–74）抓起，挪到第 12 步位置
    fireEvent.pointerDown(screen.getByRole('button', { name: '移动步骤：长步骤10' }), { pointerId: 9, pointerType: 'mouse', button: 0, buttons: 1, clientX: 10, clientY: 57 })
    fireEvent.pointerMove(module, { pointerId: 9, pointerType: 'mouse', buttons: 1, clientX: 10, clientY: 125 })
    await settle()
    expect(names(container)[12]).toBe('长步骤10')
    fireEvent.pointerMove(module, { pointerId: 9, pointerType: 'mouse', buttons: 1, clientX: 10, clientY: y })
    fireEvent.pointerUp(module, { pointerId: 9, pointerType: 'mouse', clientX: 10, clientY: y })
    await settle()
    expect(longNames(container)).toEqual(original)
    expect(container.querySelector('.dragging')).toBeNull()
    expect(simulation.captures.size).toBe(0)
    expect(submit).not.toHaveBeenCalled()
  } finally { simulation.restore() }
})

test('F2 r1 列表被详情滚动区裁掉一部分：在可见区内松手照常提交', async () => {
  const { container, submit, simulation, module } = longSetup(-300, { top: 40, bottom: 440 })
  try {
    fireEvent.pointerDown(screen.getByRole('button', { name: '移动步骤：长步骤10' }), { pointerId: 9, pointerType: 'mouse', button: 0, buttons: 1, clientX: 10, clientY: 57 })
    fireEvent.pointerMove(module, { pointerId: 9, pointerType: 'mouse', buttons: 1, clientX: 10, clientY: 125 })
    await settle()
    fireEvent.pointerUp(module, { pointerId: 9, pointerType: 'mouse', clientX: 10, clientY: 125 })
    await settle()
    expect(submit).toHaveBeenCalledTimes(1)
    const saved = submit.mock.calls[0]![0].steps!.map(s => s.text)
    expect(saved.slice(9, 14)).toEqual(['长步骤9', '长步骤11', '长步骤12', '长步骤10', '长步骤13'])
    expect(saved).toHaveLength(40)
    expect(names(container)[12]).toBe('长步骤10')
  } finally { simulation.restore() }
})
