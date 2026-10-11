import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { Item } from '../src/types'
import { ItemRow } from '../src/components/ItemRow'
import { CompletionButton } from '../src/components/CompletionButton'

const task: Item = {
  id: 'motion-task',
  type: 'WORK_TASK',
  status: 'OPEN',
  text: '验证完成动效',
  businessDate: '2026-08-29',
  createdBy: 'pc',
  createdAtMs: 1,
  updatedAtMs: 1,
  statusUpdatedAtMs: 1,
  photos: [],
  tags: [],
  timeline: [],
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('主列表动效', () => {
  test('完成圈先展示 120ms 确认（1.4.4 --motion-fast），再调用原有写动作', () => {
    vi.useFakeTimers()
    const onToggle = vi.fn()
    render(<CompletionButton done={false} onToggle={onToggle} />)

    const button = screen.getByRole('button', { name: '标记完成' })
    fireEvent.click(button)
    expect(button).toHaveAttribute('data-motion-state', 'complete')
    expect(onToggle).not.toHaveBeenCalled()

    vi.advanceTimersByTime(119)
    expect(onToggle).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(onToggle).toHaveBeenCalledTimes(1)
  })

  test('减少动态时不增加行为延迟', () => {
    vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: true }))
    const onToggle = vi.fn()
    render(<CompletionButton done={false} onToggle={onToggle} />)
    fireEvent.click(screen.getByRole('button', { name: '标记完成' }))
    expect(onToggle).toHaveBeenCalledTimes(1)
  })

  test('反馈期间切走页面也不能吞掉已经点下的完成动作', () => {
    vi.useFakeTimers()
    const onToggle = vi.fn()
    const { unmount } = render(<CompletionButton done={false} onToggle={onToggle} />)
    fireEvent.click(screen.getByRole('button', { name: '标记完成' }))
    unmount()
    vi.advanceTimersByTime(120)
    expect(onToggle).toHaveBeenCalledTimes(1)
  })

  test('列表行带稳定 id，供同视图 FLIP 对位', () => {
    const { container } = render(
      <ItemRow
        item={task}
        view="WORK_TASK"
        selected={false}
        pending={false}
        selecting={false}
        checked={false}
        onSelect={vi.fn()}
        onToggle={vi.fn()}
        onCheck={vi.fn()}
        onOpenPhoto={vi.fn()}
      />,
    )
    expect(container.querySelector('.row')).toHaveAttribute('data-item-id', task.id)
  })
})
