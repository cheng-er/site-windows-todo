/* 所有窗口显式使用主进程选定的业务时区；远程页默认北京。 */
import * as date from '@core/domain/date.ts'
export * from '@core/domain/date.ts'
export function businessZone(): string {
  if (typeof window === 'undefined') return 'Asia/Shanghai'
  return window.api?.businessZone?.() ?? window.widget?.businessZone?.() ?? 'Asia/Shanghai'
}
export const todayKey = (ms: number) => date.todayKey(ms, businessZone())
export const businessDateTimeParts = (ms: number) => date.businessDateTimeParts(ms, businessZone())
export const localInstant = (day: string, h: number, m: number, s = 0) => date.localInstant(day, h, m, s, businessZone())
export const businessReminderInstant = (day: string, h: number, m: number) => date.businessReminderInstant(day, h, m, businessZone())
export const msToNextDay = (ms: number) => date.msToNextDay(ms, businessZone())
export const nextDayStartMs = (ms: number) => date.nextDayStartMs(ms, businessZone())
export const reminderInputValue = (raw: string | undefined) => date.reminderInputValue(raw, businessZone())
export const formatBusinessDateTime = (ms: number) => date.formatBusinessDateTime(ms, businessZone())
export const reminderForPlan = (raw: string | null | undefined, prev: string | null | undefined, next: string | null | undefined) => date.reminderForPlan(raw, prev, next, businessZone())
