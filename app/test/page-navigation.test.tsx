import { useState } from 'react'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { ListPane } from '../src/components/ListPane'
import { setToday } from '../src/lib/date'
import type { Item } from '../src/types'

const noop = () => {}
const base: Item = {
  id: 'row-0', type: 'WORK_TASK', status: 'OPEN', text: '普通事项', domain: 'work',
  businessDate: '2026-09-30', myDayDate: '2026-09-30', dueAt: null,
  createdBy: 'pc', createdAtMs: 1, updatedAtMs: 1, statusUpdatedAtMs: 1,
  photos: [], tags: [], timeline: [],
}
const props = {
  title: '全部事项', query: '', filter: {}, tags: [], pendingIds: new Set<string>(), loading: false,
  quickAddNonce: 0, onSelect: noop, onNavigate: noop, onToggle: noop, onCreate: noop,
  onFilter: noop, onSaveFilter: noop, onToggleSelecting: noop, onSetSelecting: noop,
  onCheck: noop, onCheckAll: noop, onOpenPhoto: noop, onMenu: noop, onBatchStatus: noop,
  onBatchPriority: noop, onBatchMyDay: noop, onBatchDelete: noop, onBatchSaveTemplate: noop,
}
const ordinary = Array.from({ length: 1000 }, (_, i) => ({ ...base, id: `row-${i}` }))
const mixed = Array.from({ length: 60 }, (_, i) => ({
  ...base, id: `row-${i}`, businessDate: i < 10 ? '2026-09-30' : i < 30 ? '2026-09-29' : '2026-09-28',
  photos: i % 3 === 0 ? ['附件/历史/照片.jpg'] : [],
}))

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-09-30T08:00:00+08:00'))
  setToday('2026-09-30')
  Element.prototype.scrollIntoView = vi.fn()
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  setToday(null)
  vi.useRealTimers()
})

function mount(items: Item[], view: 'all' | 'myday', height: number, start = 0) {
  const checked = vi.fn(), navigate = vi.fn()
  function Harness() {
    const [selectedId, setSelectedId] = useState<string | null>(items[start]!.id)
    const [selecting, setSelecting] = useState(false)
    const [checkedIds, setCheckedIds] = useState(new Set<string>())
    return <div style={{ overflowY: 'auto' }} data-testid="viewport">
      <ListPane {...props} view={view} items={items} selectedId={selectedId}
        selecting={selecting} checkedIds={checkedIds} onSetSelecting={setSelecting}
        onNavigate={id => { navigate(id); setSelectedId(id) }}
        onCheckAll={ids => { checked(ids); setCheckedIds(new Set(ids)) }} />
    </div>
  }
  const rendered = render(<Harness />)
  const viewport = rendered.getByTestId('viewport')
  const list = rendered.container.querySelector<HTMLElement>('.listpane-rows')!
  const rows = [...list.querySelectorAll<HTMLElement>('[data-item-id]')]
  // jsdom 没有布局；只给真实滚动祖先和行提供几何，不替换组件或翻页行为。
  Object.defineProperty(viewport, 'clientHeight', { value: height, configurable: true })
  Object.defineProperty(viewport, 'scrollHeight', { value: 38424, configurable: true })
  Object.defineProperty(list, 'clientHeight', { value: 38104, configurable: true })
  list.style.overflowY = 'visible'
  vi.stubGlobal('innerHeight', height)
  vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 800, height))
  const tops: number[] = []
  let top = 240
  rows.forEach((row, i) => {
    // 日期分组的标题占据空间，但不是可导航行。
    if (view === 'all' && i > 0 && items[i]!.businessDate !== items[i - 1]!.businessDate) top += 48
    tops.push(top)
    const rowHeight = items[i]!.photos.length ? 90 : 38
    vi.spyOn(row, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, top, 800, rowHeight))
    top += rowHeight
  })
  act(() => { rows[start]!.focus() })
  const press = (key: string, shiftKey = false) => fireEvent.keyDown(document.activeElement!, { key, shiftKey })
  return { ...rendered, viewport, list, rows, tops, checked, navigate, press }
}

describe('F-1 一屏翻页与扩选', () => {
  test.each([
    ['all', 900, 24], ['all', 640, 17], ['myday', 900, 24], ['myday', 640, 17],
  ] as const)('%s 的 1000 普通行按可视区 %i 高翻页，而不是全列表高度', (view, height, target) => {
    const v = mount(ordinary, view, height)
    expect(v.list.clientHeight).toBe(38104)
    expect(v.viewport.clientHeight).toBe(height)
    v.press('PageDown')
    expect(document.activeElement).toBe(v.rows[target])
    expect(v.navigate).toHaveBeenLastCalledWith(`row-${target}`)
    v.press('PageUp')
    expect(document.activeElement).toBe(v.rows[0])
    expect(v.rows.filter(row => row.tabIndex === 0)).toHaveLength(1)
    expect(Element.prototype.scrollIntoView).toHaveBeenLastCalledWith({ block: 'nearest' })
  })

  test.each(['all', 'myday'] as const)('%s 按照片行实际位置翻页，包含日期分组间隔', view => {
    const v = mount(mixed, view, 640)
    expect(v.rows[0]!.querySelector('.row-thumbs')).not.toBeNull()
    expect(v.tops[1]! - v.tops[0]!).toBe(90)
    if (view === 'all') expect(v.container.querySelectorAll('.group-head')).toHaveLength(3)
    // all 的第 10 行前还有 48px 标题：第 10 行离目标 4px；myday 的第 11 行离目标 14px。
    const target = view === 'all' ? 10 : 11
    v.press('PageDown')
    expect(document.activeElement).toBe(v.rows[target])
    expect(v.navigate).toHaveBeenLastCalledWith(`row-${target}`)
    v.press('PageUp')
    expect(document.activeElement).toBe(v.rows[0])
  })

  test('Shift 翻页使用普通翻页同一边界，连续扩选再缩选不移动锚点', () => {
    const v = mount(ordinary, 'all', 640, 20)
    v.press('PageDown', true)
    expect(document.activeElement).toBe(v.rows[37])
    expect(v.checked).toHaveBeenLastCalledWith(ordinary.slice(20, 38).map(item => item.id))
    v.press('PageDown', true)
    expect(document.activeElement).toBe(v.rows[54])
    expect(v.checked).toHaveBeenLastCalledWith(ordinary.slice(20, 55).map(item => item.id))
    v.press('PageUp', true)
    expect(document.activeElement).toBe(v.rows[37])
    expect(v.checked).toHaveBeenLastCalledWith(ordinary.slice(20, 38).map(item => item.id))
    v.press('PageUp', true)
    expect(document.activeElement).toBe(v.rows[20])
    expect(v.checked).toHaveBeenLastCalledWith(['row-20'])
    expect(v.navigate).not.toHaveBeenCalled()
  })

  test('Shift 穿过照片行与分组标题，反向翻页仍从原锚点选取', () => {
    const v = mount(mixed, 'all', 640)
    v.press('PageDown', true)
    expect(document.activeElement).toBe(v.rows[10])
    expect(v.checked).toHaveBeenLastCalledWith(mixed.slice(0, 11).map(item => item.id))
    v.press('PageUp', true)
    expect(document.activeElement).toBe(v.rows[0])
    expect(v.checked).toHaveBeenLastCalledWith(['row-0'])
  })

  test.each([
    ['all', 19, 9], ['myday', 18, 6],
  ] as const)('%s 从中段照片行向上扩选两屏仍保持第 30 行锚点', (view, first, second) => {
    const v = mount(mixed, view, 640, 30)
    v.press('PageUp', true)
    expect(document.activeElement).toBe(v.rows[first])
    expect(v.checked).toHaveBeenLastCalledWith(mixed.slice(first, 31).map(item => item.id))
    v.press('PageUp', true)
    expect(document.activeElement).toBe(v.rows[second])
    expect(v.checked).toHaveBeenLastCalledWith(mixed.slice(second, 31).map(item => item.id))
  })

  test('滚动区部分在窗口外时按实际可见的 540px 翻页', () => {
    const v = mount(ordinary, 'all', 900)
    vi.stubGlobal('innerHeight', 640)
    vi.mocked(v.viewport.getBoundingClientRect).mockReturnValue(new DOMRect(0, 100, 800, 900))
    v.press('PageDown')
    expect(document.activeElement).toBe(v.rows[14])
  })

  test('可视区小于照片行时仍走一行，首尾停住；方向键、Home、End 保持原行为', () => {
    const v = mount(mixed, 'all', 20)
    v.press('PageUp')
    expect(document.activeElement).toBe(v.rows[0])
    v.press('PageDown')
    expect(document.activeElement).toBe(v.rows[1])
    v.press('PageUp')
    expect(document.activeElement).toBe(v.rows[0])
    v.press('End')
    v.press('PageDown')
    expect(document.activeElement).toBe(v.rows[59])
    v.press('ArrowUp')
    expect(document.activeElement).toBe(v.rows[58])
    v.press('Home')
    v.press('ArrowDown')
    expect(document.activeElement).toBe(v.rows[1])
  })
})
