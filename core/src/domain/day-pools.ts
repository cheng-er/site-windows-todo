/** 我的一天、托盘和早上汇总的共同口径；不按归属筛选。 */
import { businessDateTimeParts } from './date.ts'

export interface DayItem {
  type: string
  status: string
  myDayDate?: string | null
  dueAt?: string | null
  businessDate?: string
  statusUpdatedAtMs?: number
}

/** 当天新记不能抢走已安排或已到期事项，四个池共用同一份领域规则。 */
export function inDayFresh(item: DayItem, day: string): boolean {
  return item.type !== 'WORK_NOTE' && item.status !== 'DONE' && !item.myDayDate
    && item.businessDate === day && !(item.dueAt && item.dueAt <= day)
}

/** 保留界面的既有完成池语义：安排日在当天，或到期事项在当天完成。 */
export function inDayDone(item: DayItem, day: string, zone?: string): boolean {
  return item.type !== 'WORK_NOTE' && item.status === 'DONE'
    && (item.myDayDate === day || (!!item.dueAt && item.dueAt <= day
      && item.statusUpdatedAtMs !== undefined && businessDateTimeParts(item.statusUpdatedAtMs, zone).date === day))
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
