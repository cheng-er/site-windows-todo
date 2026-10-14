import { useMemo } from 'react'
import type { Item } from '../types'
import { closable } from '../types'
import { inDayCarried, inDayDone, inDayTodo, myDaySort } from '../lib/item'

/** 我的一天分池的输入：归属池、全库、正在看的那天、业务日「今天」。 */
export interface MyDayPoolsInput {
  /** 当前归属下的事项（`domain === 'all'` 时就是全库） */
  domItems: Item[]
  /** 全库事项——归属切换上的「还剩几件」要两边都数 */
  items: Item[]
  /** 「我的一天」正在看的那天 */
  myDay: string
  /** 业务日「今天」（App 的 todayOverride） */
  todayOverride: string
}

export interface MyDayPools {
  /** 要做池：含当天截止/逾期，按我的一天口径排序 */
  mydayTodo: Item[]
  /** 四象限：归属下全部未完成的可闭环事项 */
  quadItems: Item[]
  /** 旧安排尚未到截止（只在看今天时有） */
  mydayCarried: Item[]
  /** 今天新建、还没安排的（只在看今天时有） */
  mydayNew: Item[]
  mydayDone: Item[]
  /** 记录按业务日落在那一天，按创建时间排 */
  mydayLogs: Item[]
  /** 归属切换上的小字：该归属今天还剩几件没做 */
  mydayRemain: { work: number; daily: number }
}

/** 我的一天的各个池（从 App 原样搬出，口径与依赖不变）。 */
export function useMyDayPools({ domItems, items, myDay, todayOverride }: MyDayPoolsInput): MyDayPools {
  const mydayTodo = useMemo(() => myDaySort(domItems.filter(it => inDayTodo(it, myDay, todayOverride)), todayOverride), [domItems, myDay, todayOverride])
  const quadItems = useMemo(() => domItems.filter(it => closable(it.type) && it.status !== 'DONE'), [domItems])
  const mydayCarried = useMemo(() => myDay !== todayOverride ? [] : domItems.filter(it =>
    inDayCarried(it, myDay)), [domItems, myDay, todayOverride])
  const mydayNew = useMemo(() => myDay !== todayOverride ? [] : domItems.filter(it =>
    closable(it.type) && it.status !== 'DONE' && !it.myDayDate
    && it.businessDate === myDay && !(it.dueAt && it.dueAt <= myDay))
    .sort((a, b) => a.createdAtMs - b.createdAtMs), [domItems, myDay, todayOverride])
  const mydayDone = useMemo(() => domItems.filter(it => inDayDone(it, myDay))
    .sort((a, b) => a.createdAtMs - b.createdAtMs), [domItems, myDay])
  /* 记录按业务日落在那一天，按创建时间排 */
  const mydayLogs = useMemo(() => domItems.filter(it =>
    it.type === 'WORK_NOTE' && it.businessDate === myDay)
    .sort((a, b) => a.createdAtMs - b.createdAtMs), [domItems, myDay])

  /* 归属切换上的小字：该归属今天还剩几件没做（只有我的一天页显示） */
  const mydayRemain = useMemo(() => {
    const n = (d: 'work' | 'daily') => items.filter(it =>
      (it.domain ?? 'work') === d && closable(it.type) && it.status !== 'DONE'
      && inDayTodo(it, myDay, todayOverride)).length
    return { work: n('work'), daily: n('daily') }
  }, [items, myDay, todayOverride])

  return { mydayTodo, quadItems, mydayCarried, mydayNew, mydayDone, mydayLogs, mydayRemain }
}
