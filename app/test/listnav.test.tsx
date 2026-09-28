/* 列表键盘导航与修饰键多选 —— M5 + R5
 *
 * 盯住的是「一份顺序、一种语义」：
 *   · ↑↓/Home/End 走的顺序必须就是屏幕上看到的顺序（flatIds）
 *   · 整个列表只有一个 tab 停靠点（游走 tabindex）
 *   · 键盘激活是幂等选中——边界上再按一次不许把详情关掉（R5）
 *   · 嵌套控件（照片/⋯/圆圈）的 Enter/Space 归按钮自己，行不抢答（R5）
 *   · Shift 没有锚点时只选目标行，不许凭空造锚点拉一段（R5）
 *   · Ctrl/⌘ 点 = 进多选并带着当前选中项；右键 / ⋯ / ContextMenu 键 = 同一个菜单入口
 * 这些全是「按起来对不对」，不碰业务规则本身。
 */
import { fireEvent, render } from '@testing-library/react'
import { beforeAll, describe, expect, test, vi } from 'vitest'
import type { Item } from '../src/types'
import { ListPane } from '../src/components/ListPane'

const base: Item = {
  id: 'x', type: 'WORK_TASK', status: 'OPEN', text: '事项',
  businessDate: '2026-08-29', createdBy: 'pc',
  createdAtMs: 1, updatedAtMs: 1, statusUpdatedAtMs: 1,
  photos: [], tags: [], timeline: [], steps: [],
}
const mk = (id: string, text: string): Item => ({ ...base, id, text })

beforeAll(() => {
  /* jsdom 没有 scrollIntoView —— 焦点跟随会调它，补个桩 */
  Element.prototype.scrollIntoView = vi.fn()
})

function renderList(over: Partial<Parameters<typeof ListPane>[0]> = {}) {
  const items = over.items ?? [mk('a', '甲'), mk('b', '乙'), mk('c', '丙'), mk('d', '丁')]
  const spies = {
    onSelect: vi.fn(), onNavigate: vi.fn(), onToggle: vi.fn(), onCreate: vi.fn(),
    onFilter: vi.fn(), onSaveFilter: vi.fn(), onToggleSelecting: vi.fn(),
    onSetSelecting: vi.fn(), onCheck: vi.fn(), onCheckAll: vi.fn(),
    onOpenPhoto: vi.fn(), onMenu: vi.fn(),
    onBatchStatus: vi.fn(), onBatchPriority: vi.fn(), onBatchMyDay: vi.fn(),
    onBatchDelete: vi.fn(), onBatchSaveTemplate: vi.fn(),
  }
  const utils = render(
    <ListPane
      view="WORK_TASK" title="待办" items={items} query="" filter={{}} tags={[]}
      selectedId={null} pendingIds={new Set()} loading={false}
      selecting={false} checkedIds={new Set()}
      quickAddNonce={0}
      {...spies} {...over}
    />,
  )
  return { ...utils, ...spies, items }
}

const rows = (c: HTMLElement) =>
  [...c.querySelectorAll<HTMLElement>('[data-item-id]')]

describe('键盘导航', () => {
  test('↑↓ 移动焦点并把选中带过去（普通态随行选中）', () => {
    const { container, onNavigate } = renderList()
    const list = container.querySelector('.listpane-rows')!
    const [ra, rb] = rows(container)

    /* 焦点还没进列表时，↓ 落到第一行 */
    fireEvent.keyDown(list, { key: 'ArrowDown' })
    expect(onNavigate).toHaveBeenLastCalledWith('a')

    fireEvent.keyDown(ra!, { key: 'ArrowDown' })
    expect(onNavigate).toHaveBeenLastCalledWith('b')

    fireEvent.keyDown(rb!, { key: 'ArrowUp' })
    expect(onNavigate).toHaveBeenLastCalledWith('a')
  })

  test('Home/End 跳到首尾', () => {
    const { container, onNavigate } = renderList()
    const [, rb] = rows(container)
    fireEvent.keyDown(rb!, { key: 'End' })
    expect(onNavigate).toHaveBeenLastCalledWith('d')
    fireEvent.keyDown(rb!, { key: 'Home' })
    expect(onNavigate).toHaveBeenLastCalledWith('a')
  })

  test('边界幂等：已在第一行按 ↑/Home 还是选中它，不会反手关掉（R5）', () => {
    /* 选中行就是第一行时，Home/↑ 必须还是「选中 a」——
     * 走 onNavigate（幂等），不能触发点击语义的「再点一次=关详情」。 */
    const { container, onNavigate, onSelect } = renderList({ selectedId: 'a' })
    const [ra] = rows(container)
    fireEvent.keyDown(ra!, { key: 'Home' })
    expect(onNavigate).toHaveBeenLastCalledWith('a')
    fireEvent.keyDown(ra!, { key: 'ArrowUp' })
    expect(onNavigate).toHaveBeenLastCalledWith('a')
    /* 整条键盘路径里 onSelect（带开关语义的那个）一次都不该被碰 */
    expect(onSelect).not.toHaveBeenCalled()
  })

  test('键盘 Enter 是幂等打开：已选中行再按 Enter 还是选中（R5）', () => {
    const { container, onNavigate, onSelect } = renderList({ selectedId: 'b' })
    const [, rb] = rows(container)
    fireEvent.keyDown(rb!, { key: 'Enter' })
    expect(onNavigate).toHaveBeenCalledWith('b')
    expect(onSelect).not.toHaveBeenCalled()
  })

  test('整个列表只有一个 tab 停靠点', () => {
    const { container } = renderList({ selectedId: 'b' })
    const tabbed = rows(container).filter(r => r.tabIndex === 0)
    expect(tabbed.length).toBe(1)
    expect(tabbed[0]!.dataset['itemId']).toBe('b')
  })
})

describe('嵌套控件（R5）', () => {
  test('焦点在 ⋯ 按钮上按 Enter/Space：行不许抢答', () => {
    const { container, onSelect, onNavigate, onCheck } = renderList()
    const [ra] = rows(container)
    const more = ra!.querySelector<HTMLElement>('.row-menu')!
    for (const key of ['Enter', ' ']) {
      fireEvent.keyDown(more, { key })
      /* 按钮自己的 click 是浏览器原生行为（jsdom 不模拟）；
       * 要盯住的是行处理器没顺手把「选中/勾选」也办了 */
      expect(onSelect).not.toHaveBeenCalled()
      expect(onNavigate).not.toHaveBeenCalled()
      expect(onCheck).not.toHaveBeenCalled()
    }
  })

  test('焦点在照片缩略图上按 Enter：不连带选中行', () => {
    const withPhoto = { ...mk('p', '带照片'), photos: ['p/0.jpg'] }
    const { container, onNavigate, onSelect } = renderList({ items: [withPhoto] })
    const thumb = container.querySelector<HTMLElement>('.photo-thumb-button')!
    fireEvent.keyDown(thumb, { key: 'Enter' })
    expect(onNavigate).not.toHaveBeenCalled()
    expect(onSelect).not.toHaveBeenCalled()
  })
})

describe('修饰键多选', () => {
  test('Ctrl+点：进多选，勾上这条和当前选中项', () => {
    const { container, onSetSelecting, onCheckAll } = renderList({ selectedId: 'a' })
    const [, rb] = rows(container)
    fireEvent.click(rb!, { ctrlKey: true })
    expect(onSetSelecting).toHaveBeenCalledWith(true)
    expect(onCheckAll).toHaveBeenCalledWith(expect.arrayContaining(['a', 'b']))
  })

  test('Shift+点：从锚点拉连续区间', () => {
    const { container, onSetSelecting, onCheckAll, onSelect } = renderList()
    const [ra, , rc] = rows(container)
    fireEvent.click(ra!)                      // 锚点 = a
    expect(onSelect).toHaveBeenCalledWith('a')
    fireEvent.click(rc!, { shiftKey: true })  // a..c 整段
    expect(onSetSelecting).toHaveBeenCalledWith(true)
    expect(onCheckAll).toHaveBeenCalledWith(['a', 'b', 'c'])
  })

  test('没有锚点的 Shift+点：只选中目标行，不许从第一行凭空拉（R5）', () => {
    const { container, onSetSelecting, onCheckAll } = renderList()
    const [, , rc] = rows(container)
    /* 一上来直接 Shift+点 c——没有先点过任何行、没有选中项 */
    fireEvent.click(rc!, { shiftKey: true })
    expect(onSetSelecting).toHaveBeenCalledWith(true)
    expect(onCheckAll).toHaveBeenCalledWith(['c'])
  })

  test('Ctrl+Shift+点：区间并进现有勾选集，不替换', () => {
    const { container, onCheckAll } = renderList({
      selecting: true, checkedIds: new Set(['d']),
    })
    const [ra, , rc] = rows(container)
    fireEvent.click(ra!)
    fireEvent.click(rc!, { shiftKey: true, ctrlKey: true })
    expect(onCheckAll).toHaveBeenLastCalledWith(
      expect.arrayContaining(['d', 'a', 'b', 'c']))
  })

  test('多选态里裸点是切换勾选，不是开详情', () => {
    const { container, onCheck, onSelect } = renderList({ selecting: true })
    const [, rb] = rows(container)
    fireEvent.click(rb!)
    expect(onCheck).toHaveBeenCalledWith('b')
    expect(onSelect).not.toHaveBeenCalled()
  })
})

describe('事项菜单入口', () => {
  test('右键、⋯ 按钮、ContextMenu 键开的是同一个菜单', () => {
    const { container, onMenu } = renderList()
    const [ra] = rows(container)

    fireEvent.contextMenu(ra!)
    expect(onMenu).toHaveBeenLastCalledWith('a', expect.objectContaining({ x: expect.any(Number) }))

    fireEvent.keyDown(ra!, { key: 'ContextMenu' })
    expect(onMenu).toHaveBeenLastCalledWith('a', expect.anything())

    const more = ra!.querySelector<HTMLElement>('.row-menu')!
    fireEvent.click(more)
    expect(onMenu).toHaveBeenLastCalledWith('a', expect.anything())
    expect(onMenu).toHaveBeenCalledTimes(3)
  })

  test('Shift+F10 也开菜单（键盘等价键）', () => {
    const { container, onMenu } = renderList()
    const [, rb] = rows(container)
    fireEvent.keyDown(rb!, { key: 'F10', shiftKey: true })
    expect(onMenu).toHaveBeenCalledWith('b', expect.anything())
  })
})
