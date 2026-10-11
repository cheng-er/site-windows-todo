import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { BatchBar } from '../src/components/BatchBar'
import { ItemMenu, SEP } from '../src/components/ItemMenu'

const rect = (left: number, top: number, width: number, height: number): DOMRect =>
  ({ left, top, width, height, right: left + width, bottom: top + height,
    x: left, y: top, toJSON: () => ({}) }) as DOMRect

let triggerRect: DOMRect
beforeEach(() => {
  triggerRect = rect(600, 590, 34, 34)
  vi.stubGlobal('innerWidth', 1024)
  vi.stubGlobal('innerHeight', 640)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.classList.contains('mainwrap')) return rect(304, 72, 720, 568)
    if (this.classList.contains('sheet')) return rect(332, 100, 620, 600)
    if (this.matches('.bbar button')) return triggerRect
    return rect(0, 0, 0, 0)
  })
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('ctx-menu') ? 190 : this.classList.contains('mainwrap') ? 720 : 500
  })
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('mainwrap') ? 710 : 500
  })
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('ctx-menu') ? 110 : 34
  })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

function batch() {
  const onStatus = vi.fn(), onPriority = vi.fn()
  render(<div className="mainwrap"><div className="sheet">
    <BatchBar count={2} allDone={false} kinds={{ task: 1, issue: 1 }}
      onStatus={onStatus} onPriority={onPriority} onMyDay={vi.fn()} onDelete={vi.fn()}
      onClear={vi.fn()} onSaveTemplate={vi.fn()} />
  </div></div>)
  const open = (name: string) => {
    const trigger = screen.getByRole('button', { name })
    trigger.focus()
    fireEvent.click(trigger)
    return trigger
  }
  return { open, onStatus, onPriority }
}

describe('F1-M 返工 r3：批量菜单在可见主区内，鼠标与键盘可操作', () => {
  test('B4 r1：普通锚点菜单从按钮下沿展开，不覆盖头部触发按钮', () => {
    const anchor = document.createElement('button')
    document.body.appendChild(anchor)
    vi.spyOn(anchor, 'getBoundingClientRect').mockReturnValue(rect(600, 10, 34, 34))
    const view = render(<ItemMenu x={600} y={44} anchor={anchor} onClose={vi.fn()}
      actions={[{ key: 'open', label: '查看详情', run: vi.fn() }]} />)
    expect(parseFloat(screen.getByRole('menu').style.top)).toBe(50)
    view.unmount()
    anchor.remove()
  })

  test('菜单可见后才收焦点，避免浏览器拒绝聚焦隐藏元素', () => {
    const nativeFocus = HTMLElement.prototype.focus
    vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement) {
      if (this.closest<HTMLElement>('.ctx-menu')?.style.visibility !== 'hidden') nativeFocus.call(this)
    })
    batch().open('优先级')
    expect(screen.getByRole('menuitem', { name: '高' })).toHaveFocus()
  })

  test.each(['优先级', '改状态'])('%s 的菜单与遮罩脱离带 transform 的浮条，向上弹', name => {
    const { open } = batch()
    open(name)
    const menu = screen.getByRole('menu')
    expect(menu.parentElement).toBe(document.body)
    expect(document.querySelector('.ctx-backdrop')?.parentElement).toBe(document.body)
    expect(menu.closest('.bbar')).toBeNull()
    expect(menu.style.top).toBe('474px')
    expect(Number.parseFloat(menu.style.top) + menu.offsetHeight).toBe(triggerRect.top - 6)
  })

  test.each([[270, 312], [1000, 816]])('触发按钮 x=%s 时夹在主区左右边界内（扣除滚动条）', (x, left) => {
    triggerRect = rect(x, 590, 34, 34)
    batch().open('优先级')
    const menu = screen.getByRole('menu')
    expect(menu.style.left).toBe(`${left}px`)
    expect(left).toBeGreaterThanOrEqual(304 + 8)
    expect(left + menu.offsetWidth).toBeLessThanOrEqual(1024 - 10 - 8)
  })

  test('窗口/栏位置变化后重新锚定，保留菜单焦点，Esc 归还原按钮', () => {
    const trigger = batch().open('优先级')
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
    const focused = screen.getByRole('menuitem', { name: '普通' })
    expect(focused).toHaveFocus()
    triggerRect = rect(980, 520, 34, 34)
    act(() => { window.dispatchEvent(new Event('resize')) })
    const menu = screen.getByRole('menu')
    expect(menu.style.left).toBe('816px')
    expect(menu.style.top).toBe('404px')
    expect(focused).toHaveFocus()
    fireEvent.keyDown(focused, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(trigger).toHaveFocus()
  })

  test.each([
    ['优先级', '高', '普通', 'high', undefined],
    ['改状态', '改成跟进中', '改回未处理', 'FOLLOW_UP', 'OPEN'],
  ] as const)('%s 支持方向键、循环 Tab/Shift+Tab 和 Enter 选择后归还焦点', (name, first, second, firstValue, secondValue) => {
    const { open, onStatus, onPriority } = batch()
    const callback = name === '优先级' ? onPriority : onStatus
    const trigger = open(name)
    expect(screen.getByRole('menuitem', { name: first })).toHaveFocus()
    fireEvent.keyDown(document.activeElement!, { key: 'Tab' })
    expect(screen.getByRole('menuitem', { name: second })).toHaveFocus()
    fireEvent.keyDown(document.activeElement!, { key: 'Tab' })
    expect(screen.getByRole('menuitem', { name: first })).toHaveFocus()
    fireEvent.keyDown(document.activeElement!, { key: 'Tab', shiftKey: true })
    expect(screen.getByRole('menuitem', { name: second })).toHaveFocus()
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' })
    expect(screen.getByRole('menuitem', { name: first })).toHaveFocus()
    fireEvent.keyDown(document.activeElement!, { key: 'Enter' })
    expect(callback).toHaveBeenLastCalledWith(firstValue)
    expect(callback).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('menu')).toBeNull()
    expect(trigger).toHaveFocus()
    open(name)
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
    fireEvent.keyDown(document.activeElement!, { key: 'Enter' })
    expect(callback).toHaveBeenLastCalledWith(secondValue)
    expect(callback).toHaveBeenCalledTimes(2)
    expect(trigger).toHaveFocus()
  })

  test.each(['优先级', '改状态'])('%s 点遮罩关闭并归还触发按钮焦点', name => {
    const { open, onStatus, onPriority } = batch()
    const trigger = open(name)
    fireEvent.click(document.querySelector('.ctx-backdrop')!)
    expect(screen.queryByRole('menu')).toBeNull()
    expect(trigger).toHaveFocus()
    expect(onStatus).not.toHaveBeenCalled()
    expect(onPriority).not.toHaveBeenCalled()
  })
})

describe('公共 ItemMenu 的既有右键操作', () => {
  /* I2：点状锚点也走统一规则——光标下方只剩 2px 时向上翻，底边贴光标点。
   * 旧行为是硬钳在视口底（top=522，菜单盖住光标）。 */
  test('光标坐标下方放不下时向上翻开，仍在视口内', () => {
    render(<ItemMenu x={1000} y={630} onClose={vi.fn()} actions={[{ key: 'a', label: '操作', run: vi.fn() }]} />)
    const menu = screen.getByRole('menu')
    expect(menu.style.left).toBe('826px')
    expect(menu.style.top).toBe('520px')
  })

  test('光标坐标在视口外时先钳回界内再定位，整个外框都在视口内', () => {
    render(<ItemMenu x={99999} y={99999} onClose={vi.fn()} actions={[{ key: 'a', label: '操作', run: vi.fn() }]} />)
    const menu = screen.getByRole('menu')
    const top = parseInt(menu.style.top, 10)
    const left = parseInt(menu.style.left, 10)
    expect(top).toBeLessThan(99999)
    expect(left).toBeLessThan(99999)
    /* 完整外框四边都收进视口（含 8px 边距）：不光左上，右下也一样 */
    expect(top).toBeGreaterThanOrEqual(8)
    expect(left).toBeGreaterThanOrEqual(8)
    expect(top + menu.offsetHeight).toBeLessThanOrEqual(window.innerHeight - 8)
    expect(left + menu.offsetWidth).toBeLessThanOrEqual(window.innerWidth - 8)
  })

  test('键盘导航跳过禁用项/分隔符；关闭后回到触发行', () => {
    const run = vi.fn()
    function Host() {
      const [open, setOpen] = useState(false)
      return <><button onClick={() => setOpen(true)}>触发行</button>{open &&
        <ItemMenu x={100} y={100} onClose={() => setOpen(false)} actions={[
          { key: 'a', label: '一', run }, SEP,
          { key: 'disabled', label: '不可用', disabled: true, run },
          { key: 'b', label: '二', run },
        ]} />}</>
    }
    render(<Host />)
    const trigger = screen.getByRole('button', { name: '触发行' })
    trigger.focus(); fireEvent.click(trigger)
    fireEvent.keyDown(document.activeElement!, { key: 'Tab', shiftKey: true })
    expect(screen.getByRole('menuitem', { name: '二' })).toHaveFocus()
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
    expect(screen.getByRole('menuitem', { name: '一' })).toHaveFocus()
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(trigger).toHaveFocus()
    expect(run).not.toHaveBeenCalled()
  })
})
