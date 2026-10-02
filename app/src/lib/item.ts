/* 事项级领域逻辑。纯函数，不碰 React、不碰存储——将来直接搬到主进程复用。 */

import type { CanonicalStatus, Item, RepeatRule, TimelineEntry } from '../types'
import { STATUS_LABEL } from '../types'
import {
  businessDateTimeParts, businessReminderInstant, parseReminderInstant,
} from '@core/domain/date.ts'
import { addDays, addMonths, dayLabel, md, today } from './date'

let seq = 0
const uid = () => `t${Date.now().toString(36)}${(seq++).toString(36)}`

function push(item: Item, action: TimelineEntry['action'], content: string): TimelineEntry[] {
  return [...item.timeline, { id: uid(), atMs: Date.now(), action, content }]
}

/** 叫法（修复单 6-4）：待办说「完成」，问题说「闭环」；记录没有完成这个状态。
 *  统计口径不变：闭环 = 待办做完 + 问题关掉。 */
export type DoneWord = '完成' | '闭环'
export const doneWord = (type: Item['type']): DoneWord => (type === 'SITE_ISSUE' ? '闭环' : '完成')

export const repeatLabel = (r: RepeatRule): string =>
  r.kind === 'daily' ? '每天'
  : r.kind === 'weekly' ? '每周'
  : r.kind === 'monthly' ? '每月'
  : r.kind === 'yearly' ? '每年'
  : `每 ${r.everyDays} 天`

/** 按重复规则推进一次。基准是「已到期的那一天和今天里较晚的一个」——
 *  离线几天回来只算下一次，不补历史实例（Todoist / MS To Do 的做法）。 */
export function advanceDue(due: string | undefined, rule: RepeatRule): string {
  const base = due && due > today() ? due : today()
  switch (rule.kind) {
    case 'daily':   return addDays(base, 1)
    case 'weekly':  return addDays(base, 7)
    case 'monthly': return addMonths(base, 1)
    case 'yearly':  return addMonths(base, 12)
    case 'custom':  return addDays(base, Math.max(1, rule.everyDays))
  }
}

/** 点圆圈。
 *  - 普通事项：OPEN/FOLLOW_UP ⇄ DONE，可撤销，不填结果、不二次确认
 *  - 带重复的待办：完成时不落 DONE，而是把 due 推到下一次并回到未闭环，id 不变
 *  记录（WORK_NOTE）不该走到这里——它没有圆圈。 */
export function toggleDone(item: Item): Item {
  const now = Date.now()

  if (item.status !== 'DONE' && item.repeat && item.type === 'WORK_TASK') {
    const next = advanceDue(item.dueAt, item.repeat)
    return {
      ...item,
      dueAt: next,
      updatedAtMs: now,
      // 重复推进不是生命周期变化，不抬 statusUpdatedAtMs
      steps: item.steps?.map(s => ({ ...s, done: false })),
      timeline: push(item, 'status', `完成一次，下次 ${next}`),
    }
  }

  const to = item.status === 'DONE' ? 'OPEN' : 'DONE'
  return {
    ...item,
    status: to,
    updatedAtMs: now,
    statusUpdatedAtMs: now, // 撤销也要抬升，否则同步侧会被旧戳盖回去
    timeline: push(item, 'status', to === 'DONE' ? '闭环' : '撤销闭环'),
  }
}

/** 显式设状态。三态都能到——手机端会发 FOLLOW_UP 过来，界面必须够得着。
 *  任何生命周期变化都抬 statusUpdatedAtMs，它独立于 updatedAtMs（协议要求）。 */
export function setStatus(item: Item, to: CanonicalStatus): Item {
  if (item.status === to) return item
  const now = Date.now()
  return {
    ...item,
    status: to,
    updatedAtMs: now,
    statusUpdatedAtMs: now,
    timeline: push(item, 'status', `状态改为${STATUS_LABEL[to]}`),
  }
}

export function setField<K extends keyof Item>(item: Item, key: K, value: Item[K]): Item {
  return { ...item, [key]: value, updatedAtMs: Date.now() }
}

/** 「安排在这一天」。安排日就是 my_day_date——普通日期语义，
 *  不再「次日自动失效」（P1 批次 4）。判定用业务日，不看机器时区。 */
export function isInMyDay(item: Item, day = today()): boolean {
  return item.myDayDate === day
}

/** 没排在今天就排到今天；排在今天就撤成「不安排」。 */
export function toggleMyDay(item: Item): Item {
  return { ...item, myDayDate: isInMyDay(item) ? undefined : today(), updatedAtMs: Date.now() }
}

/** 安排日的短标签：今天 / 明天 / `10/5 周一`（修复单 6-1 统一写法）；没安排 → null。 */
export function planLabel(d: string | undefined, t = today()): string | null {
  if (!d) return null
  if (d === t) return '今天'
  if (d === addDays(t, 1)) return '明天'
  return dayLabel(d, t)
}

/** 提醒落在哪个业务日；没有或解析不出 → null。 */
export function reminderDay(item: Item): string | null {
  if (!item.remindAt) return null
  const inst = parseReminderInstant(item.remindAt)
  return inst === null ? null : businessDateTimeParts(inst).date
}

/** 改安排日的乐观补丁——和 core domain 的 setPlanDate 同一份规则：
 *  提醒在原安排日那天的跟着挪（钟点不变），其余不动。权威结果以 main 返回为准。 */
export function planDatePatch(item: Item, date: string | undefined): Item {
  const next: Partial<Item> = { myDayDate: date, updatedAtMs: Date.now() }
  if (date && item.myDayDate) {
    const day = reminderDay(item)
    if (day && day === item.myDayDate && item.remindAt) {
      const inst = parseReminderInstant(item.remindAt)
      if (inst !== null) {
        const at = businessDateTimeParts(inst)
        next.remindAt = businessReminderInstant(date, at.hour, at.minute)
      }
    }
  }
  return { ...item, ...next, timeline: push(item, 'note', date ? `安排日改为 ${date}` : '改为不安排') }
}


export function remindOffPlan(item: Item): boolean {
  const day = reminderDay(item)
  return !!day && day !== item.myDayDate
}

/** 日期小标：正常提醒合并哪天做；例外保持两个真实日子。 */
export function whenChip(item: Item, viewDay?: string): { key: string; label: string; icon: 'sun' | 'bell' }[] {
  const day = reminderDay(item)
  const p = item.remindAt ? parseReminderInstant(item.remindAt) : null
  const off = !!day && day !== item.myDayDate
  const result: { key: string; label: string; icon: 'sun' | 'bell' }[] = []
  if (item.myDayDate && (off || (!day && viewDay !== item.myDayDate))) {
    result.push({ key: 'plan', label: planLabel(item.myDayDate)!, icon: 'sun' })
  }
  if (p !== null && day) {
    const parts = businessDateTimeParts(p)
    const hm = `${parts.hour}:${String(parts.minute).padStart(2, '0')}`
    const prefix = !off && viewDay === item.myDayDate ? '' : off ? md(day) : day === today() ? '今天' : day === addDays(today(), 1) ? '明天' : md(day)
    result.push({ key: 'rm', label: `${prefix ? prefix + ' ' : ''}${hm}`, icon: 'bell' })
  }
  return result
}

export function inDayTodo(item: Item, day: string, t = today()): boolean {
  return item.type !== 'WORK_NOTE' && item.status !== 'DONE'
    && (item.myDayDate === day || (!!item.dueAt && (day === t ? item.dueAt <= day : day > t && item.dueAt === day)))
}
export function inDayDone(item: Item, day: string): boolean {
  return item.type !== 'WORK_NOTE' && item.status === 'DONE'
    && (item.myDayDate === day || (!!item.dueAt && item.dueAt <= day && businessDateTimeParts(item.statusUpdatedAtMs).date === day))
}

/** `9/28` 式短日期，跨年带年份（实现在 lib/date，这里转出去给老调用处用）。 */
export { md }

/* ── 延期（P1 批次 4 阶段 B，任务单 §3.5）──────────────────── */

/** 快捷原因。选「其他」或没选 → 必须写自由说明（domain 同一条规则）。 */
export const DELAY_REASONS = ['等材料', '等别人回复', '天气', '图纸变更', '插了急事', '其他'] as const

/** 延期记录：timeline 里 action='delay' 的那条，content 是结构化 JSON。 */
export interface DelayRecord {
  fromDue: string
  toDue: string | null
  reason: string | null
  note: string
  trigger: 'plan' | 'due'
}

export function delayOf(content: string): DelayRecord | null {
  try {
    const c = JSON.parse(content) as Record<string, unknown>
    if (typeof c['fromDue'] !== 'string') return null
    return {
      fromDue: c['fromDue'],
      toDue: typeof c['toDue'] === 'string' ? c['toDue'] : null,
      reason: typeof c['reason'] === 'string' ? c['reason'] : null,
      note: typeof c['note'] === 'string' ? c['note'] : '',
      trigger: c['trigger'] === 'plan' ? 'plan' : 'due',
    }
  } catch { return null }
}

/** 改截止日构不构成延期：原就有截止日，往后改或清空（提前、不变都不是）。 */
export function isDelayDue(item: Item, due: string | null | undefined): boolean {
  return !!item.dueAt && (due === null || due === undefined || due > item.dueAt)
}

/** `items.delay` 的入参（与 core DelayArgs 同形，app 侧不引 core 的内部类型）。 */
export interface DelayInput {
  trigger: 'plan' | 'due'
  toDue: string | null
  planDate?: string | null
  reason: string | null
  note: string
}

/** 延期确认的乐观补丁——和 core domain 的 delay 同一份规则
 *  （截止日、plan 支路的安排日与提醒平移）。延期记录本身等权威返回——
 *  `items.delays` 那一路会随后刷新。 */
export function delayPatch(item: Item, args: DelayInput): Item {
  const next: Partial<Item> = { dueAt: args.toDue ?? undefined, updatedAtMs: Date.now() }
  if (args.trigger === 'plan' && args.planDate) {
    next.myDayDate = args.planDate
    const day = reminderDay(item)
    if (day && day === item.myDayDate && item.remindAt) {
      const inst = parseReminderInstant(item.remindAt)
      if (inst !== null) {
        const at = businessDateTimeParts(inst)
        next.remindAt = businessReminderInstant(args.planDate, at.hour, at.minute)
      }
    }
  }
  const content = JSON.stringify({
    fromDue: item.dueAt ?? null, toDue: args.toDue,
    reason: args.reason, note: args.note.trim(), trigger: args.trigger,
  })
  return { ...item, ...next, timeline: push(item, 'delay', content) }
}

/** 四象限的格号：1 重要且紧急 / 2 重要不紧急 / 3 紧急不重要 / 4 不重要不紧急。
 *  紧急 = 截止日不晚于明天（含已逾期）；**没截止日就不紧急**。
 *  重要 = 高优先级。「我的一天」的组序和四象限页共用这一个判定，
 *  两边永远是同一条规则，不存在各自实现再漂移的余地（任务单 §3.1）。 */
export function quadrant(it: Item, t = today()): 1 | 2 | 3 | 4 {
  const important = it.priority === 'high'
  const urgent = !!it.dueAt && it.dueAt <= addDays(t, 1)
  return important && urgent ? 1 : important ? 2 : urgent ? 3 : 4
}

/** 「要做」的排序：重要且紧急 → 重要 → 紧急 → 其他。
 *  组序就是 quadrant() 的格号序——四象限页每一格内的排序也用它。 */
export function myDaySort(list: Item[], t = today()): Item[] {
  return [...list].sort((a, b) =>
    quadrant(a, t) - quadrant(b, t)
    || (a.dueAt ?? '9999-12-31').localeCompare(b.dueAt ?? '9999-12-31')
    || a.createdAtMs - b.createdAtMs)
}

/** 归属标签（眉题、分段选择共用）。`all` 是「两边一起看」，不是库里的第三值。 */
export const DOMAIN_LABEL: Record<'work' | 'daily' | 'all', string> = {
  work: '工程', daily: '日常', all: '全部',
}
export type DomainSel = keyof typeof DOMAIN_LABEL

export function newItem(type: Item['type'], text: string): Item {
  const now = Date.now()
  const t = today()
  return {
    id: `pc-${now.toString(36)}${(seq++).toString(36)}`,
    type,
    status: 'OPEN',
    createdBy: 'pc',
    text,
    businessDate: t,
    createdAtMs: now,
    updatedAtMs: now,
    statusUpdatedAtMs: now,
    photos: [],
    tags: [],
    domain: 'work',
    // 问题分类必填（协议要求），新建时先给个默认值，详情面板里能改
    category: type === 'SITE_ISSUE' ? '安全' : undefined,
    severity: type === 'SITE_ISSUE' ? 'mid' : undefined,
    steps: type === 'WORK_TASK' ? [] : undefined,
    timeline: [{ id: uid(), atMs: now, action: 'create', content: '创建' }],
  }
}
