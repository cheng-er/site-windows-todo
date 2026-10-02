/** 我的一天、托盘和早上汇总的共同口径；不按归属筛选。 */
export interface DayItem {
  type: string
  status: string
  myDayDate?: string | null
  dueAt?: string | null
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
