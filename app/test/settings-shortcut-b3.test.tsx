import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { useSettingsShortcut } from '../src/lib/use-settings-shortcut'
import { escDepth, pushEscape } from '../src/lib/esc-stack'

afterEach(() => { cleanup(); expect(escDepth()).toBe(0) })

function Host({ onOpen }: { onOpen: () => void }) {
  useSettingsShortcut(onOpen)
  return <input aria-label="输入中" />
}

describe('b3 Ctrl+, hook（第一段不接 App）', () => {
  test.each(['ctrlKey', 'metaKey'])('%s + 逗号在输入框内也打开并阻止默认行为', modifier => {
    const onOpen = vi.fn()
    const host = render(<Host onOpen={onOpen} />)
    const input = host.getByRole('textbox')
    input.focus()
    expect(fireEvent.keyDown(input, { key: ',', [modifier]: true })).toBe(false)
    expect(onOpen).toHaveBeenCalledOnce()
  })

  test('普通逗号、其他 Ctrl 键不打开也不抢默认行为', () => {
    const onOpen = vi.fn()
    render(<Host onOpen={onOpen} />)
    for (const event of [{ key: ',' }, { key: 'f', ctrlKey: true }, { key: '<', ctrlKey: true }, { key: 'Escape' }]) {
      expect(fireEvent.keyDown(document, event)).toBe(true)
    }
    expect(onOpen).not.toHaveBeenCalled()
  })

  test.each(['菜单', '弹层', '设置对话框'])('%s 已在 Esc 栈中时不响应、不阻止默认行为；关闭后恢复', () => {
    const onOpen = vi.fn()
    render(<Host onOpen={onOpen} />)
    const release = pushEscape(vi.fn())
    try {
      expect(fireEvent.keyDown(document, { key: ',', ctrlKey: true })).toBe(true)
      expect(onOpen).not.toHaveBeenCalled()
    } finally { release() }
    expect(fireEvent.keyDown(document, { key: ',', ctrlKey: true })).toBe(false)
    expect(onOpen).toHaveBeenCalledOnce()
  })

  test('重渲染使用最新回调且不重复监听，卸载后不再响应', () => {
    const oldOpen = vi.fn()
    const newOpen = vi.fn()
    const host = render(<Host onOpen={oldOpen} />)
    host.rerender(<Host onOpen={newOpen} />)
    fireEvent.keyDown(document, { key: ',', ctrlKey: true })
    expect(oldOpen).not.toHaveBeenCalled()
    expect(newOpen).toHaveBeenCalledOnce()
    host.unmount()
    expect(fireEvent.keyDown(document, { key: ',', ctrlKey: true })).toBe(true)
    expect(newOpen).toHaveBeenCalledOnce()
  })
})
