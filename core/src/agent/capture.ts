import { parseCapture } from '../capture/parse.ts'
import { businessDateTimeParts } from '../domain/date.ts'
import type { Clock } from '../service/items.ts'
import { object, str, optional, oneOf, ValidationError } from '../validate.ts'

/** 规则和语料原样保留；接口只投影公开字段，不带本机状态。 */
export function previewCapture(raw: unknown, clock: Clock) {
  const p = object({ text: str({ min: 1, max: 5000 }), domain: optional(oneOf(['work', 'daily'])) })(raw)
  if (!p.text.trim()) throw new ValidationError('text', '请输入随手记内容')
  const now = businessDateTimeParts(clock.nowMs())
  const drafts = parseCapture(p.text, { today: clock.today(), now: `${String(now.hour).padStart(2, '0')}:${String(now.minute).padStart(2, '0')}`, side: p.domain ?? 'all' })
  if (!drafts.length || drafts.length > 50) throw new ValidationError('text', '一次随手记须为 1 到 50 条')
  return drafts.map(d => ({ ...d,
    type: ({ WORK_TASK: 'task', SITE_ISSUE: 'issue', WORK_NOTE: 'record' } as const)[d.type],
    category: d.category ?? null, dueAt: d.due, remindAt: d.remind ? `${d.remind.date} ${d.remind.time}` : null,
    businessDate: d.date ?? clock.today(),
    unsure: !!(d.categoryUnsure || d.domainUnsure || d.planDateUnsure || d.dueUnsure || d.remindUnsure || d.dateUnsure),
  }))
}
