/* 整理批 T2-1：useMyDayPools（我的一天分池，从 App 搬出）。
 * 钉住「输入变化 → 输出变化」的主路径：看今天/看别的日子、换今天、归属小字。
 * 日期全是固定业务日字符串，不读真实时钟。 */
import { renderHook } from '@testing-library/react'
import { describe, expect, test } from 'vitest'
import { useMyDayPools, type MyDayPoolsInput } from '../src/hooks/useMyDayPools'
import type { Item } from '../src/types'

const DAY = '2026-03-10'
const NEXT = '2026-03-11'

const mk = (id: string, over: Partial<Item> = {}): Item => ({
  id, type: 'WORK_TASK', status: 'OPEN', text: `事项${id}`,
  businessDate: '2026-03-01', createdBy: 'pc',
  createdAtMs: 1, updatedAtMs: 1, statusUpdatedAtMs: 1,
  photos: [], tags: [], domain: 'work', timeline: [],
  ...over,
})

const items: Item[] = [
  mk('plan', { myDayDate: DAY, createdAtMs: 5 }),
  mk('due', { dueAt: DAY, createdAtMs: 4 }),
  mk('carry', { myDayDate: '2026-03-08', createdAtMs: 3 }),
  mk('new2', { businessDate: DAY, createdAtMs: 20 }),
  mk('new1', { businessDate: DAY, createdAtMs: 10 }),
  mk('done', { status: 'DONE', myDayDate: DAY, createdAtMs: 6 }),
  mk('log', { type: 'WORK_NOTE', businessDate: DAY, createdAtMs: 7 }),
  mk('daily', { domain: 'daily', myDayDate: DAY }),
  mk('next', { myDayDate: NEXT }),
]
const work = items.filter(it => (it.domain ?? 'work') === 'work')
const ids = (list: Item[]): string[] => list.map(it => it.id)

describe('useMyDayPools', () => {
  test('看今天：各池按口径分好，归属小字两边分开数', () => {
    const { result } = renderHook(() => useMyDayPools({ domItems: work, items, myDay: DAY, todayOverride: DAY }))
    const p = result.current
    expect(ids(p.mydayTodo).sort()).toEqual(['due', 'plan'])
    expect(ids(p.quadItems).sort()).toEqual(['carry', 'due', 'new1', 'new2', 'next', 'plan'])
    expect(ids(p.mydayCarried)).toEqual(['carry'])
    expect(ids(p.mydayNew)).toEqual(['new1', 'new2'])
    expect(ids(p.mydayDone)).toEqual(['done'])
    expect(ids(p.mydayLogs)).toEqual(['log'])
    expect(p.mydayRemain).toEqual({ work: 2, daily: 1 })
  })

  test('改看别的日子：顺延与新建只在看今天时有，要做池跟着那天走', () => {
    const { result, rerender } = renderHook((props: MyDayPoolsInput) => useMyDayPools(props),
      { initialProps: { domItems: work, items, myDay: DAY, todayOverride: DAY } })
    expect(result.current.mydayCarried).toHaveLength(1)
    rerender({ domItems: work, items, myDay: NEXT, todayOverride: DAY })
    expect(result.current.mydayCarried).toEqual([])
    expect(result.current.mydayNew).toEqual([])
    expect(ids(result.current.mydayTodo)).toEqual(['next'])
    expect(result.current.mydayLogs).toEqual([])
    expect(result.current.mydayRemain).toEqual({ work: 1, daily: 0 })
  })

  test('换日（todayOverride 变成次日且跟着看今天）：昨天安排的变顺延', () => {
    const { result, rerender } = renderHook((props: MyDayPoolsInput) => useMyDayPools(props),
      { initialProps: { domItems: work, items, myDay: DAY, todayOverride: DAY } })
    rerender({ domItems: work, items, myDay: NEXT, todayOverride: NEXT })
    expect(ids(result.current.mydayCarried).sort()).toEqual(['carry', 'plan'])
    /* 昨天截止没做完的进今天要做池（逾期） */
    expect(ids(result.current.mydayTodo).sort()).toEqual(['due', 'next'])
  })

  test('输入不变时池保持同一引用（useMemo 依赖与搬出前一致）', () => {
    const { result, rerender } = renderHook((props: MyDayPoolsInput) => useMyDayPools(props),
      { initialProps: { domItems: work, items, myDay: DAY, todayOverride: DAY } })
    const first = result.current
    rerender({ domItems: work, items, myDay: DAY, todayOverride: DAY })
    expect(result.current.mydayTodo).toBe(first.mydayTodo)
    expect(result.current.quadItems).toBe(first.quadItems)
    expect(result.current.mydayRemain).toBe(first.mydayRemain)
  })
})
