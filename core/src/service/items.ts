/* 事项服务 —— 用例编排：事务 ＋ 数据库
 *
 * 这一层**不知道 IPC，也不知道 HTTP**（`docs/architecture/01-架构-进程分工与传输壳.md` §3.1）。
 * 两个传输壳调的是同一个它，所以业务逻辑只有一份。
 *
 * 每个写方法的事务边界固定：
 *     校验 → 开事务 → items / timeline / edit_log / sync_outbox → commit → （由上层广播）
 * **事务里不等任何网络 I/O。** WebDAV 那一路靠 sync_outbox 解耦，在事务外跑。
 */

import type { Db } from '../db.ts'
import { isDeepStrictEqual } from 'node:util'
import { createHash } from 'node:crypto'
import type {
  Item, TimelineEntry, CanonicalStatus, BatchOp, ItemDomain, Priority,
  SearchParams, SearchResult, CaptureDraftInput, DoneToken, UndoDoneResult,
} from '../types.ts'
import { CAPTURE_BATCHES_KEEP, META_CAPTURE_BATCHES, META_CAPTURE_STATE } from '../types.ts'
import { searchItems } from './search.ts'
import type { Env, ItemChange } from '../domain/item.ts'
import {
  DomainError, toggleDone, setStatus, toggleMyDay, setPlanDate, setDomain,
  patchItem, newItem, deleteItem, delay, type DelayArgs, type ItemPatch,
} from '../domain/item.ts'
import { rowToItem, FIELD_TO_COLUMN, toSqlValue, toLogValue, LOCAL_UPDATED_PROJECTION, type ItemRow } from './mapper.ts'
import { isDateKey, normalizeReminderInstant } from '../domain/date.ts'

/** 时钟与 id 生成器由外部注入。
 *  **domain 和 service 自己都不产生时间戳和 id**——那是单写者的铸造权，
 *  统一从这里进来，测试可以给死值。 */
export interface Clock {
  nowMs(): number
  today(): string
}

export interface Ids {
  /** 事项 id */
  item(): string
  /** 时间线条目 id */
  timeline(): string
  /** 一次写操作的批次号，用来把 edit_log 里同一次操作的多行串起来 */
  batch(): string
}

export interface ServiceDeps {
  db: Db
  clock: Clock
  ids: Ids
}

/** 一次写操作的结果。**权威版本在这里**——renderer 的乐观值只用于显示。 */
export interface WriteResult {
  item: Item
  /** 单调递增，广播时带上；订阅方发现跳号就全量重拉 */
  revision: number
}

/** 用户确认的 AI 操作来源；只由 RPC 剥离信封后显式传入，不用全局可变上下文。 */
export interface AiOrigin {
  opId: string
  provider: string
  model: string
}

interface AuditContext {
  source: 'ui' | 'ai'
  batchId: string
  result?: string
}

interface AiEdit {
  id: number
  item_id: string
  field: string | null
  op: string
  old_value: string | null
  new_value: string | null
  result: string | null
}

type AiUnavailableReason = 'invalid_audit' | 'unsupported_field' | 'missing_create_snapshot'
type CreationValues = Record<string, string | number | null>

interface AiAuditData {
  provider: string
  model: string
  initial?: CreationValues
  timelineId?: number
}

/** 只隔离有明确原因的审计问题；数据库或其他运行故障仍然抛出。 */
class AiAuditError extends DomainError {
  readonly reason: AiUnavailableReason
  constructor(reason: AiUnavailableReason) {
    super('INTERNAL', `AI 撤回记录不可用：${reason}`)
    this.reason = reason
  }
}

export interface AiUndoResult {
  /** 恢复的业务字段行数 + 删除的事项数；新建事项的初始化字段不重复计算。 */
  undone: number
  skipped: { itemId: string; field: string | null; reason: 'item_missing' | 'changed_after_create' | 'value_changed' }[]
  alreadyUndone?: true
}

export interface AiOperation {
  opId: string
  atMs: number
  provider: string | null
  model: string | null
  changedItems: number
  status: 'available' | 'partial' | 'blocked' | 'undone'
  canUndo: boolean
  reason?: AiUnavailableReason
}

const aiUndoKey = (opId: string): string => `ai.undo:${opId}`
// 版本戳由正常领域写入重新铸造，不能退回旧戳，否则同步的 LWW 会失效。
// 归属和安排日的独立版本同样不能退回。作者、主张和暂停标记跟着内容重铸，不是可撤内容。
const GENERATED_STAMPS = new Set([
  'updatedAtMs', 'statusUpdatedAtMs', 'dueUpdatedAtMs', 'remindUpdatedAtMs',
  'domainUpdatedAtMs', 'myDayUpdatedAtMs',
])
const GENERATED_COMPANIONS = new Set([
  'domainUpdatedBy', 'myDayUpdatedBy', 'domainAsserted', 'myDayAsserted', 'myDayOutboundPaused',
])
const isGenerated = (field: string): boolean => GENERATED_STAMPS.has(field) || GENERATED_COMPANIONS.has(field)
const UNDO_FIELDS = new Set(['priority', 'myDayDate', 'remindAt'])
const CREATION_SETUP_FIELDS = new Set(['domain', 'businessDate'])
// 用户可见的内容、闭环、管理字段和升格关联。版本戳及同步投递/镜像不作为内容差异。
const CREATION_VALUE_COLUMNS = [
  'canonical_type', 'canonical_status', 'text', 'business_date', 'created_by', 'created_at_ms',
  'due_at', 'remind_at', 'photos', 'category', 'result', 'closed_at_ms', 'closed_by',
  'promoted_to', 'promoted_from', 'origin_ref', 'archived',
  'severity', 'priority', 'tags', 'next_steps', 'note', 'my_day_date', 'repeat_rule', 'domain',
] as const
const JSON_VALUE_COLUMNS = new Set(['photos', 'tags', 'next_steps', 'repeat_rule'])

function readAiAudit(raw: string | null): AiAuditData {
  let value: unknown
  try { value = JSON.parse(raw ?? '') } catch { throw new AiAuditError('invalid_audit') }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new AiAuditError('invalid_audit')
  const data = value as AiAuditData
  if (typeof data.provider !== 'string' || !data.provider || typeof data.model !== 'string' || !data.model) {
    throw new AiAuditError('invalid_audit')
  }
  if (data.timelineId !== undefined && (!Number.isSafeInteger(data.timelineId) || data.timelineId < 1)) {
    throw new AiAuditError('invalid_audit')
  }
  if (data.initial !== undefined) {
    if (!data.initial || typeof data.initial !== 'object' || Array.isArray(data.initial)) throw new AiAuditError('invalid_audit')
    for (const column of CREATION_VALUE_COLUMNS) {
      const cell = data.initial[column]
      if (!Object.hasOwn(data.initial, column) || (cell !== null && typeof cell !== 'string' && typeof cell !== 'number')) {
        throw new AiAuditError('invalid_audit')
      }
      if (JSON_VALUE_COLUMNS.has(column) && cell !== null) {
        try { JSON.parse(cell as string) } catch { throw new AiAuditError('invalid_audit') }
      }
    }
  }
  return data
}

function aiLogValue(row: AiEdit, value: string | null): string | number | undefined {
  if (value === null && (row.field === 'priority' || row.field === 'domain' || row.field === 'businessDate')) {
    throw new AiAuditError('invalid_audit')
  }
  if (value === null) return undefined
  if (row.field && GENERATED_COMPANIONS.has(row.field)) {
    if (row.field === 'domainUpdatedBy' || row.field === 'myDayUpdatedBy') {
      if (value !== 'pc' && value !== 'sj') throw new AiAuditError('invalid_audit')
      return value
    }
    if (value !== '0' && value !== '1') throw new AiAuditError('invalid_audit')
    return Number(value)
  }
  if (GENERATED_STAMPS.has(row.field!)) {
    const number = Number(value)
    if (!Number.isSafeInteger(number) || number < 0) throw new AiAuditError('invalid_audit')
    return number
  }
  if (row.field === 'priority' && value !== 'high' && value !== 'normal') throw new AiAuditError('invalid_audit')
  if ((row.field === 'myDayDate' || row.field === 'businessDate') && !isDateKey(value)) throw new AiAuditError('invalid_audit')
  if (row.field === 'domain' && value !== 'work' && value !== 'daily') throw new AiAuditError('invalid_audit')
  if (row.field === 'remindAt') {
    try { normalizeReminderInstant(value) } catch { throw new AiAuditError('invalid_audit') }
  }
  return value
}

function sameCreationValue(column: string, current: unknown, expected: unknown): boolean {
  if (!JSON_VALUE_COLUMNS.has(column) || current === null || expected === null) return current === expected
  if (typeof current !== 'string' || typeof expected !== 'string') return false
  try { return isDeepStrictEqual(JSON.parse(current), JSON.parse(expected)) } catch { return false }
}

export class ItemService {
  readonly #db: Db
  readonly #clock: Clock
  readonly #ids: Ids
  #revision = 0

  constructor(deps: ServiceDeps) {
    this.#db = deps.db
    this.#clock = deps.clock
    this.#ids = deps.ids
  }

  get revision(): number { return this.#revision }

  // ── 读 ────────────────────────────────────────────────────

  list(filter: { type?: string; status?: string; search?: string } = {}, withDoneTokens = false): Item[] {
    const where: string[] = []
    const args: (string | number)[] = []
    if (filter.type) { where.push('canonical_type = ?'); args.push(filter.type) }
    if (filter.status) { where.push('canonical_status = ?'); args.push(filter.status) }
    if (filter.search) {
      /* 砍掉 FTS5 之后的搜索实现（`01-架构` §4.4）。
       * LIKE '%x%' 用不上索引，这是有意接受的：96 条全表扫实测 0.02 ms。
       *
       * **三个字段都要搜，且必须与 renderer 端的过滤一致。**
       * 界面用的是客户端过滤（全量已经在手上，零往返、不用 debounce），
       * 服务端这条留给阶段 4 的远程和 RPC 面。
       * 两边搜的字段不一样的话，本机和远程会给出不同结果——
       * 那种不一致要等阶段 4 才暴露，很难联想到是搜索实现的差异。
       * `core/test/search.test.ts` 守着这条一致性。 */
      where.push(
        "(text LIKE '%'||?||'%' OR COALESCE(note,'') LIKE '%'||?||'%' OR tags LIKE '%'||?||'%')")
      args.push(filter.search, filter.search, filter.search)
    }
    const tokenJoin = withDoneTokens ? ` LEFT JOIN (
      SELECT e.item_id, MAX(e.id) AS local_edit_id FROM edit_log e
      JOIN items d ON d.id=e.item_id WHERE d.canonical_status='DONE' GROUP BY e.item_id
    ) token ON token.item_id=i.id` : ''
    const sql = `SELECT i.*, ${LOCAL_UPDATED_PROJECTION}${withDoneTokens ? ', COALESCE(token.local_edit_id, 0) AS local_edit_id' : ''}
      FROM items i${tokenJoin}${where.length ? ' WHERE ' + where.join(' AND ') : ''}`
      + ' ORDER BY business_date DESC, created_at_ms DESC'
    return this.#db.all<ItemRow & { local_edit_id?: number }>(sql, ...args).map(r => {
      const item = rowToItem(r)
      if (withDoneTokens && item.status === 'DONE') {
        // 只散列原始事项行，查询投影不得改变列表/详情的令牌合同。
        const { local_updated_at_ms: _localUpdatedAtMs, local_edit_id, ...row } = r
        item.doneToken = this.#doneTokenFromRow(row, local_edit_id!)
      }
      return item
    })
  }

  get(id: string): Item {
    const row = this.#db.get<ItemRow>('SELECT * FROM items WHERE id = ?', id)
    if (!row) throw new DomainError('NOT_FOUND', '事项不存在')
    row.local_updated_at_ms = this.#db.get<{ at_ms: number | null }>(
      "SELECT MAX(at_ms) AS at_ms FROM edit_log WHERE item_id = ? AND source <> 'maintenance'", id,
    )!.at_ms
    const timeline = this.#db.all<{ id: number; at_ms: number; action: string; content: string }>(
      'SELECT id, at_ms, action, content FROM timeline WHERE item_id = ? ORDER BY at_ms, id', id,
    ).map((t): TimelineEntry => ({
      id: String(t.id), atMs: t.at_ms, action: t.action as TimelineEntry['action'], content: t.content,
    }))
    return rowToItem(row, timeline)
  }

  counts(): Record<string, number> {
    /* 问题 / 待办仍是未闭环口径；记录算总数。
     * 「全部」改为总条数——流水账页含已闭环，计数要跟页面对得上。
     * 已闭环页已撤，不再提供 done。 */
    const rows = this.#db.all<{ t: string; open: number; total: number }>(
      `SELECT canonical_type AS t,
              SUM(CASE WHEN canonical_status <> 'DONE' THEN 1 ELSE 0 END) AS open,
              COUNT(*) AS total
       FROM items GROUP BY canonical_type`,
    )
    const out: Record<string, number> = { SITE_ISSUE: 0, WORK_TASK: 0, WORK_NOTE: 0, all: 0 }
    for (const r of rows) {
      const alive = r.t === 'WORK_NOTE' ? r.total : r.open
      out[r.t] = alive
      out['all'] = (out['all'] ?? 0) + r.total
    }
    return out
  }

  // ── 写 ────────────────────────────────────────────────────

  toggleDone(id: string): WriteResult & { undoToken?: DoneToken } {
    const result = this.#apply(id, (item, env) => toggleDone(item, env))
    if (result.item.status !== 'DONE') return result
    return { ...result, undoToken: this.doneToken(id) }
  }

  /** 供本机 RPC 的 DONE 列表提供权威令牌，renderer 不铸造版本。 */
  doneToken(id: string): DoneToken {
    const row = this.#db.get<ItemRow>('SELECT * FROM items WHERE id=?', id)
    if (!row) throw new DomainError('NOT_FOUND', '事项不存在')
    const localEditId = this.#db.get<{ n: number }>('SELECT COALESCE(MAX(id), 0) AS n FROM edit_log WHERE item_id=?', id)!.n
    return this.#doneTokenFromRow(row, localEditId)
  }

  #doneTokenFromRow(row: ItemRow, localEditId: number): DoneToken {
    return {
      localEditId,
      itemVersion: createHash('sha256').update(JSON.stringify(row)).digest('hex'),
    }
  }

  /** BEGIN IMMEDIATE 保护版本校验、原状态读取及恢复写入；旧调用仍取消完成到 OPEN。 */
  undoDone(id: string, token: DoneToken, restorePrevious = false): UndoDoneResult {
    const env: Env = { nowMs: this.#clock.nowMs(), today: this.#clock.today() }
    const result = this.#db.tx(() => {
      const row = this.#db.get<ItemRow>('SELECT * FROM items WHERE id = ?', id)
      const current = row ? rowToItem(row) : undefined
      const version = current ? this.doneToken(id) : undefined
      if (!current || current.status !== 'DONE'
        || version?.localEditId !== token.localEditId
        || version?.itemVersion !== token.itemVersion) {
        return { outcome: 'conflict' as const, item: current }
      }
      let backTo: CanonicalStatus = 'OPEN'
      if (restorePrevious) {
        // 原状态只信任服务端审计；必须属于令牌对应的最后一次写入批次。
        const completed = this.#db.get<{ old_value: string | null }>(
          `SELECT old_value FROM edit_log WHERE item_id=? AND field='status' AND op='set' AND new_value='DONE'
           AND batch_id=(SELECT batch_id FROM edit_log WHERE id=? AND item_id=?)`, id, token.localEditId, id,
        )
        if (completed?.old_value !== 'OPEN' && completed?.old_value !== 'FOLLOW_UP') {
          return { outcome: 'conflict' as const, item: current }
        }
        backTo = completed.old_value
      }
      // 与普通取消完成共享领域与四表写入；stamp 铸造新戳，旧 DONE 无法 LWW 盖回。
      this.#applyIn(id, (item, e) => setStatus(item, backTo, e), env)
      return { outcome: 'restored' as const, item: this.get(id) }
    })
    if (result.outcome === 'restored') this.#revision++
    return { ...result, revision: this.#revision }
  }

  setStatus(id: string, to: CanonicalStatus): WriteResult {
    return this.#apply(id, (item, env) => setStatus(item, to, env))
  }

  toggleMyDay(id: string): WriteResult {
    return this.#apply(id, (item, env) => toggleMyDay(item, env))
  }

  /** 安排日：设成任何一天，或 null = 不安排。提醒跟随的规则在 domain。 */
  setPlanDate(id: string, date: string | null, ai?: AiOrigin): WriteResult {
    const audit = this.#aiAudit(ai)
    return this.#apply(id, (item, env) => this.#planChange(item, date, env, audit), audit)
  }

  /** 归属：工程 / 日常。同步 v2 用独立版本出箱，问题强制工程。 */
  setDomain(id: string, domain: ItemDomain): WriteResult {
    return this.#apply(id, (item, env) => setDomain(item, domain, env))
  }

  patch(id: string, p: ItemPatch, ai?: AiOrigin): WriteResult {
    return this.#apply(id, (item, env) => patchItem(item, p, env), this.#aiAudit(ai))
  }

  /** 延期（阶段 B）。四条事务落笔见 domain.delay 的注释。 */
  delay(id: string, args: DelayArgs): WriteResult {
    return this.#apply(id, (item, env) => delay(item, args, env))
  }

  /** 搜索页搜索（P1 批次 5）。local-only 的宽口径：标题/步骤/备注/标签/时间线
   *  五处，命中位置与片段由 `service/search.ts` 算。和 `list({search})`
   *  互不相干——那条的旧口径一个字没动。 */
  search(p: SearchParams): SearchResult {
    return searchItems(this.#db, p, this.#clock.today())
  }

  /** 本地延期记录（详情页「延期记录」节、统计页「延期原因」用）。
   *  timeline 里 action='delay' 的行，content 是结构化 JSON——
   *  只读，不组成 Item.timeline 返回，免得列表载荷翻几番。 */
  delays(): { itemId: string; atMs: number; content: string }[] {
    return this.#db.all<{ item_id: string; at_ms: number; content: string }>(
      `SELECT item_id, at_ms, content FROM timeline WHERE action = 'delay' ORDER BY at_ms, id`,
    ).map(r => ({ itemId: r.item_id, atMs: r.at_ms, content: r.content }))
  }

  /**
   * 新建。
   *
   * 走不了 #apply —— 那条路是「读旧行、算 patch、UPDATE」，
   * 这里没有旧行。但**四表原子性和 revision 递增必须一样**，
   * 所以事务边界照抄，只是把 UPDATE 换成 INSERT。
   */
  create(input: { type: Item['type']; text: string; category?: Item['category'];
                  dueAt?: string; myDayDate?: string }): WriteResult {
    const env: Env = { nowMs: this.#clock.nowMs(), today: this.#clock.today() }
    const { item, change } = newItem({ id: this.#ids.item(), ...input }, env)

    const saved = this.#db.tx(() => {
      this.#insertNew(item, change, env)
      return this.get(item.id)
    })

    this.#revision++
    return { item: saved, revision: this.#revision }
  }

  /**
   * 随手记保存（P1 批次 7）：勾选的草稿**在一个事务里**全部建好。
   *
   * 每条的落笔和主窗口「新建 → 改归属 → 设提醒」走的是同一套领域规则
   * （newItem / setDomain / patchItem），只是包进同一个外层事务：
   * 任何一条违规（问题记成日常、问题没分类、日期不真实……）整批回滚，
   * 一条都不留；revision 只在全部成功后涨一次。
   *
   * 返工 r2（F1）：
   *   · 小窗暂存的草稿（meta.capture_state）**在同一个事务里删掉**——事项提交了，
   *     暂存就一定没了；之前靠界面「已记下」一秒后再清，那一秒里退出就会重启恢复、再存一份；
   *   · 带批次 ID 的，提交过的记进 meta.capture_batches；同一批再来什么都不写，
   *     回 `alreadySaved: true`（顺手把残留的暂存清掉），界面当成功处理。
   */
  createDrafts(drafts: CaptureDraftInput[], batchId?: string, ai?: AiOrigin):
    { items: Item[]; revision: number; alreadySaved?: true } {
    const audit = this.#aiAudit(ai)
    if (drafts.length === 0) throw new DomainError('BAD_FIELD', '一条都没勾选')
    const env: Env = { nowMs: this.#clock.nowMs(), today: this.#clock.today() }

    const items = this.#db.tx((): Item[] | null => {
      const seen = batchId ? this.#capturedBatches() : []
      if (batchId && seen.includes(batchId)) {
        this.#db.run('DELETE FROM meta WHERE k = ?', META_CAPTURE_STATE)
        return null
      }
      const made = drafts.map(d => {
        /* newItem 会给问题落默认分类——那是主窗口「先建再改」的顺手；
         * 随手记的分类是用户确认过的，没有就是没有，不替他猜。 */
        if (d.type === 'SITE_ISSUE' && !d.category) throw new DomainError('BAD_FIELD', '问题要先选分类')
        for (const k of ['planDate', 'dueAt', 'businessDate'] as const) {
          const v = d[k]
          if (v != null && !isDateKey(v)) throw new DomainError('BAD_FIELD', '日期必须是真实日期')
        }
        const { item, change } = newItem({
          id: this.#ids.item(), type: d.type, text: d.text,
          ...(d.category ? { category: d.category } : {}),
          ...(d.dueAt ? { dueAt: d.dueAt } : {}),
          ...(d.planDate ? { myDayDate: d.planDate } : {}),
        }, env)
        this.#insertNew(item, change, env, audit)
        if (d.domain !== item.domain) this.#applyIn(item.id, (it, e) => setDomain(it, d.domain, e), env, audit)
        if (d.remindAt) this.#applyIn(item.id, (it, e) => patchItem(it, { remindAt: d.remindAt }, e), env, audit)
        if (d.businessDate && d.businessDate !== item.businessDate) {
          this.#applyIn(item.id, (it, e) => patchItem(it, { businessDate: d.businessDate }, e), env, audit)
        }
        return this.get(item.id)
      })
      this.#db.run('DELETE FROM meta WHERE k = ?', META_CAPTURE_STATE)
      if (batchId) {
        this.#db.run('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v',
          META_CAPTURE_BATCHES, JSON.stringify([...seen, batchId].slice(-CAPTURE_BATCHES_KEEP)))
      }
      return made
    })

    if (items === null) return { items: [], revision: this.#revision, alreadySaved: true }
    this.#revision++
    return { items, revision: this.#revision }
  }

  /** 提交过的随手记批次 ID。账坏了当空——最坏是一批被重复提交时没拦住，不该让保存失败。 */
  #capturedBatches(): string[] {
    const raw = this.#db.get<{ v: string }>('SELECT v FROM meta WHERE k = ?', META_CAPTURE_BATCHES)?.v
    try {
      const v: unknown = raw ? JSON.parse(raw) : []
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
    } catch {
      return []
    }
  }

  /** 新行落库：items / timeline / outbox / edit_log 四表。调用方负责包事务。 */
  #insertNew(item: Item, change: ItemChange, env: Env, audit?: AuditContext): void {
    this.#insertRow(item)
    const timelineId = this.#writeTimeline(item.id, change, env)
    this.#writeOutbox(item.id, change, env)
    if (audit?.source === 'ai') {
      const row = this.#db.get<CreationValues>('SELECT * FROM items WHERE id = ?', item.id)!
      const initial = Object.fromEntries(CREATION_VALUE_COLUMNS.map(column => [column, row[column]]))
      audit = { ...audit, result: JSON.stringify({ ...readAiAudit(audit.result!), initial, timelineId }) }
    }
    this.#logEdit(item.id, null, 'create', null, item.text, env, audit?.batchId ?? this.#ids.batch(), audit)
  }

  /**
   * 删除。
   *
   * 三件事必须在**同一个事务**里：删行、写墓碑、排 delete 事件。
   * 少任何一件，同步接上之后手机端那条就删不掉了——
   * 而且那种漏在本地完全看不出来（本地看着确实没了）。
   *
   * `timeline` 有 `ON DELETE CASCADE`，删行会连带清掉时间线，
   * 所以**先写 outbox 再删行**，顺序不能反。
   */
  remove(id: string): { id: string; revision: number } {
    const env: Env = { nowMs: this.#clock.nowMs(), today: this.#clock.today() }

    this.#db.tx(() => this.#removeIn(id, env))

    this.#revision++
    return { id, revision: this.#revision }
  }

  /** 手动删除与 AI 撤回共用；revision 只在调用方的外层事务提交后递增。 */
  #removeIn(id: string, env: Env, audit?: AuditContext): void {
    const item = this.get(id)
    const change = deleteItem(item, env)
    this.#writeOutbox(id, change, env)      // 必须在删行之前
    this.#db.run(
      `INSERT INTO mobile_tombstones (item_id, local_item_id, deleted_at_ms, origin, last_known_type)
       VALUES (?, ?, ?, 'pc', ?)
       ON CONFLICT(item_id) DO UPDATE SET deleted_at_ms = excluded.deleted_at_ms`,
      id, id, env.nowMs, item.type,
    )
    this.#logEdit(id, null, 'delete', item.text, null, env, audit?.batchId ?? this.#ids.batch(), audit)
    this.#db.run('DELETE FROM items WHERE id = ?', id)
  }

  /**
   * 批量。**一次往返，每条各自原子，如实回报哪几条失败。**
   *
   * 三个都是刻意的：
   *
   * 1. **不做整批原子。** 选了 5 条、其中一条是记录（不能闭环），
   *    整批回滚意味着用户得先取消勾选再来一次。
   *    真正要保证的是**每条自己的四表原子性**，那个已经由 #apply 保住了。
   * 2. **一次往返。** renderer 逐条发也能work，但 revision 会涨 N 次、广播 N 次，
   *    而且一条失败之后剩下的就不发了（try/catch 包着整个循环）。
   * 3. **失败要点名。** 只说「批量操作失败」等于让人自己去猜是哪条。
   *
   * 「我的一天」这一档是 **set 不是 toggle**：
   * 界面上那个按钮叫「加到今天」，若用 toggle，
   * **已经在「我的一天」里的那几条会被移出去**——正好和用户的意图相反。
   */
  batch(ids: string[], op: BatchOp, arg?: { status?: CanonicalStatus; priority?: Priority }, ai?: AiOrigin):
    { done: string[]; failed: { id: string; code: string }[]; revision: number } {
    const audit = this.#aiAudit(ai)
    const done: string[] = []
    const failed: { id: string; code: string }[] = []

    for (const id of ids) {
      try {
        switch (op) {
          case 'status':
            if (!arg?.status) throw new DomainError('BAD_FIELD', '缺目标状态')
            this.setStatus(id, arg.status); break
          case 'priority':
            this.#apply(id, (item, env) => patchItem(item, { priority: arg?.priority ?? 'normal' }, env), audit); break
          case 'myDay':
            this.#setMyDay(id, audit); break
          case 'delete':
            this.remove(id); break
        }
        done.push(id)
      } catch (e) {
        failed.push({ id, code: e instanceof DomainError ? e.code : 'INTERNAL' })
      }
    }
    return { done, failed, revision: this.#revision }
  }

  /** 加进「我的一天」= 安排日设为今天（P1 批次 4）。走 setPlanDate，
   *  提醒平移、时间线、发件箱规则都和单条改日一致——幂等的 set，
   *  已经排在今天的照旧 NO_CHANGE。 */
  #setMyDay(id: string, audit?: AuditContext): WriteResult {
    return this.#apply(id, (item, env) => this.#planChange(item, env.today, env, audit), audit)
  }

  /** AI 的安排日下限用同次领域计算的业务日；人工调用和撤回保持原规则。 */
  #planChange(item: Item, date: string | null, env: Env, audit?: AuditContext): ItemChange {
    if (audit?.source === 'ai' && date !== null && date < env.today) {
      throw new DomainError('FORBIDDEN', 'AI 不能把安排日设到今天之前')
    }
    return setPlanDate(item, date, env)
  }

  /* `domain` **显式写入** `newItem` 给的值，不靠列默认值：
   * 归属的规则只在 `newItem` 一处定。靠默认值的话，以后开放「新建时选日常」，
   * 这里漏加一列就会把选择静默丢成 'work'，而且不报错。显式写了，
   * 真出了「问题 + 日常」也会被列级 CHECK 当场拒掉，而不是悄悄改掉。 */
  #insertRow(it: Item): void {
    this.#db.run(
      `INSERT INTO items (
         id, canonical_type, canonical_status, text, business_date, created_by,
         created_at_ms, updated_at_ms, status_updated_at_ms,
         due_at, due_updated_at_ms, photos, category, severity, priority, manual_urgent,
         tags, next_steps, my_day_date, domain,
         domain_updated_at_ms, domain_updated_by, domain_asserted,
         my_day_updated_at_ms, my_day_updated_by, my_day_asserted
       ) VALUES (?,?,?,?,?,?, ?,?,?, ?,?,?,?,?,?,?, ?,?,?,?, ?,?,?,?,?,?)`,
      it.id, it.type, it.status, it.text, it.businessDate, it.createdBy,
      it.createdAtMs, it.updatedAtMs, it.statusUpdatedAtMs,
      it.dueAt ?? null, it.dueUpdatedAtMs ?? null,
      JSON.stringify(it.photos), it.category ?? null, it.severity ?? null,
      it.priority === 'high' ? 'high' : null, toSqlValue('manualUrgent', it.manualUrgent),
      JSON.stringify(it.tags), JSON.stringify(it.steps ?? []), it.myDayDate ?? null,
      it.domain,
      it.domainUpdatedAtMs ?? 0, it.domainUpdatedBy ?? 'pc', it.domainAsserted ?? 0,
      it.myDayUpdatedAtMs ?? 0, it.myDayUpdatedBy ?? 'pc', it.myDayAsserted ?? 0,
    )
  }

  /**
   * 所有写操作的**唯一**落库路径。
   *
   * 之所以只留一条：四张表要么一起成、要么一起不成。
   * 每个方法各写各的事务，迟早会有一个漏掉 edit_log 或 outbox，
   * 而那种漏在本地测不出来——要等同步接上之后才发作。
   */
  #apply(id: string, compute: (item: Item, env: Env) => ItemChange, audit?: AuditContext): WriteResult {
    const env: Env = { nowMs: this.#clock.nowMs(), today: this.#clock.today() }

    const item = this.#db.tx(() => {
      this.#applyIn(id, compute, env, audit)
      return this.get(id)                  // 返回**权威**版本，不是计算出来的猜测
    })

    this.#revision++
    return { item, revision: this.#revision }
  }

  /** #apply 的事务内部分：读旧行 → 算变更 → 三表落笔。调用方负责包事务、涨 revision。
   *  随手记的批量保存也走这一段，领域规则只有这一份。 */
  #applyIn(id: string, compute: (item: Item, env: Env) => ItemChange, env: Env, audit?: AuditContext): void {
    const before = this.get(id)          // 事务内读，避免读到一半被改
    const change = compute(before, env)

    /* linkBatch：延期记录要和这次字段改动共用同一个批次号。
     * timeline 没有 batch 列，把批次号写进它的 event_id，
     * 审计时和 edit_log.batch_id 对得上（任务单 §3.5）。 */
    const batch = change.timeline.linkBatch ? audit?.batchId ?? this.#ids.batch() : undefined
    // AI 的审计需携带本次时间线行的归属，先取行号；全部仍在同一事务内。
    // 人工写入沿用原来的字段 → 时间线顺序和 ID 生成顺序。
    if (audit?.source === 'ai') {
      const timelineId = this.#writeTimeline(id, change, env, batch)
      audit = { ...audit, result: JSON.stringify({ ...readAiAudit(audit.result!), timelineId }) }
    }
    this.#writePatch(id, before, change, env, batch, audit)
    if (audit?.source !== 'ai') this.#writeTimeline(id, change, env, batch)
    this.#writeOutbox(id, change, env)
    // 用户重新编辑相应字段后才消除待处理提示；证据本身永久保留。
    const fields = change.outbox.flatMap(ev => ev.event === 'my_day' ? ['my_day_date', 'my_day']
      : ev.event === 'domain' ? ['domain'] : ev.event === 'due' ? ['due_at', 'due']
        : ev.event === 'remind' ? ['remind_at', 'remind'] : [])
    for (const field of fields) {
      this.#db.run('UPDATE sync_v2_rejections SET handled=1 WHERE item_id=? AND field=?', id, field)
      this.#db.run('UPDATE sync_v2_conflicts SET handled=1 WHERE item_id=? AND field=?', id, field)
    }
  }

  #writePatch(id: string, before: Item, change: ItemChange, env: Env, sharedBatch?: string, audit?: AuditContext): void {
    const entries = Object.entries(change.patch)
    if (entries.length === 0) return

    const sets: string[] = []
    const args: (string | number | null)[] = []
    const batch = audit?.batchId ?? sharedBatch ?? this.#ids.batch()

    for (const [field, value] of entries) {
      const col = FIELD_TO_COLUMN[field]
      if (!col) throw new DomainError('INTERNAL', `字段 ${field} 没有列映射`)
      sets.push(`${col} = ?`)
      args.push(toSqlValue(field, value))

      // 审计：每一次字段级改动都记一行（`00` §2.5）
      this.#logEdit(id, field, 'set', (before as unknown as Record<string, unknown>)[field], value, env, batch, audit)
    }
    args.push(id)
    this.#db.run(`UPDATE items SET ${sets.join(', ')} WHERE id = ?`, ...args)
  }

  #logEdit(id: string, field: string | null, op: string, oldValue: unknown, newValue: unknown,
           env: Env, batch: string, audit?: AuditContext): void {
    this.#db.run(
      `INSERT INTO edit_log (at_ms, source, item_id, field, op, old_value, new_value, batch_id, result)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      env.nowMs, audit?.source ?? 'ui', id, field, op, toLogValue(oldValue), toLogValue(newValue),
      batch, audit?.result ?? null,
    )
  }

  #aiAudit(ai?: AiOrigin): AuditContext | undefined {
    if (!ai) return undefined
    if (this.#db.get('SELECT 1 FROM meta WHERE k = ?', aiUndoKey(ai.opId))) {
      throw new DomainError('BAD_FIELD', '这个 AI 操作已撤回，请使用新的 opId')
    }
    if (this.#db.get('SELECT 1 FROM edit_log WHERE batch_id = ? AND source <> ?', ai.opId, 'ai')) {
      throw new DomainError('BAD_FIELD', 'opId 已被其他来源的批次使用')
    }
    const result = JSON.stringify({ provider: ai.provider, model: ai.model })
    const previous = this.#db.get<{ result: string }>("SELECT result FROM edit_log WHERE source = 'ai' AND batch_id = ? LIMIT 1", ai.opId)
    if (previous) {
      const data = readAiAudit(previous.result)
      if (data.provider !== ai.provider || data.model !== ai.model) throw new DomainError('BAD_FIELD', '同一 opId 的厂商与模型不能变')
    }
    return { source: 'ai', batchId: ai.opId, result }
  }

  /** 最近 AI 操作。只读；预览与真正撤回共用同一冲突判定。 */
  aiOps(limit = 20): AiOperation[] {
    const operations = this.#db.all<{ opId: string; atMs: number; changedItems: number }>(
      `SELECT batch_id AS opId, MAX(at_ms) AS atMs, COUNT(DISTINCT item_id) AS changedItems
       FROM edit_log WHERE source = 'ai' GROUP BY batch_id ORDER BY MAX(at_ms) DESC, MAX(id) DESC LIMIT ?`, limit,
    )
    return operations.map(op => {
      const raw = this.#db.get<{ result: string }>("SELECT result FROM edit_log WHERE source = 'ai' AND batch_id = ? LIMIT 1", op.opId)!.result
      let provider: string | null = null
      let model: string | null = null
      try {
        const data = readAiAudit(raw)
        provider = data.provider
        model = data.model
        const done = !!this.#db.get('SELECT 1 FROM meta WHERE k = ?', aiUndoKey(op.opId))
        if (done) return { ...op, provider, model, status: 'undone', canUndo: false }
        const plan = this.#undoPlan(op.opId)
        const status = !plan.actions.length ? 'blocked' : plan.skipped.length ? 'partial' : 'available'
        return { ...op, provider, model, status, canUndo: status !== 'blocked' }
      } catch (e) {
        if (!(e instanceof AiAuditError)) throw e
        return { ...op, provider, model, status: 'blocked', canUndo: false, reason: e.reason }
      }
    })
  }

  /** 全部写入和完成标记在同一事务；任何失败都不改变 revision，也不留下半批撤回。 */
  undoAi(opId: string): AiUndoResult {
    const env: Env = { nowMs: this.#clock.nowMs(), today: this.#clock.today() }
    const result = this.#db.tx((): AiUndoResult => {
      if (this.#db.get('SELECT 1 FROM meta WHERE k = ?', aiUndoKey(opId))) {
        return { undone: 0, skipped: [], alreadyUndone: true }
      }
      const plan = this.#undoPlan(opId)
      if (!plan.actions.length) return { undone: 0, skipped: plan.skipped }
      let batchId: string
      do { batchId = this.#ids.batch() } while (batchId === opId || this.#db.get('SELECT 1 FROM edit_log WHERE batch_id = ?', batchId))
      const audit: AuditContext = { source: 'ui', batchId }
      for (const row of plan.actions) {
        if (row.op === 'create') this.#removeIn(row.item_id, env, audit)
        else this.#applyIn(row.item_id, (item, e) => this.#restoreField(item, row, e), env, audit)
      }
      const outcome = { undone: plan.actions.length, skipped: plan.skipped }
      this.#db.run('INSERT INTO meta (k, v) VALUES (?, ?)', aiUndoKey(opId), JSON.stringify({ atMs: env.nowMs, batchId, ...outcome }))
      return outcome
    })
    if (result.undone > 0) this.#revision++
    return result
  }

  #undoPlan(opId: string): { actions: AiEdit[]; skipped: AiUndoResult['skipped'] } {
    const rows = this.#db.all<AiEdit>("SELECT * FROM edit_log WHERE source = 'ai' AND batch_id = ? ORDER BY id DESC", opId)
    if (!rows.length) throw new DomainError('NOT_FOUND', 'AI 操作不存在')
    const creations = new Set(rows.filter(r => r.op === 'create').map(r => r.item_id))
    for (const row of rows) {
      readAiAudit(row.result)
      if (row.op === 'create' && row.field === null) continue
      if (row.op !== 'set' || !row.field || !Object.hasOwn(FIELD_TO_COLUMN, row.field)
          || (!isGenerated(row.field) && !UNDO_FIELDS.has(row.field)
              && !(creations.has(row.item_id) && CREATION_SETUP_FIELDS.has(row.field)))) {
        throw new AiAuditError('unsupported_field')
      }
      aiLogValue(row, row.old_value)
      aiLogValue(row, row.new_value)
    }
    const actions: AiEdit[] = []
    const skipped: AiUndoResult['skipped'] = []
    const state = new Map<string, Record<string, unknown> | null>()
    for (const row of rows) {
      // 新建的初始化改动与之后的本批编辑一起由删除撤回，不能在判定外部编辑前先改它。
      if (creations.has(row.item_id) && row.op !== 'create') continue
      if (row.field && isGenerated(row.field)) continue
      if (!state.has(row.item_id)) {
        const item = this.#db.get<ItemRow>('SELECT * FROM items WHERE id = ?', row.item_id)
        state.set(row.item_id, item ? { ...rowToItem(item) } : null)
      }
      const item = state.get(row.item_id)
      if (!item) {
        skipped.push({ itemId: row.item_id, field: row.field, reason: 'item_missing' })
      } else if (row.op === 'create') {
        const changed = this.#db.get(
          "SELECT 1 FROM edit_log WHERE item_id = ? AND id > ? AND source <> 'maintenance' AND (source <> 'ai' OR batch_id IS NULL OR batch_id <> ?) LIMIT 1",
          row.item_id, row.id, opId,
        )
        if (changed || !this.#creationUnchanged(row, rows)) skipped.push({ itemId: row.item_id, field: null, reason: 'changed_after_create' })
        else { actions.push(row); state.set(row.item_id, null) }
      } else if (row.op === 'set' && row.field) {
        if (toLogValue(item[row.field]) !== row.new_value) {
          skipped.push({ itemId: row.item_id, field: row.field, reason: 'value_changed' })
        } else {
          actions.push(row)
          item[row.field] = row.old_value ?? undefined
        }
      } else {
        throw new AiAuditError('unsupported_field')
      }
    }
    return { actions, skipped }
  }

  /** 初值 + 本 op 的正序字段审计，不能用当前行反推初值：同步写入没有 edit_log。 */
  #creationUnchanged(create: AiEdit, rows: AiEdit[]): boolean {
    const data = readAiAudit(create.result)
    if (!data.initial) throw new AiAuditError('missing_create_snapshot')
    const expected = { ...data.initial }
    const ownTimelines = new Set<number>()
    for (const row of rows.toReversed()) {
      if (row.item_id !== create.item_id) continue
      const timelineId = readAiAudit(row.result).timelineId
      if (!timelineId) throw new AiAuditError('invalid_audit')
      ownTimelines.add(timelineId)
      if (row.op === 'set') {
        const column = FIELD_TO_COLUMN[row.field!]!
        // 业务旧值接不上，说明两次 AI 写入之间有未记入本 op 的改动。
        // 不能再用后一次 new_value 把这段改动遮住；版本戳不参与内容判定。
        if (!isGenerated(row.field!)
            && !sameCreationValue(column, expected[column] ?? null, toSqlValue(row.field!, aiLogValue(row, row.old_value)))) return false
        expected[column] = toSqlValue(row.field!, aiLogValue(row, row.new_value))
      }
    }
    const current = this.#db.get<CreationValues>('SELECT * FROM items WHERE id = ?', create.item_id)!
    if (CREATION_VALUE_COLUMNS.some(column => !sameCreationValue(column, current[column], expected[column]))) return false
    const timelines = this.#db.all<{ id: number }>('SELECT id FROM timeline WHERE item_id = ?', create.item_id)
    return timelines.length === ownTimelines.size && timelines.every(row => ownTimelines.has(row.id))
  }

  #restoreField(item: Item, row: AiEdit, env: Env): ItemChange {
    switch (row.field) {
      case 'priority':
        return patchItem(item, { priority: row.old_value as Priority }, env)
      case 'remindAt':
        return patchItem(item, { remindAt: row.old_value }, env)
      case 'myDayDate': {
        const change = setPlanDate(item, row.old_value, env)
        // 提醒有独立审计行和独立冲突检查，撤回安排日不能顺带覆盖用户后来改过的提醒。
        delete change.patch.remindAt
        delete change.patch.remindUpdatedAtMs
        change.outbox = change.outbox.filter(ev => ev.event !== 'remind')
        return change
      }
      default:
        throw new DomainError('INTERNAL', 'AI 字段记录不支持撤回')
    }
  }

  #writeTimeline(id: string, change: ItemChange, env: Env, sharedBatch?: string): number {
    const written = this.#db.run(
      'INSERT INTO timeline (item_id, at_ms, action, content, event_id) VALUES (?, ?, ?, ?, ?)',
      id, env.nowMs, change.timeline.action, change.timeline.content, sharedBatch ?? this.#ids.timeline(),
    )
    return Number(written.lastInsertRowid)
  }

  #writeOutbox(id: string, change: ItemChange, env: Env): void {
    // 空数组 = 纯本地字段；新同步字段也入箱，由协议版本在导出时门控。
    for (const ev of change.outbox) {
      this.#db.run(
        'INSERT INTO sync_outbox (at_ms, event, item_id, payload, delivered, event_id) VALUES (?, ?, ?, ?, 0, ?)',
        env.nowMs, ev.event, id, JSON.stringify(ev.payload), `pce-${this.#ids.batch()}`,
      )
    }
  }
}
