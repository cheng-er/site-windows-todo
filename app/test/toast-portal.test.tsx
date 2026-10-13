import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { ItemMenu } from '../src/components/ItemMenu'
import { ToastStack } from '../src/components/ToastStack'
import { injectAppCss } from './css-cascade'
import { intersects, mockToastGeometry, rectangle } from './toast-geometry'

let removeCss: () => void
beforeEach(() => { vi.useFakeTimers(); removeCss = injectAppCss() })
afterEach(() => { cleanup(); removeCss(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers() })
const settle = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(64) }) }
const stack = () => document.querySelector<HTMLElement>('.toast-stack')!
const toastRect = () => stack().getBoundingClientRect()
const menu = () => screen.getByRole('menu')

// 只替身 jsdom 缺失的尺寸；菜单位置来自真实 ItemMenu 写入的 style。
function geometry(width = 1024, height = 640) {
  const layout = mockToastGeometry()
  vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(width)
  vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(height)
  if (width === 1440) {
    layout.main = rectangle(208, 48, 1232, 852)
    layout.sheet = rectangle(444, 48, 760, 796)
    layout.add = rectangle(464, 804, 720, 40)
    layout.toastWidth = 180
  }
  const size = { width: 200, height: 257 }
  const measured = vi.mocked(HTMLElement.prototype.getBoundingClientRect).getMockImplementation()!
  vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(function (this: HTMLElement) {
    if (this.matches('.ctx-menu')) return rectangle(parseFloat(this.style.left), parseFloat(this.style.top),
      Math.min(size.width, parseFloat(this.style.maxWidth) || Infinity),
      Math.min(size.height, parseFloat(this.style.maxHeight) || Infinity))
    if (this.closest('[data-other-app]')) return rectangle(0, 80, 100, 40)
    return measured.call(this)
  })
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.matches('.ctx-menu') ? size.width : 0
  })
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.matches('.ctx-menu') ? size.height : 0
  })
  return { layout, size }
}

function MenuControl({ run }: { run: () => void }) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null)
  const overToast = () => { const r = toastRect(); setAt({ x: r.left, y: (r.top + r.bottom) / 2 }) }
  return <>
    <button onClick={overToast}>打开或移动菜单</button>
    <button onClick={() => setAt({ x: 8, y: 8 })}>菜单移到左上角</button>
    {at && <ItemMenu {...at} actions={[{ key: 'delete', label: '删除…', run }]} onClose={() => setAt(null)} />}
  </>
}

const view = (run = () => {}, count = 1) => <div className="app">
  <div className="mainwrap"><div className="sheet"><div className="newl">添加待办</div></div></div>
  <MenuControl run={run} />
  <ToastStack>{count > 0 && <div className="toast">已完成<button>撤销</button></div>}</ToastStack>
</div>

test.each([[1440, 900], [1024, 640]])('R2-1: %i×%i 真实 body portal 打开、移动时避让，关闭后回原位且菜单操作可用', async (width, height) => {
  geometry(width, height)
  const run = vi.fn()
  render(view(run))
  await settle()
  const original = toastRect()
  fireEvent.click(screen.getByRole('button', { name: '打开或移动菜单' }))
  await settle()
  const portal = menu(), opened = portal.getBoundingClientRect()
  expect(portal.parentElement).toBe(document.body)
  expect(portal.closest('.app')).toBeNull()
  expect(intersects(original, opened)).toBe(true)
  expect(stack()).toBeVisible()
  expect(intersects(toastRect(), opened)).toBe(false)

  const avoided = toastRect()
  fireEvent.click(screen.getByRole('button', { name: '打开或移动菜单' }))
  await settle()
  expect(menu()).toBe(portal)
  expect(intersects(avoided, menu().getBoundingClientRect())).toBe(true)
  expect(stack()).toBeVisible()
  expect(intersects(toastRect(), menu().getBoundingClientRect())).toBe(false)

  fireEvent.click(screen.getByRole('menuitem', { name: '删除…' }))
  await settle()
  expect(run).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('menu')).toBeNull()
  expect(toastRect()).toEqual(original)
})

test('R2-1: body portal 占满可用空间时隐藏，移动腾出空间后恢复', async () => {
  const { size } = geometry()
  render(view())
  await settle()
  const original = toastRect()
  size.width = 1024; size.height = 640
  fireEvent.click(screen.getByRole('button', { name: '菜单移到左上角' }))
  await settle()
  expect(menu().parentElement).toBe(document.body)
  expect(stack().style.visibility).toBe('hidden')
  size.width = 200; size.height = 257
  // 实际菜单位置改变触发 body 下的 style mutation，不重渲染 ToastStack。
  fireEvent.click(screen.getByRole('button', { name: '打开或移动菜单' }))
  await settle()
  expect(stack()).toBeVisible()
  expect(intersects(toastRect(), menu().getBoundingClientRect())).toBe(false)
  fireEvent.click(screen.getByRole('menuitem', { name: '删除…' }))
  await settle()
  expect(toastRect()).toEqual(original)
})

test('R2-1: body 范围监听不因提示自身变化循环测量，空栈不测量布局', async () => {
  geometry()
  const h = render(view())
  await settle()
  const measured = vi.mocked(HTMLElement.prototype.getBoundingClientRect)
  measured.mockClear()
  stack().style.opacity = '0.9'
  stack().firstElementChild!.setAttribute('class', 'toast changed')
  fireEvent.animationEnd(stack().firstElementChild!)
  fireEvent.transitionEnd(stack())
  await settle()
  expect(measured).not.toHaveBeenCalled()

  fireEvent.click(screen.getByRole('button', { name: '打开或移动菜单' }))
  await settle()
  expect(measured).toHaveBeenCalled()
  measured.mockClear()
  await settle()
  expect(measured).not.toHaveBeenCalled()

  h.rerender(view(undefined, 0))
  await settle()
  measured.mockClear()
  const frame = vi.spyOn(window, 'requestAnimationFrame')
  menu().style.left = '20px'
  fireEvent.resize(window)
  fireEvent.scroll(document)
  await settle()
  expect(measured).not.toHaveBeenCalled()
  expect(frame).not.toHaveBeenCalled()
})

test('R2-1: 扩大障碍物范围后主区、内容列和添加框仍取最近的 app', async () => {
  const { layout } = geometry()
  render(<><div className="app" data-other-app><div className="mainwrap"><div className="sheet"><div className="newl" /></div></div></div>{view()}</>)
  await settle()
  expect(stack()).toBeVisible()
  expect(toastRect().bottom).toBe(layout.add.top - 8)
  expect(toastRect().left + toastRect().width / 2).toBe((layout.main.left + layout.main.right) / 2)
})
