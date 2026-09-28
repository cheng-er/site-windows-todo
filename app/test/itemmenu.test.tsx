/* 事项右键菜单 —— M5
 *
 * 盯住的是「层与退路」：
 *   · 菜单出来焦点进菜单，关掉焦点还给触发行（键盘用户不被扔回 body）
 *   · Esc 走共享栈只关最顶层——菜单上再开确认框时一次 Esc 不该两层全灭
 *   · 禁用项不可点但要能看见为什么
 */
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, test, vi } from 'vitest'
import { ItemMenu, SEP, type MenuAction } from '../src/components/ItemMenu'
import { pushEscape } from '../src/lib/esc-stack'

const act = (key: string, label: string, run = vi.fn(), extra: Partial<MenuAction> = {}): MenuAction =>
  ({ key, label, run, ...extra })

describe('ItemMenu', () => {
  test('点开动作：先关菜单再执行', () => {
    const onClose = vi.fn()
    const run = vi.fn()
    render(<ItemMenu x={100} y={100} onClose={onClose}
      actions={[act('a', '标记完成', run)]} />)
    fireEvent.click(screen.getByRole('menuitem', { name: '标记完成' }))
    expect(onClose).toHaveBeenCalled()
    expect(run).toHaveBeenCalled()
  })

  test('打开后焦点落在第一个可用项上', () => {
    render(<ItemMenu x={100} y={100} onClose={vi.fn()}
      actions={[act('x', '不可用', vi.fn(), { disabled: true, disabledHint: '记录不参与闭环' }),
                act('y', '可用')]} />)
    const enabled = screen.getByRole('menuitem', { name: '可用' })
    expect(document.activeElement).toBe(enabled)
  })

  test('禁用项不执行，禁用原因进 title', () => {
    const run = vi.fn()
    render(<ItemMenu x={100} y={100} onClose={vi.fn()}
      actions={[act('x', '标记完成', run, { disabled: true, disabledHint: '记录不参与闭环' })]} />)
    const item = screen.getByRole('menuitem', { name: '标记完成' })
    expect(item).toBeDisabled()
    expect(item).toHaveAttribute('title', '记录不参与闭环')
    fireEvent.click(item)
    expect(run).not.toHaveBeenCalled()
  })

  test('分隔符渲染成线，不进 menuitem 序列', () => {
    render(<ItemMenu x={100} y={100} onClose={vi.fn()}
      actions={[act('a', '一'), SEP, act('b', '二')]} />)
    expect(screen.getAllByRole('menuitem').length).toBe(2)
  })

  test('Esc 关菜单；两层弹层时只关最顶一层', () => {
    const onClose = vi.fn()
    render(<ItemMenu x={100} y={100} onClose={onClose}
      actions={[act('a', '一')]} />)

    /* 模拟菜单里又弹出一层（比如确认框）——往共享栈再压一层 */
    const inner = vi.fn()
    const pop = pushEscape(inner)
    try {
      fireEvent.keyDown(document.body, { key: 'Escape' })
      expect(inner).toHaveBeenCalledTimes(1)
      expect(onClose).not.toHaveBeenCalled()   // 下层没吃到
    } finally { pop() }

    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  test('卸载后焦点还给触发元素', () => {
    const opener = document.createElement('button')
    document.body.appendChild(opener)
    opener.focus()

    const { unmount } = render(<ItemMenu x={100} y={100} onClose={vi.fn()}
      actions={[act('a', '一')]} />)
    expect(document.activeElement).not.toBe(opener)
    unmount()
    expect(document.activeElement).toBe(opener)
    opener.remove()
  })

  test('贴屏幕边缘打开时夹回视口内', () => {
    render(<ItemMenu x={99999} y={99999} onClose={vi.fn()}
      actions={[act('a', '一')]} />)
    const menu = screen.getByRole('menu')
    const left = parseInt(menu.style.left, 10)
    const top = parseInt(menu.style.top, 10)
    expect(left).toBeLessThan(99999)
    expect(top).toBeLessThan(99999)
    expect(left).toBeGreaterThanOrEqual(8)
    expect(top).toBeGreaterThanOrEqual(8)
  })
})
