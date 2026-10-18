import { businessDateTimeParts } from './date.ts'

/** 「今天」视图、托盘、早上汇总和本机 AI 接口的共同口径；不按归属筛选。 */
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
 *  源自旧「我的一天」的 mydayNew（git 0130378 的 useMyDayPools），口径不变；
 *  不能抢走已安排或已到期的事项。 */
export function inDayFresh(item: DayItem, day: string): boolean {
  return item.type !== 'WORK_NOTE' && item.status !== 'DONE'
    && !item.myDayDate && item.businessDate === day
    && !(item.dueAt && item.dueAt <= day)
}

/** 今天做完的：安排在今天的已完成事项，或今天关掉且截止不晚于今天的事项。
 *  与 app/src/lib/item.ts 原来的 inDayDone 同义。
 *
 *  **zone 必须由渲染进程显式传入**（`businessZone()`）：完成时刻要按「日期按哪个时区算」
 *  的设置换算业务日。渲染进程的 Date 跟 Chromium 的系统时区走——太平洋时间的电脑上，
 *  北京时间早上关掉的事会被算成前一天，落不进「今天做完的」。主进程的 TZ 已按设置固定，可以省略。 */
export function inDayDone(item: DayItem, day: string, zone?: string): boolean {
  return item.type !== 'WORK_NOTE' && item.status === 'DONE'
    && (item.myDayDate === day
      || (!!item.dueAt && item.dueAt <= day && item.statusUpdatedAtMs != null
        && businessDateTimeParts(item.statusUpdatedAtMs, zone).date === day))
}
