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
import type {
  Item, TimelineEntry, CanonicalStatus, BatchOp, ItemDomain, Priority,
  SearchParams, SearchResult, CaptureDraftInput,
} from '../types.ts'
import { CAPTURE_BATCHES_KEEP, META_CAPTURE_BATCHES, META_CAPTURE_STATE } from '../types.ts'
import { searchItems } from './search.ts'
import type { Env, ItemChange } from '../domain/item.ts'
import {
  DomainError, toggleDone, setStatus, toggleMyDay, setPlanDate, setDomain,
  patchItem, newItem, deleteItem, delay, type DelayArgs, type ItemPatch,
} from '../domain/item.ts'
import { rowToItem, FIELD_TO_COLUMN, toSqlValue, toLogValue, type ItemRow } from './mapper.ts'
import { isDateKey } from '../domain/date.ts'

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

  list(filter: { type?: string; status?: string; search?: string } = {}): Item[] {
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
    const sql = `SELECT * FROM items${where.length ? ' WHERE ' + where.join(' AND ') : ''}`
      + ' ORDER BY business_date DESC, created_at_ms DESC'
    return this.#db.all<ItemRow>(sql, ...args).map(r => rowToItem(r))
  }

  get(id: string): Item {
    const row = this.#db.get<ItemRow>('SELECT * FROM items WHERE id = ?', id)
    if (!row) throw new DomainError('NOT_FOUND', '事项不存在')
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

  toggleDone(id: string): WriteResult {
    return this.#apply(id, (item, env) => toggleDone(item, env))
  }

  setStatus(id: string, to: CanonicalStatus): WriteResult {
    return this.#apply(id, (item, env) => setStatus(item, to, env))
  }

  toggleMyDay(id: string): WriteResult {
    return this.#apply(id, (item, env) => toggleMyDay(item, env))
  }

  /** 安排日：设成任何一天，或 null = 不安排。提醒跟随的规则在 domain。 */
  setPlanDate(id: string, date: string | null): WriteResult {
    return this.#apply(id, (item, env) => setPlanDate(item, date, env))
  }

  /** 归属：工程 / 日常。纯本地字段，问题强制工程。 */
  setDomain(id: string, domain: ItemDomain): WriteResult {
    return this.#apply(id, (item, env) => setDomain(item, domain, env))
  }

  patch(id: string, p: ItemPatch): WriteResult {
    return this.#apply(id, (item, env) => patchItem(item, p, env))
  }

  /** 延期（阶段 B）。四条事务落笔见 domain.delay 的注释。 */
  delay(id: string, args: DelayArgs): WriteResult {
    return this.#apply(id, (item, env) => delay(item, args, env))
  }

  /** 找回页搜索（P1 批次 5）。local-only 的宽口径：标题/步骤/备注/标签/时间线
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
  createDrafts(drafts: CaptureDraftInput[], batchId?: string):
    { items: Item[]; revision: number; alreadySaved?: true } {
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
        this.#insertNew(item, change, env)
        if (d.domain !== item.domain) this.#applyIn(item.id, (it, e) => setDomain(it, d.domain, e), env)
        if (d.remindAt) this.#applyIn(item.id, (it, e) => patchItem(it, { remindAt: d.remindAt }, e), env)
        if (d.businessDate && d.businessDate !== item.businessDate) {
          this.#applyIn(item.id, (it, e) => patchItem(it, { businessDate: d.businessDate }, e), env)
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
  #insertNew(item: Item, change: ItemChange, env: Env): void {
    this.#insertRow(item)
    this.#writeTimeline(item.id, change, env)
    this.#writeOutbox(item.id, change, env)
    this.#db.run(
      `INSERT INTO edit_log (at_ms, source, item_id, field, op, old_value, new_value, batch_id)
       VALUES (?, 'ui', ?, NULL, 'create', NULL, ?, ?)`,
      env.nowMs, item.id, item.text, this.#ids.batch(),
    )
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

    this.#db.tx(() => {
      const item = this.get(id)
      const change = deleteItem(item, env)

      this.#writeOutbox(id, change, env)      // 必须在删行之前
      this.#db.run(
        `INSERT INTO mobile_tombstones (item_id, local_item_id, deleted_at_ms, origin, last_known_type)
         VALUES (?, ?, ?, 'pc', ?)
         ON CONFLICT(item_id) DO UPDATE SET deleted_at_ms = excluded.deleted_at_ms`,
        id, id, env.nowMs, item.type,
      )
      this.#db.run(
        `INSERT INTO edit_log (at_ms, source, item_id, field, op, old_value, new_value, batch_id)
         VALUES (?, 'ui', ?, NULL, 'delete', ?, NULL, ?)`,
        env.nowMs, id, item.text, this.#ids.batch(),
      )
      this.#db.run('DELETE FROM items WHERE id = ?', id)
    })

    this.#revision++
    return { id, revision: this.#revision }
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
  batch(ids: string[], op: BatchOp, arg?: { status?: CanonicalStatus; priority?: Priority }):
    { done: string[]; failed: { id: string; code: string }[]; revision: number } {
    const done: string[] = []
    const failed: { id: string; code: string }[] = []

    for (const id of ids) {
      try {
        switch (op) {
          case 'status':
            if (!arg?.status) throw new DomainError('BAD_FIELD', '缺目标状态')
            this.setStatus(id, arg.status); break
          case 'priority':
            this.patch(id, { priority: arg?.priority ?? 'normal' }); break
          case 'myDay':
            this.#setMyDay(id); break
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
  #setMyDay(id: string): WriteResult {
    return this.#apply(id, (item, env) => setPlanDate(item, env.today, env))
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
         due_at, due_updated_at_ms, photos, category, severity, priority,
         tags, next_steps, my_day_date, domain,
         domain_updated_at_ms, domain_updated_by, domain_asserted,
         my_day_updated_at_ms, my_day_updated_by, my_day_asserted
       ) VALUES (?,?,?,?,?,?, ?,?,?, ?,?,?,?,?,?, ?,?,?,?, ?,?,?,?,?,?)`,
      it.id, it.type, it.status, it.text, it.businessDate, it.createdBy,
      it.createdAtMs, it.updatedAtMs, it.statusUpdatedAtMs,
      it.dueAt ?? null, it.dueUpdatedAtMs ?? null,
      JSON.stringify(it.photos), it.category ?? null, it.severity ?? null,
      it.priority === 'high' ? 'high' : null,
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
  #apply(id: string, compute: (item: Item, env: Env) => ItemChange): WriteResult {
    const env: Env = { nowMs: this.#clock.nowMs(), today: this.#clock.today() }

    const item = this.#db.tx(() => {
      this.#applyIn(id, compute, env)
      return this.get(id)                  // 返回**权威**版本，不是计算出来的猜测
    })

    this.#revision++
    return { item, revision: this.#revision }
  }

  /** #apply 的事务内部分：读旧行 → 算变更 → 三表落笔。调用方负责包事务、涨 revision。
   *  随手记的批量保存也走这一段，领域规则只有这一份。 */
  #applyIn(id: string, compute: (item: Item, env: Env) => ItemChange, env: Env): void {
    const before = this.get(id)          // 事务内读，避免读到一半被改
    const change = compute(before, env)

    /* linkBatch：延期记录要和这次字段改动共用同一个批次号。
     * timeline 没有 batch 列，把批次号写进它的 event_id，
     * 审计时和 edit_log.batch_id 对得上（任务单 §3.5）。 */
    const batch = change.timeline.linkBatch ? this.#ids.batch() : undefined
    this.#writePatch(id, before, change, env, batch)
    this.#writeTimeline(id, change, env, batch)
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

  #writePatch(id: string, before: Item, change: ItemChange, env: Env, sharedBatch?: string): void {
    const entries = Object.entries(change.patch)
    if (entries.length === 0) return

    const sets: string[] = []
    const args: (string | number | null)[] = []
    const batch = sharedBatch ?? this.#ids.batch()

    for (const [field, value] of entries) {
      const col = FIELD_TO_COLUMN[field]
      if (!col) throw new DomainError('INTERNAL', `字段 ${field} 没有列映射`)
      sets.push(`${col} = ?`)
      args.push(toSqlValue(field, value))

      // 审计：每一次字段级改动都记一行（`00` §2.5）
      this.#db.run(
        `INSERT INTO edit_log (at_ms, source, item_id, field, op, old_value, new_value, batch_id)
         VALUES (?, 'ui', ?, ?, 'set', ?, ?, ?)`,
        env.nowMs, id, field,
        toLogValue((before as unknown as Record<string, unknown>)[field]),
        toLogValue(value), batch,
      )
    }
    args.push(id)
    this.#db.run(`UPDATE items SET ${sets.join(', ')} WHERE id = ?`, ...args)
  }

  #writeTimeline(id: string, change: ItemChange, env: Env, sharedBatch?: string): void {
    this.#db.run(
      'INSERT INTO timeline (item_id, at_ms, action, content, event_id) VALUES (?, ?, ?, ?, ?)',
      id, env.nowMs, change.timeline.action, change.timeline.content, sharedBatch ?? this.#ids.timeline(),
    )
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
