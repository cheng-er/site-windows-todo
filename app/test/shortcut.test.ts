import { describe, expect, test } from 'vitest'
import { comboFromKey } from '../src/lib/shortcut'

describe('录制：按键 → 组合键', () => {
  const k = (code: string, m: Partial<Record<'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey', boolean>>) =>
    comboFromKey({ code, key: '', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...m })
  test('字母、数字、F 键、空格', () => {
    expect(k('KeyN', { ctrlKey: true, shiftKey: true })).toBe('Ctrl+Shift+N')
    expect(k('Digit7', { altKey: true })).toBe('Alt+7')
    expect(k('F9', { ctrlKey: true, altKey: true })).toBe('Ctrl+Alt+F9')
    expect(k('Space', { ctrlKey: true, altKey: true })).toBe('Ctrl+Alt+Space')
  })
  test('code 缺了（系统热键吞掉按下、只放过松开时实测如此）→ 按 key 认', () => {
    expect(k('', { ctrlKey: true, altKey: true, key: 'y' } as never)).toBe('Ctrl+Alt+Y')
    expect(k('', { ctrlKey: true, key: ' ' } as never)).toBe('Ctrl+Space')
    expect(k('', { altKey: true, key: 'F7' } as never)).toBe('Alt+F7')
    expect(k('', { altKey: true, key: 'Alt' } as never)).toBeNull()
  })
  test('只按了修饰键、或别的键 → 还没录完', () => {
    expect(k('ControlLeft', { ctrlKey: true })).toBeNull()
    expect(k('AltLeft', { altKey: true })).toBeNull()
    expect(k('Enter', { ctrlKey: true })).toBeNull()
  })
})
