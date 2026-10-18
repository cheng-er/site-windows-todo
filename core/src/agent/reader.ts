import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { Clock, ItemService } from '../service/items.ts'
import type { Item } from '../types.ts'
import { DomainError } from '../domain/item.ts'
import { addDays, businessDateTimeParts, isDateKey, parseReminderInstant } from '../domain/date.ts'
import { inDayCarried, inDayTodo, inDayFresh, inDayDone } from '../domain/day-pools.ts'
import { RpcError } from '../errors.ts'
import { object, str, oneOf, optional, int, ValidationError } from '../validate.ts'
import { previewCapture } from './capture.ts'
import type { PhotoCacheStatus } from '../photo-cache.ts'

export const READ_METHODS = ['meta.revision', 'overview', 'items.list', 'items.get', 'items.search', 'stats', 'capture.preview'] as const
const typeMap = { WORK_TASK: 'task', SITE_ISSUE: 'issue', WORK_NOTE: 'record' } as const
const statusMap = { OPEN: 'open', FOLLOW_UP: 'follow', DONE: 'done' } as const
const date = (raw: unknown): string => {
  if (typeof raw !== 'string' || !isDateKey(raw)) throw new ValidationError('', '要求有效业务日 YYYY-MM-DD')
  return raw
}
const limit = optional(int({ min: 1, max: 100 }))
const listParams = object({
  view: oneOf(['today', 'tasks', 'issues', 'records', 'all']),
  domain: optional(oneOf(['work', 'daily', 'all'])),
  status: optional(oneOf(['open', 'follow', 'done'])), dueFrom: optional(date), dueTo: optional(date),
  tag: optional(str({ max: 200 })), category: optional(oneOf(['安全', '质量', '进度', '协调'])),
  severity: optional(oneOf(['high', 'mid', 'low'])), q: optional(str({ max: 200 })),
  limit, cursor: optional(str({ max: 2048 })),
})

export const FIELD_NOTES = {
  type: 'task 是待办，issue 是问题，record 是记录；记录不参与完成和今天分组。',
  status: 'open 未处理，follow 跟进中，done 已完成（问题为已闭环）。',
  domain: 'work 工程，daily 日常；问题只能归工程。',
  dueAt: '截止业务日，不是提醒时刻；未完成且早于今天才算逾期。',
  planDate: '安排在哪个业务日做；对应闪记的哪天做。',
  remindAt: '按闪记设置的时区表示的提醒时间 YYYY-MM-DD HH:mm。',
  businessDate: '事项归属的业务日，时间跨度和 week 统计按此字段。',
  doneDate: '当前完成状态的最后状态变更业务日；未完成为空。',
  timeline: '事项历史；delay 条目的 text 保留结构化延期原因及说明。',
  photos: '摘要为照片数量；详情为从 0 开始的序号及缓存状态，不触发下载。photos.get 按事项编号和序号只读缩图。',
  steps: '列表是完成数和总数；详情为步骤文字和完成状态。',
  today: 'carried 旧安排未到期；today 今天安排或已到期；fresh 当天新记未安排未到期；doneToday 沿用安排日或当天到期完成规则。',
  recent: '近七天含今天；新建按创建时刻，完成按当前 DONE 的状态时刻，延期按时间线事件计数。',
} as const
export const WRITE_RULES = ['不能删除', '截止往后挪要写延期原因', 'AI 写入可撤销'] as const

/** 明确投影，避免服务层将来新增本机路径或写入令牌时顺带暴露。 */
export function itemSummary(it: Item, today: string) {
  const parts = it.remindAt ? parseReminderInstant(it.remindAt) : null
  const reminder = parts === null ? null : businessDateTimeParts(parts)
  const repeat = it.repeat
  return {
    id: it.id, type: typeMap[it.type], title: it.text, status: statusMap[it.status], domain: it.domain,
    dueAt: it.dueAt ?? null, planDate: it.myDayDate ?? null,
    remindAt: reminder ? `${reminder.date} ${String(reminder.hour).padStart(2, '0')}:${String(reminder.minute).padStart(2, '0')}` : null,
    priority: it.priority ?? 'normal', severity: it.severity ?? null, category: it.category ?? null,
    steps: { done: (it.steps ?? []).filter(s => s.done).length, total: it.steps?.length ?? 0 },
    tags: [...it.tags], notePreview: (it.note ?? '').split(/\r?\n/, 1)[0] ?? '', photos: it.photos.length,
    repeat: !repeat ? null : repeat.kind === 'custom' ? `每 ${repeat.everyDays} 天`
      : ({ daily: '每天', weekly: '每周', monthly: '每月', yearly: '每年' } as const)[repeat.kind],
    businessDate: it.businessDate, doneDate: it.status === 'DONE' ? businessDateTimeParts(it.statusUpdatedAtMs).date : null,
    overdueDays: it.type !== 'WORK_NOTE' && it.status !== 'DONE' && it.dueAt && it.dueAt < today
      ? Math.round((Date.parse(today) - Date.parse(it.dueAt)) / 864e5) : 0,
  }
}

export class AgentReader {
  readonly #items: Pick<ItemService, 'list' | 'get' | 'search'>
  readonly #clock: Clock
  readonly #revision: () => number
  readonly #photoStatus: (ref: string) => PhotoCacheStatus
  readonly #cursorKey = randomBytes(32)

  constructor(items: Pick<ItemService, 'list' | 'get' | 'search'>, clock: Clock, revision: () => number, photoStatus: (ref: string) => PhotoCacheStatus = () => 'retry') {
    this.#items = items; this.#clock = clock; this.#revision = revision
    this.#photoStatus = photoStatus
  }

  dispatch(method: unknown, rawParams: unknown = {}): unknown {
    if (typeof method !== 'string' || !(READ_METHODS as readonly string[]).includes(method)) throw new RpcError('UNKNOWN_METHOD', '未知方法')
    try {
      const today = this.#clock.today()
      switch (method) {
        case 'capture.preview': return previewCapture(rawParams, this.#clock)
        case 'meta.revision': object({})(rawParams); return { revision: this.#revision() }
        case 'overview': object({})(rawParams); return this.#overview(today)
        case 'items.get': {
          const { id } = object({ id: str({ min: 1, max: 128 }) })(rawParams)
          const item = this.#items.get(id)
          return { ...itemSummary(item, today), note: item.note ?? '',
            photos: item.photos.map((ref, index) => ({ index, status: this.#photoStatus(ref) })),
            steps: (item.steps ?? []).map(s => ({ text: s.text, done: s.done })),
            timeline: item.timeline.map(t => ({ at: new Date(t.atMs).toISOString(), action: t.action, text: t.content })) }
        }
        case 'items.list': return this.#list(listParams(rawParams), today)
        case 'items.search': {
          const p = object({ q: str({ min: 1, max: 200 }), limit })(rawParams)
          return this.#search(p.q).slice(0, p.limit ?? 100).map(it => itemSummary(it, today))
        }
        case 'stats': {
          const p = object({ groupBy: oneOf(['status', 'category', 'domain', 'week']), from: optional(date), to: optional(date) })(rawParams)
          this.#range(p.from, p.to)
          const counts = new Map<string, number>()
          for (const it of this.#items.list()) {
            if ((p.from && it.businessDate < p.from) || (p.to && it.businessDate > p.to)) continue
            const d = new Date(`${it.businessDate}T00:00:00Z`).getUTCDay()
            const key = p.groupBy === 'week' ? addDays(it.businessDate, -((d + 6) % 7))
              : p.groupBy === 'status' ? statusMap[it.status] : (it[p.groupBy] ?? '未分类')
            counts.set(key, (counts.get(key) ?? 0) + 1)
          }
          return { groupBy: p.groupBy, counts: [...counts].toSorted(([a], [b]) => a.localeCompare(b)).map(([key, count]) => ({ key, count })) }
        }
      }
    } catch (e) {
      if (e instanceof RpcError) throw e
      if (e instanceof ValidationError) throw new RpcError('BAD_PARAMS', '参数不合法')
      if (e instanceof DomainError && e.code === 'NOT_FOUND') throw new RpcError('NOT_FOUND', '事项不存在')
      // 不把原异常写入接口日志，避免 SQL、文件路径或事项内容泄漏。
      throw new RpcError('INTERNAL', '内部错误')
    }
  }

  #search(q: string): Item[] {
    const hits = this.#items.search({ q, domain: 'all', includeDone: true }).hits
    return [...new Map(hits.map(h => [h.item.id, h.item])).values()]
  }

  #range(from?: string, to?: string): void {
    if (from && to && from > to) throw new RpcError('BAD_PARAMS', '日期范围倒置')
  }

  #list(p: ReturnType<typeof listParams>, today: string) {
    this.#range(p.dueFrom, p.dueTo)
    const matches = p.q ? new Set(this.#search(p.q).map(it => it.id)) : null
    const types = { tasks: 'WORK_TASK', issues: 'SITE_ISSUE', records: 'WORK_NOTE' } as const
    const items = this.#items.list().filter(it =>
      (p.view === 'all' || p.view === 'today' || it.type === types[p.view])
      && (!p.domain || p.domain === 'all' || it.domain === p.domain)
      && (!p.status || statusMap[it.status] === p.status)
      && (!p.dueFrom || (!!it.dueAt && it.dueAt >= p.dueFrom))
      && (!p.dueTo || (!!it.dueAt && it.dueAt <= p.dueTo))
      && (!p.tag || it.tags.includes(p.tag)) && (!p.category || it.category === p.category)
      && (!p.severity || it.severity === p.severity) && (!matches || matches.has(it.id)))
      .toSorted((a, b) => (a.dueAt ?? '9999-99-99').localeCompare(b.dueAt ?? '9999-99-99') || a.id.localeCompare(b.id))
    const project = (it: Item) => itemSummary(it, today)
    if (p.view === 'today') {
      if (p.cursor) throw new RpcError('BAD_PARAMS', '今天分组不使用游标')
      return { groups: { carried: items.filter(it => inDayCarried(it, today)).map(project),
        today: items.filter(it => inDayTodo(it, today, today)).map(project),
        fresh: items.filter(it => inDayFresh(it, today)).map(project),
        doneToday: items.filter(it => inDayDone(it, today)).map(project) } }
    }
    const { cursor, ...scope } = p
    // 游标只带筛选摘要，不携带查询原文；其长度不随中文或 JSON 转义增长。
    const signature = createHash('sha256').update(JSON.stringify([scope, today, this.#revision()])).digest('base64url')
    let offset = 0
    if (cursor) {
      try {
        const decoded = Buffer.from(cursor, 'base64url')
        const mac = decoded.subarray(0, 32), payload = decoded.subarray(32)
        const expected = createHmac('sha256', this.#cursorKey).update(payload).digest()
        if (mac.length !== 32 || !timingSafeEqual(mac, expected)) throw new Error()
        const value = JSON.parse(payload.toString('utf8')) as { offset: number; signature: string }
        if (value.signature !== signature || !Number.isSafeInteger(value.offset) || value.offset < 0) throw new Error()
        offset = value.offset
      } catch { throw new RpcError('BAD_PARAMS', '游标无效或数据已变化，请重新读取') }
    }
    const end = offset + (p.limit ?? 100)
    const payload = Buffer.from(JSON.stringify({ offset: end, signature }))
    const nextCursor = end < items.length ? Buffer.concat([createHmac('sha256', this.#cursorKey).update(payload).digest(), payload]).toString('base64url') : null
    return { items: items.slice(offset, end).map(project), nextCursor }
  }

  #overview(today: string) {
    const items = this.#items.list()
    const cube = new Map<string, { domain: string; type: string; status: string; count: number }>()
    const categories = new Map<string, number>(), tags = new Map<string, number>()
    const start = addDays(today, -6), end = addDays(today, 6)
    const recent = Array.from({ length: 7 }, (_, i) => ({ day: addDays(start, i), created: 0, done: 0, delayed: 0 }))
    for (const it of items) {
      const key = `${it.domain}:${it.type}:${it.status}`
      const cell = cube.get(key) ?? { domain: it.domain, type: typeMap[it.type], status: statusMap[it.status], count: 0 }
      cell.count++; cube.set(key, cell)
      if (it.type === 'SITE_ISSUE' && it.category) categories.set(it.category, (categories.get(it.category) ?? 0) + 1)
      for (const tag of new Set(it.tags)) tags.set(tag, (tags.get(tag) ?? 0) + 1)
      const created = businessDateTimeParts(it.createdAtMs).date
      const done = it.status === 'DONE' ? businessDateTimeParts(it.statusUpdatedAtMs).date : null
      for (const r of recent) { if (created === r.day) r.created++; if (it.type !== 'WORK_NOTE' && done === r.day) r.done++ }
      // 列表刻意不带时间线；通过已有详情服务读取，不能在接口层另拼 SQL。
      for (const t of this.#items.get(it.id).timeline) {
        if (t.action !== 'delay') continue
        const day = businessDateTimeParts(t.atMs).date
        const bucket = recent.find(r => r.day === day)
        if (bucket) bucket.delayed++
      }
    }
    const days = items.map(it => it.businessDate).toSorted()
    const active = items.filter(it => it.type !== 'WORK_NOTE' && it.status !== 'DONE')
    return { counts: [...cube.values()], today: active.filter(it => inDayTodo(it, today, today)).length,
      overdue: active.filter(it => it.dueAt && it.dueAt < today).length,
      dueWithin7Days: active.filter(it => it.dueAt && it.dueAt >= today && it.dueAt <= end).length,
      categories: [...categories].map(([category, count]) => ({ category, count })),
      tags: [...tags].toSorted(([a, x], [b, y]) => y - x || a.localeCompare(b)).slice(0, 20).map(([tag, count]) => ({ tag, count })),
      businessDateRange: { from: days[0] ?? null, to: days.at(-1) ?? null }, recent, fieldNotes: FIELD_NOTES, rules: WRITE_RULES }
  }
}
