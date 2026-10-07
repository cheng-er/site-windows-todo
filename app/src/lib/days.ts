/* 归日基础函数（r2-I5）——「这条事算在哪天」的三个来源字段，全库只有这一份口径。
 *
 * 三处日历各取所需，但字段语义一致：
 *   · 主月历 `CalendarView`：可关闭项按 `dueDay`（截止日），记录按 `recordDay`（业务日）；
 *   · 侧栏「我的一天」索引（`App.tsx` 的 mydayMarked）：可关闭项按 `planDay`（哪天做），
 *     记录按 `recordDay`；
 *   · 桌面组件月历：取并集 `dueDay ∪ planDay ∪ recordDay`
 *     （任务单原文「截止或哪天做落在那天」，记录照业务日）。
 * 提醒日不算归日——它只是小标上的铃铛，三处一致。
 */

import type { Item } from '../types'
import { closable } from '../types'

/** 截止日：可关闭项的 dueAt。记录没有截止语义，返回 null。 */
export function dueDay(it: Item): string | null {
  return closable(it.type) ? (it.dueAt ?? null) : null
}

/** 哪天做：可关闭项的 myDayDate（「我的一天」/计划日）。 */
export function planDay(it: Item): string | null {
  return closable(it.type) ? (it.myDayDate ?? null) : null
}

/** 记录日：记录的 businessDate（业务日）。可关闭项不按业务日归日。 */
export function recordDay(it: Item): string | null {
  return it.type === 'WORK_NOTE' ? it.businessDate : null
}

/** 主月历的落格键：截止日；记录落业务日。一条事项只占一格，行为与重构前一致。 */
export function calendarCellDay(it: Item): string | null {
  return dueDay(it) ?? recordDay(it)
}

/** 侧栏标点的日子集合：哪天做 ∪ 记录日（元素至多两个，顺序保证可复现）。 */
export function sidebarDays(it: Item): string[] {
  return [planDay(it), recordDay(it)].filter((d): d is string => d !== null)
}

/** 组件月历标点的日子集合：截止 ∪ 哪天做 ∪ 记录日。 */
export function widgetDays(it: Item): string[] {
  return [dueDay(it), planDay(it), recordDay(it)].filter((d): d is string => d !== null)
}
