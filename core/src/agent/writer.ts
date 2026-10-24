import { randomUUID } from 'node:crypto'
import type { Db } from '../db.ts'
import type { Clock, ItemService } from '../service/items.ts'
import { DomainError, type ItemPatch } from '../domain/item.ts'
import { isDateKey, businessReminderInstant } from '../domain/date.ts'
import { ISSUE_CATEGORIES } from '../types.ts'
import { object, str, oneOf, optional, nullable, arrayOf, int, bool, ValidationError } from '../validate.ts'
import { patchFields, reminderValue, aiEnvelope } from '../item-params.ts'
import { RpcError, type RpcErrorCode } from '../errors.ts'
import { itemSummary } from './reader.ts'
import { DELAY_REASONS, isDelayDue } from '../domain/delay.ts'
import { previewCapture } from './capture.ts'
export { DELAY_REASONS } from '../domain/delay.ts'

export const WRITE_METHODS = ['items.create', 'items.patch', 'items.setDue', 'items.setPlanDate',
  'items.setStatus', 'items.setDomain', 'records.add', 'ai.ops', 'ai.undo', 'items.capture'] as const
const id = str({ min: 1, max: 128 })
const ids = arrayOf(id, { max: 50 })
const date = (raw: unknown): string => {
  if (typeof raw !== 'string' || !isDateKey(raw)) throw new ValidationError('', '要求有效业务日 YYYY-MM-DD')
  return raw
}
const steps = arrayOf(object({ text: str({ max: 500 }), done: bool() }), { max: 200 })
const tags = arrayOf(str({ min: 1, max: 40 }), { max: 50 })
const NOTE_UNDO_REASON = '这一批涉及笔记，请在闪记里撤销'
/** 本机工具的无偏移时间按设置时区解释；不改同步协议的东八区兜底。 */
const agentReminder = (raw: unknown): string => {
  const value = str({ max: 40 })(raw)
  const local = /^(\d{4}-\d{2}-\d{2}) (\d{2}):(\d{2})$/.exec(value)
  if (!local) return reminderValue(value)
  reminderValue(value) // 沿用真实性与钟点范围校验。
  return businessReminderInstant(local[1]!, Number(local[2]), Number(local[3]))
}
const patch = object({ id, title: optional(str({ max: 5000 })), note: optional(str({ max: 20000 })),
  priority: optional(oneOf(['high', 'normal'])), steps: optional(steps), tags: optional(tags),
  remindAt: optional(nullable(agentReminder)), category: optional(oneOf(ISSUE_CATEGORIES)),
  severity: optional(oneOf(['high', 'mid', 'low'])) })
const create = object({ type: oneOf(['task', 'issue', 'record']), title: str({ min: 1, max: 5000 }),
  dueAt: optional(date), planDate: optional(date), domain: optional(oneOf(['work', 'daily'])),
  category: optional(oneOf(ISSUE_CATEGORIES)), severity: optional(oneOf(['high', 'mid', 'low'])),
  note: optional(str({ max: 20000 })), steps: optional(steps), tags: optional(tags), remindAt: optional(agentReminder) })

/** 本机接口独立白名单；仅调用服务，不把通用 RPC（尤其删除）转发给工具。 */
export class AgentWriter {
  readonly #db: Db
  readonly #items: ItemService
  readonly #clock: Clock
  readonly #changed: () => void
  constructor(db: Db, items: ItemService, clock: Clock, changed: () => void) {
    this.#db = db; this.#items = items; this.#clock = clock; this.#changed = changed
  }

  dispatch(method: unknown, params: unknown = {}, actor?: unknown): unknown {
    if (typeof method !== 'string' || !(WRITE_METHODS as readonly string[]).includes(method)) throw new RpcError('UNKNOWN_METHOD', '未知方法')
    try {
      if (method === 'ai.ops') return this.#items.aiOps(object({ limit: optional(int({ min: 0, max: 100 })) })(params).limit)
        .map(op => this.#involvesNotes(op.opId) ? { ...op, status: 'blocked', canUndo: false, reason: NOTE_UNDO_REASON } : op)
      if (method === 'ai.undo') {
        const p = object({ opId: id })(params)
        if (this.#involvesNotes(p.opId)) throw new RpcError('BAD_PARAMS', NOTE_UNDO_REASON)
        const result = this.#items.undoAi(p.opId)
        if (result.undone) this.#changed()
        return result
      }
      const a = actor && typeof actor === 'object' && !Array.isArray(actor) ? actor as Record<string, unknown> : {}
      const ai = aiEnvelope({ opId: a.opId === undefined ? randomUUID() : a.opId,
        provider: a.client === undefined ? 'unknown' : a.client, model: a.model === undefined ? 'unknown' : a.model })
      const before = this.#items.revision
      let items, updated: number | undefined
      switch (method) {
        case 'items.capture': {
          const drafts = previewCapture(params, this.#clock)
          items = this.#items.createDrafts(drafts.map(d => ({
            type: ({ task: 'WORK_TASK', issue: 'SITE_ISSUE', record: 'WORK_NOTE' } as const)[d.type],
            text: d.title, domain: d.domain, ...(d.category ? { category: d.category } : {}),
            ...(d.type !== 'record' && d.dueAt ? { dueAt: d.dueAt } : {}),
            ...(d.planDate ? { planDate: d.planDate } : {}),
            ...(d.remindAt ? { remindAt: agentReminder(d.remindAt) } : {}), businessDate: d.businessDate,
          })), undefined, ai, { preserveCaptureState: true }).items
          break
        }
        case 'items.create': {
          const p = create(params)
          if (p.type === 'record' && p.dueAt) throw new DomainError('BAD_FIELD', '记录不能有截止日')
          if (p.type === 'issue' && p.domain === 'daily') throw new DomainError('BAD_FIELD', '问题只能归工程')
          if (p.type !== 'issue' && p.category) throw new DomainError('BAD_FIELD', '只有问题才有分类')
          const { title, type, planDate, steps: inputSteps, ...rest } = p
          items = [this.#items.create({ ...rest, type: ({ task: 'WORK_TASK', issue: 'SITE_ISSUE', record: 'WORK_NOTE' } as const)[type],
            text: title, ...(planDate ? { myDayDate: planDate } : {}),
            ...(inputSteps ? { steps: inputSteps.map(s => ({ ...s, id: randomUUID() })) } : {}) }, ai).item]
          break
        }
        case 'records.add': {
          const p = object({ text: str({ min: 1, max: 5000 }), date: optional(date) })(params)
          items = [this.#items.create({ type: 'WORK_NOTE', text: p.text, ...(p.date ? { businessDate: p.date } : {}) }, ai).item]
          break
        }
        case 'items.patch': {
          const { id: itemId, title, steps: inputSteps, ...rest } = patch(params)
          const mapped = patchFields({ id: itemId, ...rest, ...(title !== undefined ? { text: title } : {}),
            ...(inputSteps ? { steps: inputSteps.map(s => ({ ...s, id: randomUUID() })) } : {}) })
          const { id: _, ...fields } = mapped
          items = [this.#items.patch(itemId, fields as ItemPatch, ai).item]
          break
        }
        case 'items.setDue': {
          const p = object({ id, dueAt: nullable(date), delayReason: optional(oneOf(DELAY_REASONS)), delayNote: optional(str({ max: 2000 })) })(params)
          const current = this.#items.get(p.id)
          if (current.type === 'WORK_NOTE') throw new DomainError('BAD_FIELD', '记录不能有截止日')
          if (isDelayDue(current, p.dueAt)) {
            if (!p.delayReason || (p.delayReason === '其他' && !p.delayNote?.trim())) {
              throw new RpcError('DELAY_REASON_REQUIRED', `请填写延期原因（${DELAY_REASONS.join('、')}）；其他原因须补充说明`)
            }
            items = [this.#items.delay(p.id, { trigger: 'due', toDue: p.dueAt, reason: p.delayReason, note: p.delayNote ?? '' }, ai).item]
          } else items = [this.#items.patch(p.id, { dueAt: p.dueAt }, ai).item]
          break
        }
        case 'items.setPlanDate': {
          const p = object({ ids, date: nullable(date) })(params)
          const result = this.#items.setMany(p.ids, { date: p.date }, ai)
          items = result.items; updated = result.updated; break
        }
        case 'items.setStatus': {
          const p = object({ ids, status: oneOf(['open', 'follow', 'done']) })(params)
          const result = this.#items.setMany(p.ids, { status: ({ open: 'OPEN', follow: 'FOLLOW_UP', done: 'DONE' } as const)[p.status] }, ai)
          items = result.items; updated = result.updated; break
        }
        case 'items.setDomain': {
          const p = object({ ids, domain: oneOf(['work', 'daily']) })(params)
          const result = this.#items.setMany(p.ids, { domain: p.domain }, ai)
          items = result.items; updated = result.updated; break
        }
      }
      if (this.#items.revision !== before) this.#changed()
      return { opId: ai.opId, ...(updated !== undefined ? { updated } : {}), items: items!.map(it => itemSummary(it, this.#clock.today())) }
    } catch (error) {
      if (error instanceof RpcError) throw error
      if (error instanceof ValidationError) throw new RpcError('BAD_PARAMS', error.message)
      if (error instanceof DomainError && ['BAD_FIELD', 'NOT_FOUND', 'NOT_CLOSABLE', 'NO_CHANGE', 'FORBIDDEN'].includes(error.code)) {
        throw new RpcError(error.code as RpcErrorCode, error.message)
      }
      throw new RpcError('INTERNAL', '内部错误')
    }
  }

  /** HTTP / MCP 共用边界；旧事项写入只记 edit_log，不登记 op_batches。
   * 不依赖可选笔记服务；关联已移除或批次只剩审计/元数据时仍整体拒绝。 */
  #involvesNotes(opId: string): boolean {
    return !!this.#db.get(`SELECT 1 WHERE
      EXISTS (SELECT 1 FROM op_batches WHERE id=? OR undo_batch_id=?) OR
      EXISTS (SELECT 1 FROM note_edit_log WHERE batch_id=?) OR
      EXISTS (SELECT 1 FROM note_links WHERE batch_id=?) OR
      EXISTS (SELECT 1 FROM request_keys WHERE batch_id=?) OR
      EXISTS (SELECT 1 FROM note_edit_log e, json_tree(e.meta) j
        WHERE j.key IN ('opId','batchId','batch_id','undoBatchId') AND j.atom=?) OR
      EXISTS (SELECT 1 FROM op_batches b, json_tree(b.meta) j
        WHERE j.key IN ('opId','batchId','batch_id','undoBatchId') AND j.atom=?)`,
    opId, opId, opId, opId, opId, opId, opId)
  }
}
