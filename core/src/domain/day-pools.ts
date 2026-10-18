import { businessDateTimeParts } from './date.ts'

/** 「今天」视图、托盘和早上汇总的共同口径；不按归属筛选。 */
export interface DayItem {
  type: string
  status: string
  /** 创建时的业务日：判断「今天新记」用。 */
  businessDate?: string | null
  myDayDate?: string | null
  dueAt?: string | null
  /** 状态最近一次变更的时刻：判断「今天做完的」用。 */
  statusUpdatedAtMs?: number | null
  /** 闭环时刻（同步 v2 字段）；本机旧数据可能没有，判定仍以 statusUpdatedAtMs 为准。 */
  closedAtMs?: number | null
}

export function inDayTodo(item: DayItem, day: string, today: string): boolean {
  return item.type !== 'WORK_NOTE' && item.status !== 'DONE'
    && (item.myDayDate === day || (!!item.dueAt
      && (day === today ? item.dueAt <= day : day > today && item.dueAt === day)))
}

/** 旧安排尚未到截止；到期事项已经进入今天的要做池。 */
export function inDayCarried(item: DayItem, day: string): boolean {
  return item.type !== 'WORK_NOTE' && item.status !== 'DONE'
    && !!item.myDayDate && item.myDayDate < day
    && !(item.dueAt && item.dueAt <= day)
}

/** 今天新记：可闭环、未完成、没有安排日、创建于今天，且截止日不早于今天。
 *  源自旧「我的一天」的 mydayNew（git 0130378 的 useMyDayPools），口径不变。 */
export function inDayFresh(item: DayItem, day: string): boolean {
  return item.type !== 'WORK_NOTE' && item.status !== 'DONE'
    && !item.myDayDate && item.businessDate === day
    && !(item.dueAt && item.dueAt <= day)
}

/** 今天做完的：安排在今天的已完成事项，或今天关掉且截止不晚于今天的事项。
 *  与 app/src/lib/item.ts 原来的 inDayDone 逐字同义；线二主进程复用这一份。 */
export function inDayDone(item: DayItem, day: string): boolean {
  return item.type !== 'WORK_NOTE' && item.status === 'DONE'
    && (item.myDayDate === day
      || (!!item.dueAt && item.dueAt <= day
        && businessDateTimeParts(item.statusUpdatedAtMs ?? 0).date === day))
}
