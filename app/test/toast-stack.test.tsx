import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { ToastStack } from '../src/components/ToastStack'
import { cssSource, injectAppCss } from './css-cascade'
import { intersects, mockToastGeometry, rectangle } from './toast-geometry'

let removeCss: () => void
beforeEach(() => { removeCss = injectAppCss() })
afterEach(() => { cleanup(); removeCss(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
const view = (count = 1, { add = true, bar = false, drawer = false, overlay = false } = {}) => <div className="app">
  <div className="mainwrap"><div className="sheet"><div className="row">最后一行</div>{add && <div className="newl">添加待办</div>}</div></div>
  {bar && <div className="bbar">多选底栏</div>}
  {drawer && <aside className="detail-host drawer">详情</aside>}
  {overlay && <div className="popover" role="dialog">弹层</div>}
  <ToastStack>{Array.from({ length: count }, (_, n) => <div className="toast" key={n}>已完成 {n}<button>撤销</button></div>)}</ToastStack>
</div>
const stack = () => document.querySelector<HTMLElement>('.toast-stack')!
const rect = () => stack().getBoundingClientRect()

test('R2: 滚动与 resize 重测实际添加框上沿，多条增加/减少都不覆盖添加框', async () => {
  const layout = mockToastGeometry(), h = render(view())
  expect(intersects(rect(), layout.add)).toBe(false)
  expect(rect().bottom).toBe(536)
  layout.add = rectangle(260, 600, 712, 40)
  fireEvent.scroll(document.querySelector('.mainwrap')!)
  await waitFor(() => expect(rect().bottom).toBe(592))
  expect(intersects(rect(), layout.add)).toBe(false)
  layout.add = rectangle(260, 544, 712, 40)
  fireEvent(window, new Event('resize'))
  await waitFor(() => expect(rect().bottom).toBe(536))
  h.rerender(view(3))
  expect(rect().height).toBe(136)
  expect(intersects(rect(), layout.add)).toBe(false)
  const add = document.querySelector<HTMLElement>('.newl')!
  expect(parseFloat(add.style.getPropertyValue('--toast-clearance'))).toBeGreaterThanOrEqual(rect().height + 8)
  h.rerender(view(1))
  expect(rect().height).toBe(40)
  expect(rect().bottom).toBe(536)
  h.rerender(view(0))
  expect(add.style.getPropertyValue('--toast-clearance')).toBe('')
})

test('R2: 宽窗右侧放实际宽度；AI 变宽/变高由 ResizeObserver 触发重新定位', async () => {
  const layout = mockToastGeometry()
  vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(1440)
  vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(900)
  layout.main = rectangle(208, 48, 1232, 852)
  layout.sheet = rectangle(444, 48, 760, 796)
  layout.add = rectangle(464, 804, 720, 40)
  layout.toastWidth = 180
  let resized!: ResizeObserverCallback
  const disconnect = vi.fn()
  vi.stubGlobal('ResizeObserver', class {
    constructor(cb: ResizeObserverCallback) { resized = cb }
    observe() {} unobserve() {} disconnect = disconnect
  })
  const h = render(view(2))
  expect(stack().style.alignItems).toBe('flex-end')
  expect(rect().right).toBe(1424)
  expect(rect().bottom).toBe(884)
  expect(intersects(rect(), layout.sheet)).toBe(false)
  layout.toastWidth = 400; layout.toastHeight = 66
  act(() => resized([], {} as ResizeObserver))
  await waitFor(() => expect(rect().bottom).toBe(796))
  expect(stack().style.alignItems).toBe('center')
  expect(intersects(rect(), layout.add)).toBe(false)
  h.unmount()
  expect(disconnect).toHaveBeenCalled()
})

test('R2: 多选底栏、详情抽屉与弹层打开/关闭由 DOM 变化重算，矩形始终避让', async () => {
  const layout = mockToastGeometry()
  layout.bar = rectangle(300, 510, 632, 110)
  render(view(2, { bar: true, drawer: true, overlay: true }))
  for (const r of [layout.bar, layout.detail, layout.overlay, layout.add]) expect(intersects(rect(), r)).toBe(false)
  document.querySelector('.detail-host')!.remove()
  document.querySelector('.popover')!.remove()
  document.querySelector('.bbar')!.remove()
  await waitFor(() => expect(rect().bottom).toBe(layout.add.top - 8))
  expect(intersects(rect(), layout.add)).toBe(false)
})

test('R2: 没有添加框或添加框滚出主区时退回底 20px，不沿用旧坐标', async () => {
  const layout = mockToastGeometry(), h = render(view())
  layout.add = rectangle(260, 720, 712, 40)
  fireEvent.scroll(document.querySelector('.mainwrap')!)
  await waitFor(() => expect(rect().bottom).toBe(620))
  h.rerender(view(1, { add: false }))
  expect(rect().bottom).toBe(620)
  expect(rect().left + rect().width / 2).toBe(616)
})

test('R2: 弹层占满主区时不覆盖；关闭后提示恢复，按钮仍可用', async () => {
  const layout = mockToastGeometry()
  layout.overlay = layout.main
  const h = render(view(1, { overlay: true }))
  expect(stack().style.visibility).toBe('hidden')
  h.rerender(view())
  expect(stack().style.visibility).toBe('visible')
  expect(screen.getByRole('button', { name: '撤销' })).toBeVisible()
  expect(intersects(rect(), layout.add)).toBe(false)
})

test('R2: 定位不加位移动画；既有 toast-in 与 reduced-motion 规则保留', () => {
  mockToastGeometry()
  render(view())
  expect(stack().style.transition).toBe('')
  expect(stack().style.animation).toBe('')
  expect(cssSource('app.css')).toContain('@keyframes toast-in { from { opacity: 0; transform: translateY(8px) } to { opacity: 1; transform: none } }')
  expect(cssSource('v3.css')).toMatch(/@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.toast[^{]*\{ animation: none; \}/)
})
