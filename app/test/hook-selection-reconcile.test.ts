/* 整理批 T2-1：useSelectionReconcile（选中与结果集对账 + 替代焦点，从 App 搬出）。
 * 主路径：还在范围里保留、流出范围关掉、加载中/搜索未追平不结算、切到不带详情的页直接关、
 * 通知定位落空提示一句；以及「替代焦点 effect 在对账 effect 之前」这条声明顺序。
 * 不涉及时间：requestAnimationFrame 换成同步执行。 */
import { act, renderHook } from '@testing-library/react'
import { useRef, useState } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { useSelectionReconcile } from '../src/hooks/useSelectionReconcile'
import type { Page } from '../src/lib/nav'

interface Props { page: Page; loading: boolean; query: string; deferredQuery: string; scope: { id: string }[] }
const base: Props = { page: 'all', loading: false, query: '', deferredQuery: '', scope: [{ id: 'a' }, { id: 'b' }] }

let toast: ReturnType<typeof vi.fn>
let refocus: ReturnType<typeof vi.fn>

beforeEach(() => {
  toast = vi.fn()
  refocus = vi.fn()
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => { cb(0); return 0 })
  ;(document.activeElement as HTMLElement | null)?.blur()
})
afterEach(() => { vi.restoreAllMocks() })

function setup(initial: string | null, props: Props = base) {
  return renderHook((p: Props) => {
    const [selectedId, setSelectedId] = useState<string | null>(initial)
    const noticeId = useRef<string | null>(null)
    useSelectionReconcile({ ...p, selectedId, setSelectedId, noticeId, toast, refocus })
    return { selectedId, setSelectedId, noticeId }
  }, { initialProps: props })
}

describe('useSelectionReconcile', () => {
  test('选中项还在范围里就保留；流出范围就关掉，焦点丢了落回原行', () => {
    const { result, rerender } = setup('a')
    expect(result.current.selectedId).toBe('a')
    rerender({ ...base, scope: [{ id: 'a' }] })
    expect(result.current.selectedId).toBe('a')
    rerender({ ...base, scope: [{ id: 'b' }] })
    expect(result.current.selectedId).toBeNull()
    expect(refocus).toHaveBeenCalledTimes(1)
    expect(refocus).toHaveBeenCalledWith('a')
    expect(toast).not.toHaveBeenCalled()
  })

  test('加载中、搜索还没追平：不结算', () => {
    const { result, rerender } = setup('a')
    rerender({ ...base, loading: true, scope: [] })
    expect(result.current.selectedId).toBe('a')
    rerender({ ...base, query: 'x', deferredQuery: '', scope: [] })
    expect(result.current.selectedId).toBe('a')
    rerender({ ...base, query: 'x', deferredQuery: 'x', scope: [] })
    expect(result.current.selectedId).toBeNull()
  })

  test('切到不带详情的页面：直接关，不记替代焦点', () => {
    const { result, rerender } = setup('a')
    rerender({ ...base, page: 'stats' })
    expect(result.current.selectedId).toBeNull()
    expect(refocus).not.toHaveBeenCalled()
  })

  test('焦点还在可用控件上：对账关掉后不抢焦点', () => {
    const input = document.createElement('input')
    document.body.appendChild(input)
    input.focus()
    const { result, rerender } = setup('a')
    rerender({ ...base, scope: [] })
    expect(result.current.selectedId).toBeNull()
    expect(refocus).not.toHaveBeenCalled()
    input.remove()
  })

  test('通知定位落空：提示一句并清掉 noticeId；替代焦点在对账之前声明，id 不被同一次提交吃掉', () => {
    const { result } = setup(null)
    /* 通知定位：同一次提交里选中变成目标；目标不在范围 → 对账记下 id 并关掉，
     * 下一次提交（selectedId 变 null）里替代焦点 effect 才接手。顺序反了 refocus 不会被调用。 */
    act(() => {
      result.current.noticeId.current = 'gone'
      result.current.setSelectedId('gone')
    })
    expect(result.current.selectedId).toBeNull()
    expect(toast).toHaveBeenCalledTimes(1)
    expect(toast).toHaveBeenCalledWith('这条事项已不在列表中（可能已删除）')
    expect(result.current.noticeId.current).toBeNull()
    expect(refocus).toHaveBeenCalledWith('gone')
  })
})
