import { isDeepStrictEqual } from 'node:util'
import type { Db, SqlParam } from '../db.ts'
import { localInstant, nextDayStartMs } from '../domain/date.ts'
import { RpcError } from '../errors.ts'
import { noteExcerpt } from './markdown.ts'
import { applyPropsPatch, buildFieldView, NotePropsError } from './props.ts'
import { canonicalNoteTemplateJson } from './template-normalize.ts'
import { evaluateDefaults, renderTitleHint } from './template-values.ts'
import type { NoteTemplateStore } from './template-store.ts'
import type { NoteProps, NoteTemplateDefinition, NoteTemplateEntry } from './template-types.ts'
import { registerNoteBatch, writeNoteAudit } from './note-audit.ts'
import { searchNotes, type NoteSearchQuery } from './note-search.ts'
import { expectedRevision as revisionParam, noteId, noteParams, parseNoteCreate, parseNoteList, parseNoteOrigin, parseNotePatch, templateId as templateIdParam } from './note-validation.ts'
import type { NoteCreateParams, NoteDetail, NoteLinkView, NoteListParams, NoteListResult, NoteMutationResult, NoteOrigin, NotePatch, NoteSearchResultView, NoteSummary, NoteTemplateStatus, NoteUiOrigin, TrashedNote } from './note-types.ts'

export interface NoteServiceDeps {
  db: Db
  clock: { nowMs(): number; today(): string }
  newId(prefix: string): string
  templates: NoteTemplateStore
}
interface NoteRow {
  id: string; template_id: string; def_hash: string; title: string; body: string; props: string
  domain: 'work' | 'daily'; project_id: string | null; business_date: string; revision: number
  created_at_ms: number; updated_at_ms: number; trashed_at_ms: number | null; purge_after_ms: number | null
}
interface Context {
  snapshot: NoteTemplateDefinition; current: NoteTemplateEntry | null; definition: NoteTemplateDefinition
  props: NoteProps; status: NoteTemplateStatus
}
interface ReadPage {
  templates: Map<string, NoteTemplateEntry>
  definitions: Map<string, NoteTemplateDefinition>
  history: Map<string, string[]>
  stats: Map<string, { total: number; done: number }>
}
const DAY = 86400000
const deferredKey = (id: string) => `note_purge_deferred:${id}`

export class NoteConflictError extends RpcError {
  readonly latest: NoteDetail
  constructor(latest: NoteDetail) { super('CONFLICT', '笔记已被修改，请重新加载'); this.name = 'NoteConflictError'; this.latest = latest }
}

export class NoteService {
  readonly #db: Db
  readonly #clock: NoteServiceDeps['clock']
  readonly #newId: NoteServiceDeps['newId']
  readonly #templates: NoteTemplateStore
  #revision = 0
  constructor({ db, clock, newId, templates }: NoteServiceDeps) {
    this.#db = db; this.#clock = clock; this.#newId = newId; this.#templates = templates
  }
  get revision(): number { return this.#revision }

  /** 跨实体事务由调用方提交后统一递增，回滚时不得调用。 */
  markCommitted(): void {
    if (this.#db.inTransaction) throw new RpcError('BAD_FIELD', '请在外层事务提交后更新版本')
    this.#revision++
  }

  list(query: NoteListParams = {}): NoteListResult {
    const q = noteParams(parseNoteList, query), sort = q.sort ?? 'updated', column = sort === 'updated' ? 'updated_at_ms' : 'business_date'
    if (q.from && q.to && q.from > q.to) throw new RpcError('BAD_PARAMS', '起始日期不得晚于结束日期')
    const filters = { templateId: q.templateId ?? null, projectId: q.projectId ?? null, domain: q.domain ?? null, from: q.from ?? null, to: q.to ?? null, sort }
    const where = ['trashed_at_ms IS NULL'], args: SqlParam[] = []
    const add = (sql: string, value: SqlParam) => { where.push(sql); args.push(value) }
    if (q.templateId) add('template_id=?', q.templateId)
    if (q.domain) add('domain=?', q.domain)
    if (q.projectId === 'none') where.push('project_id IS NULL')
    else if (q.projectId) add('project_id=?', q.projectId)
    if (q.from) add('business_date>=?', q.from)
    if (q.to) add('business_date<=?', q.to)
    if (q.cursor) {
      let cursor: { filters: unknown; value: unknown; id: unknown; v: unknown }
      try {
        if (!/^[A-Za-z0-9_-]+$/.test(q.cursor)) throw new Error('cursor')
        cursor = JSON.parse(Buffer.from(q.cursor, 'base64url').toString('utf8')) as typeof cursor
        if (!cursor || cursor.v !== 1 || !isDeepStrictEqual(cursor.filters, filters) || typeof cursor.id !== 'string'
          || (sort === 'updated' ? typeof cursor.value !== 'number' || !Number.isSafeInteger(cursor.value) : typeof cursor.value !== 'string')) throw new Error('cursor')
      } catch { throw new RpcError('BAD_PARAMS', '分页游标不合法或与查询条件不匹配') }
      where.push(`(${column}<? OR (${column}=? AND id>?))`)
      args.push(cursor.value as string | number, cursor.value as string | number, cursor.id as string)
    }
    const limit = q.limit ?? 50
    const rows = this.#db.all<NoteRow>(`SELECT * FROM notes WHERE ${where.join(' AND ')} ORDER BY ${column} DESC,id ASC LIMIT ?`, ...args, limit + 1)
    const page = rows.slice(0, limit), last = page.at(-1)
    return { notes: this.#summaries(page), nextCursor: rows.length > limit && last
      ? Buffer.from(JSON.stringify({ v: 1, filters, value: last[column], id: last.id })).toString('base64url') : null }
  }

  today(): NoteSummary[] {
    // 与主进程 clock.today() 共用 day-clock 选定的进程时区，午夜区间兼容夏令时。
    const start = localInstant(this.#clock.today(), 0, 0), end = nextDayStartMs(start)
    return this.#summaries(this.#db.all<NoteRow>(`SELECT * FROM notes WHERE trashed_at_ms IS NULL
      AND ((created_at_ms>=? AND created_at_ms<?) OR (updated_at_ms>=? AND updated_at_ms<?))
      ORDER BY updated_at_ms DESC,id ASC LIMIT 20`, start, end, start, end))
  }

  /** 关键字搜索（契约 §十三）：查询语义在 note-search.ts；当前可用模板一次取齐，取不到时搜索按快照判断字段类型。 */
  search(query: NoteSearchQuery): NoteSearchResultView {
    const current = new Map<string, NoteTemplateDefinition>()
    for (const entry of this.#templates.list()) if (entry.status === 'ok' && entry.id && entry.definition && !current.has(entry.id)) current.set(entry.id, entry.definition)
    const result = searchNotes(this.#db, query, { definitionFor: id => current.get(id) ?? null })
    const notes = this.summaries(result.ids)
    return { notes, hits: result.hits, nextCursor: result.nextCursor, ...(result.empty ? { empty: true as const } : {}) }
  }

  summaries(ids: string[]): NoteSummary[] {
    const validated = ids.map(id => noteParams(noteId, id)), rows = new Map<string, NoteRow>()
    for (const batch of batches([...new Set(validated)])) {
      for (const row of this.#db.all<NoteRow>(`SELECT * FROM notes WHERE id IN (${placeholders(batch)}) AND trashed_at_ms IS NULL`, ...batch)) rows.set(row.id, row)
    }
    return this.#summaries(validated.flatMap(id => rows.has(id) ? [rows.get(id)!] : []))
  }
  get(id: string): NoteDetail { return this.#detail(this.#row(noteParams(noteId, id))) }

  create(input: NoteCreateParams, origin: NoteOrigin): NoteMutationResult {
    const p = noteParams(parseNoteCreate, input), who = noteParams(parseNoteOrigin, origin)
    return this.#write(() => {
      const template = this.#available(p.templateId), def = template.definition!, now = this.#clock.nowMs()
      const props = patchProps(def, def, {}, evaluateDefaults(def, now), who)
      const values = patchProps(def, def, props, p.props ?? {}, who)
      const day = p.businessDate ?? this.#clock.today(), project = p.projectId ?? null
      this.#checkProject(project)
      const title = p.title ?? [...(renderTitleHint(def, values, day) ?? '')].slice(0, 200).join(''), body = p.body ?? template.body
      noteParams(parseNotePatch, { title, body, businessDate: day })
      this.#snapshot(template, now)
      const id = this.#newId('note'), action = registerNoteBatch(this.#db, who, now, this.#newId)
      this.#db.run(`INSERT INTO notes(id,template_id,def_hash,title,body,props,domain,project_id,business_date,created_at_ms,updated_at_ms,created_by)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, id, p.templateId, template.defHash!, title, body, JSON.stringify(values),
      p.domain ?? def.system.domain.default ?? 'work', project, day, now, now, who.source)
      writeNoteAudit(this.#db, action, 'create', id, null, 1)
      return { note: this.get(id) }
    })
  }

  update(id: string, patch: NotePatch, expectedRevision: number, origin: NoteOrigin): NoteMutationResult {
    id = noteParams(noteId, id)
    const p = noteParams(parseNotePatch, patch), who = noteParams(parseNoteOrigin, origin)
    noteParams(revisionParam, expectedRevision)
    return this.#write(() => {
      const row = this.#locked(id, expectedRevision), context = this.#context(row)
      this.#active(row)
      const values = patchProps(context.definition, context.snapshot, context.props, p.props ?? {}, who)
      if (p.projectId !== undefined && p.projectId !== row.project_id) this.#checkProject(p.projectId)
      const changes: [string, unknown, unknown][] = []
      const fields = { title: row.title, body: row.body, domain: row.domain, projectId: row.project_id, businessDate: row.business_date }
      for (const key of Object.keys(fields) as (keyof typeof fields)[]) {
        if (p[key] !== undefined && p[key] !== fields[key]) changes.push([key, fields[key], p[key]])
      }
      for (const key of new Set([...Object.keys(context.props), ...Object.keys(values)])) {
        if (!isDeepStrictEqual(context.props[key], values[key]) || Object.hasOwn(context.props, key) !== Object.hasOwn(values, key)) changes.push([`props.${key}`, context.props[key], values[key]])
      }
      const adopt = context.status === 'updated' && buildFieldView(context.current!.definition, context.snapshot, values).canAutoAdopt
      if (!changes.length && !adopt) throw new RpcError('NO_CHANGE', '笔记没有变化')
      const now = this.#clock.nowMs(), action = registerNoteBatch(this.#db, who, now, this.#newId)
      if (adopt) this.#snapshot(context.current!, now)
      this.#db.run(`UPDATE notes SET title=?,body=?,domain=?,project_id=?,business_date=?,props=?,def_hash=?,revision=revision+1,updated_at_ms=? WHERE id=?`,
        p.title ?? row.title, p.body ?? row.body, p.domain ?? row.domain, p.projectId === undefined ? row.project_id : p.projectId,
        p.businessDate ?? row.business_date, JSON.stringify(values), adopt ? context.current!.defHash! : row.def_hash, now, id)
      for (const [field, oldValue, newValue] of changes) writeNoteAudit(this.#db, action, 'update', id, row.revision, row.revision + 1, field, oldValue, newValue)
      if (adopt) writeNoteAudit(this.#db, action, 'template_adopt', id, row.revision, row.revision + 1, null, null, null,
        { fromDefHash: row.def_hash, toDefHash: context.current!.defHash })
      return { note: this.get(id) }
    })
  }

  switchTemplate(id: string, templateId: string, expectedRevision: number, origin: NoteUiOrigin): NoteMutationResult {
    id = noteParams(noteId, id); templateId = noteParams(templateIdParam, templateId)
    const who = this.#ui(origin); noteParams(revisionParam, expectedRevision)
    return this.#write(() => {
      const row = this.#locked(id, expectedRevision); this.#active(row)
      const template = this.#available(templateId)
      if (row.template_id === templateId && row.def_hash === template.defHash) throw new RpcError('NO_CHANGE', '模板没有变化')
      const sameTemplate = row.template_id === templateId
      if (sameTemplate && !buildFieldView(template.definition, this.#context(row).snapshot, JSON.parse(row.props) as NoteProps).canAutoAdopt) {
        throw new RpcError('BAD_FIELD', '字段类型与模板不符，请通过模板迁移处理')
      }
      const now = this.#clock.nowMs(), action = registerNoteBatch(this.#db, who, now, this.#newId)
      this.#snapshot(template, now)
      this.#db.run('UPDATE notes SET template_id=?,def_hash=?,revision=revision+1,updated_at_ms=? WHERE id=?', templateId, template.defHash!, now, id)
      writeNoteAudit(this.#db, action, sameTemplate ? 'template_adopt' : 'template_switch', id, row.revision, row.revision + 1, null, null, null,
        { fromDefHash: row.def_hash, toDefHash: template.defHash })
      return { note: this.get(id) }
    })
  }

  trash(id: string, expectedRevision: number, origin: NoteUiOrigin): NoteMutationResult {
    id = noteParams(noteId, id); const who = this.#ui(origin); noteParams(revisionParam, expectedRevision)
    return this.#write(() => {
      const row = this.#locked(id, expectedRevision), now = this.#clock.nowMs(), action = registerNoteBatch(this.#db, who, now, this.#newId)
      this.#db.run('UPDATE notes SET trashed_at_ms=?,purge_after_ms=?,revision=revision+1,updated_at_ms=? WHERE id=?', now, now + 30 * DAY, now, id)
      this.#db.run('DELETE FROM meta WHERE k=?', deferredKey(id))
      writeNoteAudit(this.#db, action, 'trash', id, row.revision, row.revision + 1)
      return { note: this.get(id) }
    })
  }

  restore(id: string, origin: NoteUiOrigin): NoteMutationResult {
    id = noteParams(noteId, id); const who = this.#ui(origin)
    return this.#write(() => {
      const row = this.#row(id)
      if (row.trashed_at_ms === null) throw new RpcError('NO_CHANGE', '笔记不在回收站')
      const now = this.#clock.nowMs(), action = registerNoteBatch(this.#db, who, now, this.#newId)
      this.#db.run('UPDATE notes SET trashed_at_ms=NULL,purge_after_ms=NULL,revision=revision+1,updated_at_ms=? WHERE id=?', now, id)
      this.#db.run('DELETE FROM meta WHERE k=?', deferredKey(id))
      writeNoteAudit(this.#db, action, 'restore', id, row.revision, row.revision + 1)
      return { note: this.get(id) }
    })
  }

  trashList(): TrashedNote[] {
    const now = this.#clock.nowMs()
    const rows = this.#db.all<NoteRow>('SELECT * FROM notes WHERE trashed_at_ms IS NOT NULL ORDER BY trashed_at_ms DESC,id ASC')
    const summaries = this.#summaries(rows), deferred = new Map<string, string>()
    for (const batch of batches(rows.map(row => deferredKey(row.id)))) {
      for (const flag of this.#db.all<{ k: string; v: string }>(`SELECT k,v FROM meta WHERE k IN (${placeholders(batch)})`, ...batch)) deferred.set(flag.k, flag.v)
    }
    return rows.map((row, index) => ({
      ...summaries[index]!, trashedAtMs: row.trashed_at_ms!, purgeAfterMs: row.purge_after_ms!,
      remainingDays: Math.max(0, Math.ceil((row.purge_after_ms! - now) / DAY)), deferred: deferred.get(deferredKey(row.id)) === String(row.trashed_at_ms),
    }))
  }

  /** 持久标记限定当前这次删除，后续启动不会重复延期。 */
  deferOverdue(nowMs = this.#clock.nowMs()): { deferred: number } {
    if (!Number.isSafeInteger(nowMs)) throw new RpcError('BAD_PARAMS', '延后检查时间不合法')
    let deferred = 0
    this.#db.tx(() => {
      for (const row of this.#db.all<NoteRow>('SELECT * FROM notes WHERE purge_after_ms<? ORDER BY purge_after_ms,id', nowMs - 7 * DAY)) {
        if (this.#deferred(row)) continue
        this.#db.run('UPDATE notes SET purge_after_ms=? WHERE id=?', nowMs + 7 * DAY, row.id)
        this.#db.run('INSERT OR REPLACE INTO meta(k,v) VALUES (?,?)', deferredKey(row.id), String(row.trashed_at_ms))
        deferred++
      }
    })
    if (deferred) this.#revision++
    return { deferred }
  }

  purgeDue(nowMs: number): { purged: number } {
    if (!Number.isSafeInteger(nowMs)) throw new RpcError('BAD_PARAMS', '清理时间不合法')
    let purged = 0
    this.#db.tx(() => {
      const rows = this.#db.all<NoteRow>('SELECT * FROM notes WHERE purge_after_ms<=? ORDER BY purge_after_ms,id LIMIT 50', nowMs)
      const action = { at: nowMs, batchId: this.#newId('nb'), origin: { source: 'maintenance' } } as const
      for (const row of rows) {
        this.#db.run('DELETE FROM note_edit_log WHERE note_id=?', row.id)
        this.#db.run('DELETE FROM notes WHERE id=?', row.id)
        this.#db.run('DELETE FROM meta WHERE k=?', deferredKey(row.id))
        writeNoteAudit(this.#db, action, 'purge', row.id, null, null)
        purged++
      }
    })
    if (purged) this.#revision++
    return { purged }
  }

  #write<T>(fn: () => T): T { const result = this.#db.tx(fn); this.#revision++; return result }
  #row(id: string): NoteRow {
    const row = this.#db.get<NoteRow>('SELECT * FROM notes WHERE id=?', id)
    if (!row) throw new RpcError('NOT_FOUND', '找不到笔记')
    return row
  }
  #locked(id: string, revision: number): NoteRow {
    const row = this.#row(id)
    if (row.revision !== revision) throw new NoteConflictError(this.#detail(row))
    return row
  }
  #active(row: NoteRow): void { if (row.trashed_at_ms !== null) throw new RpcError('BAD_FIELD', '请先从回收站恢复笔记') }
  #ui(origin: NoteUiOrigin): NoteUiOrigin {
    const who = noteParams(parseNoteOrigin, origin)
    if (who.source !== 'ui') throw new RpcError('FORBIDDEN', '此操作只允许界面调用')
    return who
  }
  #checkProject(id: string | null): void {
    if (id !== null && !this.#db.get('SELECT 1 FROM projects WHERE id=? AND archived_at_ms IS NULL', id)) throw new RpcError('BAD_FIELD', '工程不存在或已归档')
  }
  #available(id: string): NoteTemplateEntry {
    const entry = this.#templates.get(id)
    if (!entry || entry.status !== 'ok' || !entry.definition || !entry.defHash) throw new RpcError('TEMPLATE_UNAVAILABLE', '模板不可用或已缺失')
    return entry
  }
  #snapshot(entry: NoteTemplateEntry, now: number): void {
    const def = entry.definition!
    this.#db.run('INSERT OR IGNORE INTO note_template_snapshots(def_hash,template_id,format,name,definition,captured_at_ms) VALUES (?,?,?,?,?,?)',
      entry.defHash!, def.id, def.format, def.name, canonicalNoteTemplateJson(def), now)
  }
  #readPage(rows: NoteRow[]): ReadPage {
    const templates = new Map<string, NoteTemplateEntry>(), definitions = new Map<string, NoteTemplateDefinition>()
    // 保持 store.get 的选择规则：优先正常解析的 ID，再取从坏 YAML 恢复的 ID。
    for (const entry of this.#templates.list()) {
      if (entry.id && (!templates.has(entry.id) || templates.get(entry.id)!.diagnostics.some(d => d.code === 'yaml_syntax')
        && !entry.diagnostics.some(d => d.code === 'yaml_syntax'))) templates.set(entry.id, entry)
    }
    const history = new Map<string, string[]>(), stats: ReadPage['stats'] = new Map()
    const hashes = new Set(rows.map(row => row.def_hash))
    for (const ids of batches([...new Set(rows.map(row => row.id))])) {
      for (const log of this.#db.all<{ note_id: string; meta: string }>(`SELECT note_id,meta FROM note_edit_log
        WHERE note_id IN (${placeholders(ids)}) AND op IN ('template_adopt','template_switch') AND meta IS NOT NULL ORDER BY id DESC`, ...ids)) {
        const meta = JSON.parse(log.meta) as { fromDefHash?: string }
        if (!meta.fromDefHash) continue
        const chain = history.get(log.note_id) ?? []
        chain.push(meta.fromDefHash); history.set(log.note_id, chain); hashes.add(meta.fromDefHash)
      }
      for (const count of this.#db.all<{ note_id: string; total: number; done: number }>(`SELECT l.note_id,count(*) AS total,coalesce(sum(i.canonical_status='DONE'),0) AS done
        FROM note_links l JOIN items i ON i.id=l.item_id WHERE l.note_id IN (${placeholders(ids)}) AND l.rel='action' GROUP BY l.note_id`, ...ids)) {
        stats.set(count.note_id, { total: count.total, done: count.done })
      }
    }
    for (const batch of batches([...hashes])) {
      for (const snapshot of this.#db.all<{ def_hash: string; definition: string }>(`SELECT def_hash,definition FROM note_template_snapshots WHERE def_hash IN (${placeholders(batch)})`, ...batch)) {
        definitions.set(snapshot.def_hash, JSON.parse(snapshot.definition) as NoteTemplateDefinition)
      }
    }
    return { templates, definitions, history, stats }
  }
  #context(row: NoteRow, page = this.#readPage([row])): Context {
    const definition = (hash: string) => {
      const def = page.definitions.get(hash)
      if (!def) throw new RpcError('INTERNAL', '缺少笔记模板快照')
      return def
    }
    const own = definition(row.def_hash), snapshot = { ...own, fields: [...own.fields] }, known = new Set(own.fields.map(f => f.key))
    // 历史只补 label/类型；不可用时当前定义仍是该笔记自身快照，不能复活孤儿字段。
    for (const hash of page.history.get(row.id) ?? []) {
      for (const field of definition(hash).fields) {
        if (!known.has(field.key)) { snapshot.fields.push(field); known.add(field.key) }
      }
    }
    const current = page.templates.get(row.template_id) ?? null
    const status: NoteTemplateStatus = !current ? 'missing' : current.status !== 'ok' || !current.definition ? 'unavailable'
      : current.defHash === row.def_hash ? 'ok' : 'updated'
    return { snapshot, current, definition: current?.status === 'ok' && current.definition ? current.definition : own,
      props: JSON.parse(row.props) as NoteProps, status }
  }
  #summaries(rows: NoteRow[]): NoteSummary[] {
    const page = this.#readPage(rows)
    return rows.map(row => this.#summary(row, page))
  }
  #summary(row: NoteRow, page: ReadPage): NoteSummary {
    const { definition, props, status } = this.#context(row, page)
    const stats = page.stats.get(row.id) ?? { total: 0, done: 0 }
    const system: Record<string, { label: string; value: unknown }> = {
      $businessDate: { label: '业务日', value: row.business_date }, $updated: { label: '修改时间', value: row.updated_at_ms },
      $actions: { label: '待办', value: stats }, $project: { label: '工程', value: row.project_id }, $domain: { label: '领域', value: row.domain },
    }
    return { id: row.id, templateId: row.template_id, templateStatus: status, title: row.title, excerpt: noteExcerpt(row.body),
      listValues: definition.list.map(key => ({ key, label: system[key]?.label ?? definition.fields.find(f => f.key === key)?.label ?? key,
        value: system[key]?.value ?? props[key] ?? null })),
      domain: row.domain, projectId: row.project_id, businessDate: row.business_date, createdAtMs: row.created_at_ms,
      updatedAtMs: row.updated_at_ms, revision: row.revision,
      ...(definition.actions.includes('split_tasks') || definition.list.includes('$actions') || stats.total ? { actionStats: stats } : {}) }
  }
  #detail(row: NoteRow): NoteDetail {
    const page = this.#readPage([row]), context = this.#context(row, page)
    const links = this.#db.all<NoteLinkView>(`SELECT id,note_id AS noteId,rel,item_id AS itemId,target_note_id AS targetNoteId,
      source_block_id AS sourceBlockId,created_at_ms AS createdAtMs,created_by AS createdBy,batch_id AS batchId
      FROM note_links WHERE note_id=? OR target_note_id=? ORDER BY created_at_ms,id`, row.id, row.id)
    return { ...this.#summary(row, page), body: row.body, props: context.props, defHash: row.def_hash,
      fields: buildFieldView(context.definition, context.snapshot, context.props).fields,
      links: links.map(link => ({ ...link })), trashed: row.trashed_at_ms !== null,
      ...(row.trashed_at_ms !== null ? { trashedAtMs: row.trashed_at_ms, purgeAfterMs: row.purge_after_ms! } : {}) }
  }
  #deferred(row: NoteRow): boolean {
    return this.#db.get<{ v: string }>('SELECT v FROM meta WHERE k=?', deferredKey(row.id))?.v === String(row.trashed_at_ms)
  }
}

function batches<T>(values: T[]): T[][] {
  const result: T[][] = []
  for (let i = 0; i < values.length; i += 500) result.push(values.slice(i, i + 500))
  return result
}
function placeholders(values: unknown[]): string { return values.map(() => '?').join(',') }

function patchProps(def: NoteTemplateDefinition, snapshot: NoteTemplateDefinition, props: NoteProps, patch: unknown, origin: NoteOrigin): NoteProps {
  try { return applyPropsPatch(def.fields, snapshot.fields, props, patch, { allowDiscard: origin.source === 'ui' }) }
  catch (error) { if (error instanceof NotePropsError) throw new RpcError('BAD_FIELD', error.message); throw error }
}
