/* 待办表格 1500 条性能测量（1.6 · 段 3）。
 *
 * jsdom 没有布局引擎，这里量的是 React 建树 / 更新和 DOM 节点数量，
 * 不含真实浏览器的排版与绘制；同一台机器、同一份数据前后对比用。
 * 指标：首次渲染、改一次排序、勾选一条完成、DOM 行数。
 */
import { useState } from 'react'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { ItemTable } from '../src/components/table/ItemTable'
import { setToday } from '../src/lib/date'
import type { Item } from '../src/types'
import type { TableViewPrefs } from '../src/lib/table-prefs'

const DAY = '2026-10-17'
const N = 1500
const noop = (): void => {}

const PREFS: TableViewPrefs = {
  hidden: [], widths: {}, sort: { key: 'due', dir: 1 }, group: 'none',
}

/** 1500 条：截止日三分（今天 / 明天 / 没截止），全部未完成，今天视图全部安排在今天。 */
function makeItems(): Item[] {
  return Array.from({ length: N }, (_, i) => ({
    id: `perf-${i}`,
    type: i % 4 === 0 ? 'SITE_ISSUE' : 'WORK_TASK',
    status: 'OPEN',
    text: `第 ${i} 条事项`,
    businessDate: DAY,
    myDayDate: DAY,
    dueAt: i % 3 === 0 ? DAY : i % 3 === 1 ? '2026-10-18' : undefined,
    createdBy: 'pc',
    createdAtMs: i + 1,
    updatedAtMs: i + 1,
    statusUpdatedAtMs: i + 1,
    photos: [],
    tags: [],
    manualUrgent: false,
    domain: i % 5 === 0 ? 'daily' : 'work',
    severity: i % 4 === 0 ? 'high' : undefined,
    category: i % 4 === 0 ? '安全' : undefined,
    timeline: [],
    steps: [],
  }))
}

interface BenchProps {
  dayView: boolean
  items: Item[]
  onToggle: (id: string) => void
}

function Bench({ dayView, items, onToggle }: BenchProps) {
  return (
    <ItemTable
      viewKey={dayView ? 'today' : 'WORK_TASK'}
      dayView={dayView}
      title={dayView ? '今天' : '待办'}
      items={items}
      domain="work"
      tags={[]}
      filter={{}}
      selectedId={null}
      pendingIds={new Set()}
      loading={false}
      selecting={false}
      checkedIds={new Set()}
      quickAddNonce={0}
      prefs={PREFS}
      onSavePrefs={noop}
      onNavigate={noop}
      onToggle={onToggle}
      onCreate={noop}
      onFilter={noop}
      onToggleSelecting={noop}
      onSetSelecting={noop}
      onCheck={noop}
      onCheckAll={noop}
      onMenu={noop}
      onOpenPhoto={noop}
      onPatch={noop}
      onStatus={noop}
      onDomain={noop}
      onDates={async () => true}
      onBatchStatus={noop}
      onBatchPriority={noop}
      onBatchMyDay={noop}
      onBatchDelete={noop}
    />
  )
}

/** 带状态的外壳：勾选一条完成要真的改数据，才能量到重排后的渲染。 */
function Harness({ dayView }: { dayView: boolean }) {
  const [items, setItems] = useState(makeItems)
  const toggle = (id: string): void => {
    setItems(prev => prev.map(it => (it.id === id
      ? { ...it, status: 'DONE' as const, statusUpdatedAtMs: Date.now() }
      : it)))
  }
  return <Bench dayView={dayView} items={items} onToggle={toggle} />
}

const rowCount = (): number => document.querySelectorAll('.item-table tr.it-row').length
const cellCount = (): number => document.querySelectorAll('.item-table td[data-k]').length

function measure(dayView: boolean): Record<string, number> {
  const started = performance.now()
  render(<Harness dayView={dayView} />)
  const firstMs = performance.now() - started
  const rowsFirst = rowCount()
  const cellsFirst = cellCount()

  const dueHeader = document.querySelector<HTMLElement>('.item-table th[data-k="due"]')!
  const sortStart = performance.now()
  fireEvent.click(dueHeader)
  const sortMs = performance.now() - sortStart

  const checkCell = document.querySelector<HTMLElement>('.item-table tr.it-row td[data-k="check"]')!
  const toggleStart = performance.now()
  fireEvent.click(checkCell)
  const toggleMs = performance.now() - toggleStart

  const out = {
    items: N, firstMs, sortMs, toggleMs,
    rows: rowsFirst, rowsAfterToggle: rowCount(), cells: cellsFirst,
  }
  cleanup()
  document.body.innerHTML = ''
  return out
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn()
  setToday(DAY)
})

afterEach(() => {
  cleanup()
  setToday(null)
  vi.restoreAllMocks()
})

describe('1500 条下的表格指标', () => {
  test.each([
    ['待办', false], ['今天', true],
  ] as const)('%s 视图：首次渲染 / 排序 / 勾选 / DOM 行数', (view, dayView) => {
    const m = measure(dayView)
    console.log(`[table-perf] ${JSON.stringify({ view, ...m })}`)
    // 任务单的两条虚拟化门槛：首次渲染 ≤ 300ms、DOM 里同时 ≤ 300 行。
    expect(m.firstMs).toBeLessThan(300)
    expect(m.rows).toBeLessThan(300)
    expect(m.rows).toBeGreaterThan(0)
  }, 180_000)
})
