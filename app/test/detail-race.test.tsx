import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { Item } from '../src/types'
import { DetailPane } from '../src/components/DetailPane'

const baseItem: Item = {
  id: 'race-1',
  type: 'WORK_TASK',
  status: 'OPEN',
  text: '竞态测试',
  businessDate: '2026-08-29',
  createdBy: 'pc',
  createdAtMs: 1,
  updatedAtMs: 1,
  statusUpdatedAtMs: 1,
  photos: [],
  tags: [],
  timeline: [],
  steps: [],
}

/** 1.4.4 B4：状态从摊开的分段改成「点值弹出选择」——先点开状态值，再点选项（只改选择器，时序与断言不变） */
function statusOption(name: string): HTMLElement {
  fireEvent.click(screen.getByRole('button', { name: /^状态：/ }))
  return screen.getByRole('button', { name })
}

function makeItem(over: Partial<Item>): Item {
  return { ...baseItem, ...over } as Item
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('详情完成与状态竞态', () => {
  test('完成后 0ms 点击未处理：只执行状态修改，不执行旧的 toggle', () => {
    vi.useFakeTimers()
    const onToggle = vi.fn()
    const onStatus = vi.fn()
    render(<DetailPane item={makeItem({ status: 'OPEN' })} onPatch={vi.fn()} onToggle={onToggle} onStatus={onStatus} onToggleMyDay={vi.fn()} onDelete={vi.fn()} onOpenPhoto={vi.fn()} onClose={vi.fn()} drafts={new Map()} />)
    const completeBtn = screen.getByRole('button', { name: '标记完成' })
    fireEvent.click(completeBtn)
    expect(completeBtn).toHaveAttribute('data-motion-state', 'complete')
    // 立即点击未处理
    const openBtn = statusOption('未处理')
    fireEvent.click(openBtn)
    // 视觉意图应被同步清理
    expect(completeBtn).toHaveAttribute('data-motion-state', 'idle')
    expect(completeBtn).not.toHaveAttribute('aria-busy')
    // 推进全部定时器
    vi.runAllTimers()
    expect(onToggle).not.toHaveBeenCalled()
    expect(onStatus).toHaveBeenCalledTimes(1)
    expect(onStatus).toHaveBeenCalledWith('OPEN')
  })

  test('完成后 40ms 点击跟进中：只执行状态修改', () => {
    vi.useFakeTimers()
    const onToggle = vi.fn()
    const onStatus = vi.fn()
    render(<DetailPane item={makeItem({ status: 'OPEN' })} onPatch={vi.fn()} onToggle={onToggle} onStatus={onStatus} onToggleMyDay={vi.fn()} onDelete={vi.fn()} onOpenPhoto={vi.fn()} onClose={vi.fn()} drafts={new Map()} />)
    fireEvent.click(screen.getByRole('button', { name: '标记完成' }))
    vi.advanceTimersByTime(40)
    fireEvent.click(statusOption('跟进中'))
    vi.runAllTimers()
    expect(onToggle).not.toHaveBeenCalled()
    expect(onStatus).toHaveBeenCalledWith('FOLLOW_UP')
  })

  test('已闭环事项点击完成后再点已闭环状态：旧 toggle 不得把它重新打开', () => {
    vi.useFakeTimers()
    const onToggle = vi.fn()
    const onStatus = vi.fn()
    // DONE 事项的完成圈是撤销。修复单 6-4：待办的叫法是「完成」（问题才叫「闭环」）
    render(<DetailPane item={makeItem({ status: 'DONE' })} onPatch={vi.fn()} onToggle={onToggle} onStatus={onStatus} onToggleMyDay={vi.fn()} onDelete={vi.fn()} onOpenPhoto={vi.fn()} onClose={vi.fn()} drafts={new Map()} />)
    const reopenBtn = screen.getByRole('button', { name: '撤销完成' })
    fireEvent.click(reopenBtn)
    expect(reopenBtn).toHaveAttribute('data-motion-state', 'reopen')
    fireEvent.click(statusOption('已完成'))
    expect(reopenBtn).toHaveAttribute('data-motion-state', 'idle')
    vi.runAllTimers()
    expect(onToggle).not.toHaveBeenCalled()
    expect(onStatus).toHaveBeenCalledWith('DONE')
  })

  test('没有后续状态操作、组件卸载：140ms 后 toggle 仍执行一次', () => {
    vi.useFakeTimers()
    const onToggle = vi.fn()
    const { unmount } = render(<DetailPane item={makeItem({ status: 'OPEN' })} onPatch={vi.fn()} onToggle={onToggle} onStatus={vi.fn()} onToggleMyDay={vi.fn()} onDelete={vi.fn()} onOpenPhoto={vi.fn()} onClose={vi.fn()} drafts={new Map()} />)
    fireEvent.click(screen.getByRole('button', { name: '标记完成' }))
    unmount()
    vi.advanceTimersByTime(140)
    expect(onToggle).toHaveBeenCalledTimes(1)
  })

  test('双击完成圈：仍只提交一次', () => {
    vi.useFakeTimers()
    const onToggle = vi.fn()
    render(<DetailPane item={makeItem({ status: 'OPEN' })} onPatch={vi.fn()} onToggle={onToggle} onStatus={vi.fn()} onToggleMyDay={vi.fn()} onDelete={vi.fn()} onOpenPhoto={vi.fn()} onClose={vi.fn()} drafts={new Map()} />)
    const btn = screen.getByRole('button', { name: '标记完成' })
    fireEvent.click(btn)
    fireEvent.click(btn)
    vi.runAllTimers()
    expect(onToggle).toHaveBeenCalledTimes(1)
  })

  test('reduced-motion：完成立即提交，随后状态操作按真实点击顺序获胜', () => {
    vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: true }))
    const onToggle = vi.fn()
    const onStatus = vi.fn()
    render(<DetailPane item={makeItem({ status: 'OPEN' })} onPatch={vi.fn()} onToggle={onToggle} onStatus={onStatus} onToggleMyDay={vi.fn()} onDelete={vi.fn()} onOpenPhoto={vi.fn()} onClose={vi.fn()} drafts={new Map()} />)
    fireEvent.click(screen.getByRole('button', { name: '标记完成' }))
    expect(onToggle).toHaveBeenCalledTimes(1)
    fireEvent.click(statusOption('跟进中'))
    expect(onStatus).toHaveBeenCalledWith('FOLLOW_UP')
    // 两个都调用，顺序为 toggle 在前、status 在后，最终应为跟进中
    expect(onToggle).toHaveBeenCalledTimes(1)
    expect(onStatus).toHaveBeenCalledTimes(1)
  })

  test('140ms 已过后再点击状态：完成已提交，状态仍按顺序成为最终状态', () => {
    vi.useFakeTimers()
    const onToggle = vi.fn()
    const onStatus = vi.fn()
    render(<DetailPane item={makeItem({ status: 'OPEN' })} onPatch={vi.fn()} onToggle={onToggle} onStatus={onStatus} onToggleMyDay={vi.fn()} onDelete={vi.fn()} onOpenPhoto={vi.fn()} onClose={vi.fn()} drafts={new Map()} />)
    fireEvent.click(screen.getByRole('button', { name: '标记完成' }))
    vi.advanceTimersByTime(140)
    expect(onToggle).toHaveBeenCalledTimes(1)
    fireEvent.click(statusOption('跟进中'))
    vi.runAllTimers()
    expect(onStatus).toHaveBeenCalledWith('FOLLOW_UP')
    expect(onToggle).toHaveBeenCalledTimes(1)
  })
})
