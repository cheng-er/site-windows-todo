import { businessDateTimeParts, businessReminderInstant, parseReminderInstant, reminderForPlan } from '@core/domain/date.ts'

/** 三扇窗口共用的日期草稿；只表达界面模型，不改变存储协议。 */
export interface DateDraft {
  planDate: string | null
  remindAt: string | null
  dueAt: string | null
  preserveReminder: boolean
}
export type DateValues = { myDayDate?: string | null; remindAt?: string | null; dueAt?: string | null }
export type DateField = 'planDate' | 'remindAt' | 'dueAt'
export const DATE_FIELDS: readonly DateField[] = ['planDate', 'remindAt', 'dueAt']

/** 打开时的原值、用户编辑、写入回执和最新保存值各自独立，重试不依赖查询刷新。 */
export interface DateEditContext extends DateValues {
  edited: Set<DateField>
  written: Partial<Pick<DateDraft, DateField>>
  saved: DateDraft
  changedElsewhere: Set<DateField>
}
export function dateEditContext(item: DateValues, initialDraft?: DateDraft): DateEditContext {
  const saved = dateDraft(item)
  // 提醒卡的初始建议也是本次提交意图，普通面板未编辑字段仍取最新保存值。
  const edited = new Set(DATE_FIELDS.filter(field => initialDraft && !sameDateField(field, initialDraft, saved)))
  return { ...item, edited, written: {}, saved, changedElsewhere: new Set() }
}
export function sameDateField(field: DateField, a: DateDraft, b: DateDraft): boolean {
  return field === 'remindAt' ? (a.remindAt && Date.parse(a.remindAt)) === (b.remindAt && Date.parse(b.remindAt)) : a[field] === b[field]
}
export function observeSavedDates(edit: DateEditContext, item: DateValues) {
  const next = dateDraft(item)
  for (const field of DATE_FIELDS) if (!sameDateField(field, edit.saved, next)) edit.changedElsewhere.add(field)
  edit.saved = next
}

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
  return { ...draft, planDate,
    remindAt: reminderForPlan(draft.remindAt, draft.preserveReminder ? null : draft.planDate, planDate) ?? null,
    preserveReminder: !!planDate && draft.preserveReminder }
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
  const actualReminder = moved ? afterPlan.remindAt : old.remindAt
  if ((draft.remindAt && Date.parse(draft.remindAt)) !== (actualReminder && Date.parse(actualReminder))
    && !await ports.reminder(draft.remindAt)) return false
  if (old.dueAt !== draft.dueAt) {
    if (old.dueAt && (!draft.dueAt || draft.dueAt > old.dueAt)) ports.delay(draft.dueAt)
    else if (!await ports.due(draft.dueAt)) return false
  }
  return true
}

/** 未编辑字段取最新保存值；每个成功步骤立即记回执，失败后的再编辑仍以实际落库值为准。 */
export async function writeEditedDateDraft(latest: DateValues, draft: DateDraft, edit: DateEditContext,
  ports: Parameters<typeof writeDateDraft>[2]): Promise<boolean> {
  observeSavedDates(edit, latest)
  const merged = { ...edit.saved }
  for (const field of edit.edited) merged[field] = draft[field]
  merged.preserveReminder = reminderException(merged) !== null
  return writeDateDraft(latest, merged, {
    plan: async date => {
      if (!await ports.plan(date)) return false
      const previous = edit.saved
      edit.saved = changePlan(previous, date)
      edit.written.planDate = date
      if (!sameDateField('remindAt', previous, edit.saved)) edit.written.remindAt = edit.saved.remindAt
      return true
    },
    reminder: async remindAt => {
      if (!await ports.reminder(remindAt)) return false
      edit.saved = { ...edit.saved, remindAt }; edit.written.remindAt = remindAt
      return true
    },
    due: async dueAt => {
      if (!await ports.due(dueAt)) return false
      edit.saved = { ...edit.saved, dueAt }; edit.written.dueAt = dueAt
      return true
    },
    delay: ports.delay,
  })
}
