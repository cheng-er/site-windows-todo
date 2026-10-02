import { businessDateTimeParts, businessReminderInstant, parseReminderInstant } from '@core/domain/date.ts'

/** 三扇窗口共用的日期草稿；只表达界面模型，不改变存储协议。 */
export interface DateDraft {
  planDate: string | null
  remindAt: string | null
  dueAt: string | null
  preserveReminder: boolean
}
export type DateValues = { myDayDate?: string | null; remindAt?: string | null; dueAt?: string | null }

export function reminderParts(value: string | null | undefined) {
  const ms = value ? parseReminderInstant(value) : null
  return ms === null ? null : businessDateTimeParts(ms)
}
export function reminderClock(value: string | null | undefined): string {
  const p = reminderParts(value)
  return p ? `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}` : ''
}
export function reminderException(draft: Pick<DateDraft, 'planDate' | 'remindAt'>): 'off-plan' | 'no-plan' | null {
  if (!draft.remindAt) return null
  if (!draft.planDate) return 'no-plan'
  return reminderParts(draft.remindAt)?.date !== draft.planDate ? 'off-plan' : null
}
export function dateDraft(item: DateValues): DateDraft {
  const draft = { planDate: item.myDayDate ?? null, remindAt: item.remindAt ?? null, dueAt: item.dueAt ?? null, preserveReminder: false }
  draft.preserveReminder = reminderException(draft) !== null
  return draft
}
export function changePlan(draft: DateDraft, planDate: string | null): DateDraft {
  if (!planDate) return { ...draft, planDate, remindAt: null, preserveReminder: false }
  const p = reminderParts(draft.remindAt)
  return { ...draft, planDate, remindAt: p && !draft.preserveReminder
    ? businessReminderInstant(planDate, p.hour, p.minute) : draft.remindAt }
}
export function normalizeTime(raw: string): string | null {
  const match = /^(\d{1,2}):?(\d{2})$/.exec(raw.trim())
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) return null
  return `${match[1].padStart(2, '0')}:${match[2]}`
}
export function changeClock(draft: DateDraft, clock: string | null): DateDraft {
  const parts = clock && normalizeTime(clock)
  if (clock && (!parts || !draft.planDate)) return draft
  const [h, m] = (parts || '0:00').split(':').map(Number)
  return { ...draft, preserveReminder: false, remindAt: parts ? businessReminderInstant(draft.planDate!, h, m) : null }
}

/** 等待哪天做和提醒落库后才处理截止。取消延期只取消截止。 */
export async function writeDateDraft(original: DateValues, draft: DateDraft, ports: {
  plan(date: string | null): Promise<boolean>
  reminder(value: string | null): Promise<boolean>
  due(value: string | null): Promise<boolean>
  delay(value: string | null): void
}): Promise<boolean> {
  const old = dateDraft(original)
  const moved = old.planDate !== draft.planDate
  if (moved && !await ports.plan(draft.planDate)) return false
  const afterPlan = changePlan(old, draft.planDate)
  // core 的「清安排日」保持提醒，UI 的「以后再说」负责另写清提醒。
  const actualReminder = moved ? afterPlan.remindAt : old.remindAt
  if ((draft.remindAt && Date.parse(draft.remindAt)) !== (actualReminder && Date.parse(actualReminder))
    && !await ports.reminder(draft.remindAt)) return false
  if (old.dueAt !== draft.dueAt) {
    if (old.dueAt && (!draft.dueAt || draft.dueAt > old.dueAt)) ports.delay(draft.dueAt)
    else if (!await ports.due(draft.dueAt)) return false
  }
  return true
}
