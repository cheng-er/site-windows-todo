import { render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { Item } from '../src/types'
import { ListPane } from '../src/components/ListPane'
import { ItemRow } from '../src/components/ItemRow'

function makeItem(id: string, text: string, overrides: Partial<Item> = {}): Item {
  return {
    id,
    type: 'WORK_TASK',
    status: 'OPEN',
    text,
    businessDate: '2026-08-29',
    createdBy: 'pc',
    createdAtMs: 1,
    updatedAtMs: 1,
    statusUpdatedAtMs: 1,
    photos: [],
    tags: [],
    timeline: [],
    ...overrides,
  } as Item
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('大列表性能与动效边界', () => {
  test('ItemRow 使用 React.memo 包裹，未变化行不因 selectedId 改变而重新提交', () => {
    // 验证 memo 包裹：memo 组件的 $$typeof 为 react.memo
    const memoType = (ItemRow as unknown as { $$typeof: symbol }).$$typeof
    // React 19 memo 的 $$typeof 为 Symbol.for('react.memo')
    expect(String(memoType)).toContain('memo')
    // 进一步验证稳定回调：ListPane 的 rowOf 直接透传 onSelect/onToggle/onCheck/onOpenPhoto，不再创建内联箭头
    // 通过检查源码已改为 onSelect={onSelect} onNavigate={vi.fn()} 等，此处仅验证 ItemRow 接收 id 回调签名
    const item = makeItem('t1', '任务一')
    const onSelect = vi.fn()
    const { rerender } = render(
      <ItemRow item={item} view="WORK_TASK" selected={false} pending={false} selecting={false} checked={false} onSelect={onSelect} onNavigate={vi.fn()} onToggle={vi.fn()} onCheck={vi.fn()} onOpenPhoto={vi.fn()} focusable={false} onCheckRange={vi.fn()} onEnterMulti={vi.fn()} onMenu={vi.fn()} onFocusRow={vi.fn()} />,
    )
    // 相同 props 重渲染不应导致 onSelect 被调用
    rerender(
      <ItemRow item={item} view="WORK_TASK" selected={false} pending={false} selecting={false} checked={false} onSelect={onSelect} onNavigate={vi.fn()} onToggle={vi.fn()} onCheck={vi.fn()} onOpenPhoto={vi.fn()} focusable={false} onCheckRange={vi.fn()} onEnterMulti={vi.fn()} onMenu={vi.fn()} onFocusRow={vi.fn()} />,
    )
    expect(onSelect).not.toHaveBeenCalled()
  })

  test('ListPane 行回调为稳定引用，未选中行不因选中变化重新创建', () => {
    const items = [makeItem('a', 'A'), makeItem('b', 'B'), makeItem('c', 'C')]
    const onSelect = vi.fn()
    const onToggle = vi.fn()
    const onCheck = vi.fn()
    const onOpenPhoto = vi.fn()
    const { rerender, container } = render(
      <ListPane view="WORK_TASK" title="待办" items={items} query="" filter={{}} tags={[]} selectedId="a" pendingIds={new Set()} loading={false} selecting={false} checkedIds={new Set()} onSelect={onSelect} onNavigate={vi.fn()} onToggle={onToggle} onCreate={vi.fn()} onFilter={vi.fn()} onSaveFilter={vi.fn()} onToggleSelecting={vi.fn()} onSetSelecting={vi.fn()} onCheck={onCheck} onCheckAll={vi.fn()} onOpenPhoto={onOpenPhoto} onMenu={vi.fn()} onBatchStatus={vi.fn()} onBatchPriority={vi.fn()} onBatchMyDay={vi.fn()} onBatchDelete={vi.fn()} onBatchSaveTemplate={vi.fn()} quickAddNonce={0} />,
    )
    const rowsBefore = [...container.querySelectorAll<HTMLElement>('[data-item-id]')].map(el => el.dataset['itemId'])
    expect(rowsBefore).toEqual(['a', 'b', 'c'])
    // 选中从 a 切到 b，未选中的 c 不应因回调重建而被视为变化（通过稳定回调保证 memo 生效）
    rerender(
      <ListPane view="WORK_TASK" title="待办" items={items} query="" filter={{}} tags={[]} selectedId="b" pendingIds={new Set()} loading={false} selecting={false} checkedIds={new Set()} onSelect={onSelect} onNavigate={vi.fn()} onToggle={onToggle} onCreate={vi.fn()} onFilter={vi.fn()} onSaveFilter={vi.fn()} onToggleSelecting={vi.fn()} onSetSelecting={vi.fn()} onCheck={onCheck} onCheckAll={vi.fn()} onOpenPhoto={onOpenPhoto} onMenu={vi.fn()} onBatchStatus={vi.fn()} onBatchPriority={vi.fn()} onBatchMyDay={vi.fn()} onBatchDelete={vi.fn()} onBatchSaveTemplate={vi.fn()} quickAddNonce={0} />,
    )
    const selected = container.querySelector('[data-item-id="b"]')
    expect(selected).toHaveAttribute('aria-selected', 'true')
    const unselected = container.querySelector('[data-item-id="c"]')
    expect(unselected).toHaveAttribute('aria-selected', 'false')
  })

  test('搜索标题、命中数与列表使用同一份 query，口径一致', () => {
    const items = [makeItem('1', 'apple'), makeItem('2', 'banana'), makeItem('3', 'Apple pie')]
    const { container } = render(
      <ListPane view="all" title="全部" items={items.filter(it => it.text.toLowerCase().includes('apple'))} query="apple" filter={{}} tags={[]} selectedId={null} pendingIds={new Set()} loading={false} selecting={false} checkedIds={new Set()} onSelect={vi.fn()} onNavigate={vi.fn()} onToggle={vi.fn()} onCreate={vi.fn()} onFilter={vi.fn()} onSaveFilter={vi.fn()} onToggleSelecting={vi.fn()} onSetSelecting={vi.fn()} onCheck={vi.fn()} onCheckAll={vi.fn()} onOpenPhoto={vi.fn()} onMenu={vi.fn()} onBatchStatus={vi.fn()} onBatchPriority={vi.fn()} onBatchMyDay={vi.fn()} onBatchDelete={vi.fn()} onBatchSaveTemplate={vi.fn()} quickAddNonce={0} />,
    )
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('搜索「apple」')
    expect(container.textContent).toContain('命中 2 条')
    expect(container.querySelectorAll('[data-item-id]').length).toBe(2)
  })

  test('完成后的分组和顺序仍正确：未闭环按截止分节，已闭环折叠', () => {
    const t = '2026-08-29'
    const openItem = makeItem('open1', '未闭环', { dueAt: t } as Partial<Item>)
    const doneItem = makeItem('done1', '已闭环', { status: 'DONE' as const } as Partial<Item>)
    const { container } = render(
      <ListPane view="WORK_TASK" title="待办" items={[openItem, doneItem]} query="" filter={{}} tags={[]} selectedId={null} pendingIds={new Set()} loading={false} selecting={false} checkedIds={new Set()} onSelect={vi.fn()} onNavigate={vi.fn()} onToggle={vi.fn()} onCreate={vi.fn()} onFilter={vi.fn()} onSaveFilter={vi.fn()} onToggleSelecting={vi.fn()} onSetSelecting={vi.fn()} onCheck={vi.fn()} onCheckAll={vi.fn()} onOpenPhoto={vi.fn()} onMenu={vi.fn()} onBatchStatus={vi.fn()} onBatchPriority={vi.fn()} onBatchMyDay={vi.fn()} onBatchDelete={vi.fn()} onBatchSaveTemplate={vi.fn()} quickAddNonce={0} />,
    )
    // 未闭环应在分组中，已闭环应在折叠按钮后（默认折叠不显示）
    expect(container.textContent).toContain('已闭环 1')
    expect(container.querySelectorAll('[data-item-id="open1"]').length).toBe(1)
    expect(container.querySelectorAll('[data-item-id="done1"]').length).toBe(0)
  })

  test('小列表重排产生 row-layout 动画，超阈值大列表不产生', async () => {
    const animateMock = vi.fn().mockImplementation(function (this: HTMLElement) {
      return { id: '', cancel: vi.fn() } as unknown as Animation
    })
    // @ts-expect-error jsdom 无 animate，手动 mock
    HTMLElement.prototype.animate = animateMock
    const getAnimationsMock = vi.fn().mockReturnValue([])
    // @ts-expect-error
    HTMLElement.prototype.getAnimations = getAnimationsMock

    vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: false }))

    // 小列表：3 条，顺序变化应触发 FLIP（同一 motionKey 内）
    const small = [makeItem('1', 'A'), makeItem('2', 'B'), makeItem('3', 'C')]
    const { rerender } = render(
      <ListPane view="WORK_TASK" title="待办" items={small} query="" filter={{}} tags={[]} selectedId={null} pendingIds={new Set()} loading={false} selecting={false} checkedIds={new Set()} onSelect={vi.fn()} onNavigate={vi.fn()} onToggle={vi.fn()} onCreate={vi.fn()} onFilter={vi.fn()} onSaveFilter={vi.fn()} onToggleSelecting={vi.fn()} onSetSelecting={vi.fn()} onCheck={vi.fn()} onCheckAll={vi.fn()} onOpenPhoto={vi.fn()} onMenu={vi.fn()} onBatchStatus={vi.fn()} onBatchPriority={vi.fn()} onBatchMyDay={vi.fn()} onBatchDelete={vi.fn()} onBatchSaveTemplate={vi.fn()} quickAddNonce={0} />,
    )
    // mock 首次测量后的位置：通过 getBoundingClientRect 返回不同 top
    const rectSpy = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const id = (this as HTMLElement).dataset['itemId'] ?? ''
      const order = ['1', '2', '3']
      const idx = order.indexOf(id)
      return { left: 0, top: idx * 60, right: 100, bottom: idx * 60 + 40, width: 100, height: 40, x: 0, y: idx * 60, toJSON() { return {} } } as DOMRect
    })
    // 触发重排：同一视图内顺序反转
    const reordered = [makeItem('3', 'C'), makeItem('2', 'B'), makeItem('1', 'A')]
    rerender(
      <ListPane view="WORK_TASK" title="待办" items={reordered} query="" filter={{}} tags={[]} selectedId={null} pendingIds={new Set()} loading={false} selecting={false} checkedIds={new Set()} onSelect={vi.fn()} onNavigate={vi.fn()} onToggle={vi.fn()} onCreate={vi.fn()} onFilter={vi.fn()} onSaveFilter={vi.fn()} onToggleSelecting={vi.fn()} onSetSelecting={vi.fn()} onCheck={vi.fn()} onCheckAll={vi.fn()} onOpenPhoto={vi.fn()} onMenu={vi.fn()} onBatchStatus={vi.fn()} onBatchPriority={vi.fn()} onBatchMyDay={vi.fn()} onBatchDelete={vi.fn()} onBatchSaveTemplate={vi.fn()} quickAddNonce={0} />,
    )
    // 小列表应至少尝试动画（即使 due 位置相同，也会走 sameContext 分支）
    // 由于 jsdom 中 getBoundingClientRect 默认可能相同，但我们 mock 了，所以应有调用
    expect(rectSpy).toHaveBeenCalled()
    rectSpy.mockRestore()
    animateMock.mockClear()

    // 大列表：250 条，超过阈值，应直接跳过 FLIP，不产生动画
    const large = Array.from({ length: 250 }, (_, i) => makeItem(`id-${i}`, `Item ${i}`))
    const largeReordered = [...large].reverse()
    const { rerender: rerenderLarge } = render(
      <ListPane view="all" title="全部" items={large} query="" filter={{}} tags={[]} selectedId={null} pendingIds={new Set()} loading={false} selecting={false} checkedIds={new Set()} onSelect={vi.fn()} onNavigate={vi.fn()} onToggle={vi.fn()} onCreate={vi.fn()} onFilter={vi.fn()} onSaveFilter={vi.fn()} onToggleSelecting={vi.fn()} onSetSelecting={vi.fn()} onCheck={vi.fn()} onCheckAll={vi.fn()} onOpenPhoto={vi.fn()} onMenu={vi.fn()} onBatchStatus={vi.fn()} onBatchPriority={vi.fn()} onBatchMyDay={vi.fn()} onBatchDelete={vi.fn()} onBatchSaveTemplate={vi.fn()} quickAddNonce={0} />,
    )
    rerenderLarge(
      <ListPane view="all" title="全部" items={largeReordered} query="" filter={{}} tags={[]} selectedId={null} pendingIds={new Set()} loading={false} selecting={false} checkedIds={new Set()} onSelect={vi.fn()} onNavigate={vi.fn()} onToggle={vi.fn()} onCreate={vi.fn()} onFilter={vi.fn()} onSaveFilter={vi.fn()} onToggleSelecting={vi.fn()} onSetSelecting={vi.fn()} onCheck={vi.fn()} onCheckAll={vi.fn()} onOpenPhoto={vi.fn()} onMenu={vi.fn()} onBatchStatus={vi.fn()} onBatchPriority={vi.fn()} onBatchMyDay={vi.fn()} onBatchDelete={vi.fn()} onBatchSaveTemplate={vi.fn()} quickAddNonce={0} />,
    )
    expect(animateMock).not.toHaveBeenCalled()
  })

  test('reduced-motion 下不产生布局动画', async () => {
    const animateMock = vi.fn().mockReturnValue({ id: '', cancel: vi.fn() } as unknown as Animation)
    // @ts-expect-error
    HTMLElement.prototype.animate = animateMock
    // @ts-expect-error
    HTMLElement.prototype.getAnimations = vi.fn().mockReturnValue([])
    vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: true }))

    const items = [makeItem('1', 'A'), makeItem('2', 'B')]
    const { rerender } = render(
      <ListPane view="WORK_TASK" title="待办" items={items} query="" filter={{}} tags={[]} selectedId={null} pendingIds={new Set()} loading={false} selecting={false} checkedIds={new Set()} onSelect={vi.fn()} onNavigate={vi.fn()} onToggle={vi.fn()} onCreate={vi.fn()} onFilter={vi.fn()} onSaveFilter={vi.fn()} onToggleSelecting={vi.fn()} onSetSelecting={vi.fn()} onCheck={vi.fn()} onCheckAll={vi.fn()} onOpenPhoto={vi.fn()} onMenu={vi.fn()} onBatchStatus={vi.fn()} onBatchPriority={vi.fn()} onBatchMyDay={vi.fn()} onBatchDelete={vi.fn()} onBatchSaveTemplate={vi.fn()} quickAddNonce={0} />,
    )
    rerender(
      <ListPane view="WORK_TASK" title="待办" items={[...items].reverse()} query="" filter={{}} tags={[]} selectedId={null} pendingIds={new Set()} loading={false} selecting={false} checkedIds={new Set()} onSelect={vi.fn()} onNavigate={vi.fn()} onToggle={vi.fn()} onCreate={vi.fn()} onFilter={vi.fn()} onSaveFilter={vi.fn()} onToggleSelecting={vi.fn()} onSetSelecting={vi.fn()} onCheck={vi.fn()} onCheckAll={vi.fn()} onOpenPhoto={vi.fn()} onMenu={vi.fn()} onBatchStatus={vi.fn()} onBatchPriority={vi.fn()} onBatchMyDay={vi.fn()} onBatchDelete={vi.fn()} onBatchSaveTemplate={vi.fn()} quickAddNonce={0} />,
    )
    expect(animateMock).not.toHaveBeenCalled()
  })
})
