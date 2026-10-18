import { useState, type ComponentProps } from 'react'
import { act, cleanup, fireEvent, render, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { ListPane } from '../src/components/ListPane'
import { TbContext } from '../src/components/TbContext'
import { setToday } from '../src/lib/date'
import type { Filter } from '../src/lib/filter'
import type { Item } from '../src/types'

const noop = () => {}
const item: Item = { id: 'b2-wire', type: 'WORK_TASK', status: 'OPEN', text: '保留原事项文字',
  domain: 'work', businessDate: '2026-09-29', createdBy: 'pc', createdAtMs: 1,
  updatedAtMs: 1, statusUpdatedAtMs: 1, tags: [], steps: [], photos: [], timeline: [] }
const myday = { day: '2026-09-29', isToday: true, lede: null,
  carried: [], newItems: [], doneList: [], logs: [], onCarryAll: noop, onAddNew: noop }
const props: ComponentProps<typeof ListPane> = {
  view: 'all', title: '全部事项', items: [item], query: '', filter: {}, tags: [],
  selectedId: null, pendingIds: new Set(), loading: false, selecting: false, checkedIds: new Set(),
  onSelect: noop, onNavigate: noop, onToggle: noop, onCreate: noop, onFilter: noop, onSaveFilter: noop,
  onToggleSelecting: noop, onSetSelecting: noop, onCheck: noop, onCheckAll: noop, onOpenPhoto: noop,
  onMenu: noop, onBatchStatus: noop, onBatchPriority: noop, onBatchMyDay: noop,
  onBatchDelete: noop, onBatchSaveTemplate: noop, quickAddNonce: 0,
}
beforeEach(() => { setToday('2026-09-29'); Element.prototype.scrollIntoView = noop })
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); setToday(null) })

test.each(['all'] as const)('B4 %s 单条删除保留其他及隐藏条件，最后一条回筛选按钮', variant => {
  vi.useFakeTimers()
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => window.setTimeout(() => cb(0), 0))
  const host = document.createElement('div')
  document.body.appendChild(host)
  const changed = vi.fn()
  function Harness() {
    const [filter, update] = useState<Filter>({ types: ['SITE_ISSUE'], priority: 'high', tag: '交接' })
    const { types: _hidden, ...visible } = filter
    return <TbContext.Provider value={host}><ListPane {...props} variant={variant} myday={myday}
      filter={visible} editorFilter={filter} onFilter={next => { changed(next); update(next) }} /></TbContext.Provider>
  }
  const { container } = render(<Harness />)
  const del = within(container).getByRole('button', { name: '去掉条件：高优先级' })
  expect(del).toHaveAttribute('title', '去掉这一条')
  expect(del.closest('.fb')?.tagName).toBe('SPAN')
  fireEvent.click(del)
  expect(changed).toHaveBeenLastCalledWith({ types: ['SITE_ISSUE'], tag: '交接' })
  act(() => { vi.runOnlyPendingTimers() })
  expect(within(container).getByRole('button', { name: '去掉条件：#交接' })).toHaveFocus()
  fireEvent.click(within(container).getByRole('button', { name: '去掉条件：#交接' }))
  expect(changed).toHaveBeenLastCalledWith({ types: ['SITE_ISSUE'] })
  expect(container.querySelector('.frow')).toBeNull()
  act(() => { vi.runOnlyPendingTimers() })
  const filterButton = variant === 'all' ? within(host).getByRole('button', { name: '筛选' })
    : within(container).getByRole('button', { name: '筛选' })
  expect(filterButton).toHaveFocus()
  host.remove()
})

test.each(['all'] as const)('M2 %s 删除中间条件聚焦下一条，删除末条聚焦上一条', variant => {
  vi.useFakeTimers()
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => window.setTimeout(() => cb(0), 0))
  function Harness() {
    const [filter, update] = useState<Filter>({ statuses: ['OPEN'], priority: 'high', tag: '交接' })
    return <ListPane {...props} variant={variant} myday={myday} filter={filter} onFilter={update} />
  }
  const { container } = render(<Harness />)
  const remove = (name: string) => {
    const button = within(container).getByRole('button', { name })
    button.focus()
    fireEvent.click(button)
    act(() => { vi.runOnlyPendingTimers() })
  }
  remove('去掉条件：高优先级')
  expect(within(container).getByRole('button', { name: '去掉条件：#交接' })).toHaveFocus()
  remove('去掉条件：#交接')
  expect(container.querySelector('.fb .x')).toHaveFocus()
  expect(document.activeElement).not.toBe(document.body)
})
