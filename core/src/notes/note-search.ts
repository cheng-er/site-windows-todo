import { createHash } from 'node:crypto'
import type { Db, SqlValue } from '../db.ts'
import { DomainError } from '../domain/item.ts'
import { isDateKey } from '../domain/date.ts'
import { noteExcerpt } from './markdown.ts'
import type { NoteTemplateDefinition, NoteTemplateField } from './template-types.ts'

export interface NoteSearchQuery {
  text: string
  templateId?: string
  projectId?: string | 'none'
  domain?: 'work' | 'daily'
  from?: string
  to?: string
  cursor?: string | null
  limit?: number
}

export interface NoteSearchHit {
  field: 'title' | 'body' | `props.${string}`
  snippet: string
}

export interface NoteSearchResult {
  ids: string[]
  hits: Record<string, NoteSearchHit>
  nextCursor: string | null
  empty?: true
}

interface SearchField {
  hash: string
  key: string
  type: NoteTemplateField['type']
  options: { key: string; label: string }[]
}
interface SearchRow { id: string; updated_at_ms: number; title_hit: number }
interface Cursor { v: 1; scope: string; titleHit: number; updated: number; id: string }

const fold = (text: string): string => text.replace(/[A-Z]/g, c => c.toLowerCase())
const contains = (text: string, query: string): boolean => fold(text).includes(fold(query))
const digest = (text: string): string => createHash('sha256').update(text).digest('hex')
const badField = (message: string): never => { throw new DomainError('BAD_FIELD', message) }

function decodeCursor(raw: string, scope: string): Cursor {
  let value: unknown
  try {
    if (!/^[A-Za-z0-9_-]+$/.test(raw) || raw.length > 4096) return badField('搜索游标无效')
    const bytes = Buffer.from(raw, 'base64url')
    if (bytes.toString('base64url') !== raw) return badField('搜索游标无效')
    value = JSON.parse(bytes.toString('utf8'))
  } catch { return badField('搜索游标无效') }
  if (!value || typeof value !== 'object') return badField('搜索游标无效')
  const c = value as Cursor
  if (c.v !== 1 || c.scope !== scope || ![0, 1].includes(c.titleHit) || !Number.isSafeInteger(c.updated)
    || typeof c.id !== 'string' || !c.id) return badField('搜索游标与当前查询不符')
  return c
}

function snippet(value: string, query: string): string {
  const plain = noteExcerpt(value, Infinity)
  const offset = fold(plain).indexOf(fold(query))
  // 原始 Markdown 的链接目标、语法也可能命中；被去掉后显示纯文本开头。
  if (offset < 0) return Array.from(plain).slice(0, 80).join('')
  const start = Array.from(plain.slice(0, offset)).length
  return Array.from(plain).slice(Math.max(0, start - 40), start + Array.from(query).length + 40).join('')
}

function fieldHit(field: SearchField, value: unknown, query: string): string | null {
  if ((field.type === 'text' || field.type === 'url') && typeof value === 'string' && contains(value, query)) return value
  if ((field.type === 'people' || field.type === 'tags') && Array.isArray(value)) {
    return value.find((v): v is string => typeof v === 'string' && contains(v, query)) ?? null
  }
  if (field.type === 'select' && typeof value === 'string') return field.options.find(o => o.key === value)?.label ?? null
  if (field.type === 'multiselect' && Array.isArray(value)) return field.options.find(o => value.includes(o.key))?.label ?? null
  return null
}

/** 同步、只读搜索。定义按 templateId 缓存一次；快照仅用于识别旧字段的类型。 */
export function searchNotes(
  db: Db,
  q: NoteSearchQuery,
  deps: { definitionFor(templateId: string): NoteTemplateDefinition | null },
): NoteSearchResult {
  const text = q.text.trim()
  if (!text) return { ids: [], hits: {}, nextCursor: null, empty: true }
  if (Array.from(text).length > 100) return badField('搜索关键字最多 100 字')
  if (hasControlOrLoneSurrogate(text)) return badField('搜索关键字不能包含控制字符')
  const requestedLimit = q.limit ?? 50
  if (!Number.isInteger(requestedLimit) || requestedLimit < 1) return badField('搜索条数须为正整数')
  const limit = Math.min(100, requestedLimit)
  if (q.domain !== undefined && q.domain !== 'work' && q.domain !== 'daily') return badField('搜索归属无效')
  if ((q.from !== undefined && !isDateKey(q.from)) || (q.to !== undefined && !isDateKey(q.to))
    || (q.from !== undefined && q.to !== undefined && q.from > q.to)) return badField('搜索日期范围无效')

  const where = ['n.trashed_at_ms IS NULL']
  const params: Record<string, SqlValue> = {}
  if (q.templateId !== undefined) { where.push('n.template_id = $templateId'); params.templateId = q.templateId }
  if (q.projectId === 'none') where.push('n.project_id IS NULL')
  else if (q.projectId !== undefined) { where.push('n.project_id = $projectId'); params.projectId = q.projectId }
  if (q.domain !== undefined) { where.push('n.domain = $domain'); params.domain = q.domain }
  if (q.from !== undefined) { where.push('n.business_date >= $from'); params.from = q.from }
  if (q.to !== undefined) { where.push('n.business_date <= $to'); params.to = q.to }
  const scope = digest(JSON.stringify([text, q.templateId ?? null, q.projectId ?? null, q.domain ?? null, q.from ?? null, q.to ?? null]))
  const cursor = q.cursor == null ? null : decodeCursor(q.cursor, scope)
  const filter = where.join(' AND ')

  // 同一 templateId 的不同历史快照不能混为一份定义。只读快照表，不调用笔记服务。
  // 快照表很小，直接读；主查询按 f.hash = n.def_hash 连接，多读的未引用快照不会造成误命中。
  const snapshots = q.templateId !== undefined
    ? db.all<{ def_hash: string; template_id: string; definition: string }>(
      'SELECT def_hash, template_id, definition FROM note_template_snapshots WHERE template_id = ?', q.templateId)
    : db.all<{ def_hash: string; template_id: string; definition: string }>(
      'SELECT def_hash, template_id, definition FROM note_template_snapshots')
  const definitions = new Map<string, NoteTemplateDefinition | null>()
  const fields: SearchField[] = []
  for (const s of snapshots) {
    if (!definitions.has(s.template_id)) definitions.set(s.template_id, deps.definitionFor(s.template_id))
    const current = definitions.get(s.template_id)!
    const snapshot = JSON.parse(s.definition) as NoteTemplateDefinition
    const effective = new Map(snapshot.fields.map(f => [f.key, f]))
    for (const f of current?.fields ?? []) effective.set(f.key, f)
    for (const f of effective.values()) {
      if (['text', 'people', 'tags', 'url'].includes(f.type)) fields.push({ hash: s.def_hash, key: f.key, type: f.type, options: [] })
      else if (current && (f.type === 'select' || f.type === 'multiselect')) {
        const options = f.options.filter(o => contains(o.label, text))
        if (options.length) fields.push({ hash: s.def_hash, key: f.key, type: f.type, options })
      }
    }
  }

  params.pattern = '%' + text.replace(/[\\%_]/g, '\\$&') + '%'
  params.fields = JSON.stringify(fields.map(f => ({ ...f, options: f.options.map(o => o.key) })))
  params.limit = limit + 1
  let after = ''
  if (cursor) {
    after = `WHERE title_hit < $titleHit OR (title_hit = $titleHit AND
      (updated_at_ms < $updated OR (updated_at_ms = $updated AND id > $id)))`
    params.titleHit = cursor.titleHit; params.updated = cursor.updated; params.id = cursor.id
  }
  const rows = db.all<SearchRow>(String.raw`
    WITH field_defs AS MATERIALIZED (
      SELECT value ->> 'hash' AS hash, value ->> 'key' AS key, value ->> 'type' AS type,
             value -> 'options' AS options FROM json_each($fields)
    ), matches AS (
      SELECT n.id, n.updated_at_ms, (n.title LIKE $pattern ESCAPE '\') AS title_hit
      FROM notes n WHERE ${filter} AND (
        n.title LIKE $pattern ESCAPE '\' OR n.body LIKE $pattern ESCAPE '\' OR EXISTS (
          SELECT 1 FROM json_each(n.props) p JOIN field_defs f ON f.hash = n.def_hash AND f.key = p.key
          WHERE (f.type IN ('text','url') AND p.type = 'text' AND p.atom LIKE $pattern ESCAPE '\')
             OR (f.type IN ('people','tags') AND p.type = 'array' AND EXISTS (
               SELECT 1 FROM json_each(CASE WHEN p.type = 'array' THEN p.value ELSE '[]' END) v
               WHERE v.type = 'text' AND v.atom LIKE $pattern ESCAPE '\'))
             OR (f.type = 'select' AND p.type = 'text' AND p.atom IN (SELECT value FROM json_each(f.options)))
             OR (f.type = 'multiselect' AND p.type = 'array' AND EXISTS (
               SELECT 1 FROM json_each(CASE WHEN p.type = 'array' THEN p.value ELSE '[]' END) v
               WHERE v.type = 'text' AND v.atom IN (SELECT value FROM json_each(f.options))))
        )
      )
    ) SELECT id, updated_at_ms, title_hit FROM matches ${after}
    ORDER BY title_hit DESC, updated_at_ms DESC, id ASC LIMIT $limit`, params)
  const hasMore = rows.length > limit
  const page = rows.slice(0, limit)
  const hits: Record<string, NoteSearchHit> = {}
  if (page.length) {
    // 只有当前页读取正文并调用 Markdown 摘要；limit + 1 的探测行不算摘要。
    const contents = db.all<{ id: string; title: string; body: string; props: string; def_hash: string }>(`
      SELECT id, title, body, props, def_hash FROM notes WHERE id IN (${page.map(() => '?').join(',')})`, ...page.map(r => r.id))
    const byId = new Map(contents.map(r => [r.id, r]))
    const byHash = new Map<string, SearchField[]>()
    for (const f of fields) { const group = byHash.get(f.hash) ?? []; group.push(f); byHash.set(f.hash, group) }
    for (const r of page) {
      const note = byId.get(r.id)!
      let hit: NoteSearchHit | undefined
      if (r.title_hit) hit = { field: 'title', snippet: note.title }
      else if (contains(note.body, text)) hit = { field: 'body', snippet: snippet(note.body, text) }
      else {
        const props = JSON.parse(note.props) as Record<string, unknown>
        for (const f of byHash.get(note.def_hash) ?? []) {
          const value = fieldHit(f, props[f.key], text)
          if (value !== null) { hit = { field: `props.${f.key}`, snippet: snippet(value, text) }; break }
        }
      }
      // SQL 与 JS 判定不一致（如 props 里有重复键）时降级，不让一条坏行拖垮整次搜索。
      if (!hit) hit = { field: 'body', snippet: noteExcerpt(note.body, 80) }
      Object.defineProperty(hits, r.id, { value: hit, enumerable: true, configurable: true, writable: true })
    }
  }
  const last = page.at(-1)
  const next: Cursor | null = hasMore && last ? { v: 1, scope, titleHit: last.title_hit, updated: last.updated_at_ms, id: last.id } : null
  return { ids: page.map(r => r.id), hits, nextCursor: next ? Buffer.from(JSON.stringify(next)).toString('base64url') : null }
}

/** 控制字符（含 NUL）会让 SQLite LIKE 截断模式；孤立代理项不是合法文本。 */
function hasControlOrLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    if (c < 0x20 || c === 0x7f) return true
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = text.charCodeAt(i + 1)
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true
      i++
    } else if (c >= 0xdc00 && c <= 0xdfff) return true
  }
  return false
}
