import type { Db } from '../db.ts'
import { RpcError } from '../errors.ts'
import { parseNoteBlocks } from './markdown.ts'
import { registerNoteBatch } from './note-audit.ts'
import { auditLink, getLink, insertLink, LINK_COLUMNS, requireActiveNote } from './link-store.ts'
import { noteId, noteParams, parseNoteOrigin } from './note-validation.ts'
import { parseLinkAdd } from './split-validation.ts'
import type { NoteOperationDeps } from './split.ts'
import type { NoteLinkView, NoteOrigin } from './note-types.ts'
import type { ItemNoteRelations, LinkAddInput, LinkedItem, NoteRef, NoteRelations } from './split-types.ts'

export function noteRef(db: Db, id: string): NoteRef | null {
  const row = db.get<{ id: string; title: string; template_id: string; trashed_at_ms: number | null }>('SELECT id,title,template_id,trashed_at_ms FROM notes WHERE id=?', id)
  return row ? { id, title: row.title, templateId: row.template_id, state: row.trashed_at_ms === null ? 'active' : 'trashed' } : null
}
export class NoteLinksService {
  readonly #d: NoteOperationDeps
  constructor(deps: NoteOperationDeps) { this.#d = deps }
  add(input: LinkAddInput, origin: NoteOrigin, inTx?: (out: { link: NoteLinkView; batchId: string; existing?: true }) => void): { link: NoteLinkView; batchId: string; existing?: true } {
    const p = noteParams(parseLinkAdd, input), who = noteParams(parseNoteOrigin, origin), { db, clock, newId, notes } = this.#d
    if (db.inTransaction) throw new RpcError('BAD_FIELD', '关联须拥有外层事务')
    let changed = false
    const out = db.tx(() => {
      requireActiveNote(db, p.noteId)
      if (p.targetNoteId) requireActiveNote(db, p.targetNoteId)
      if (p.itemId && !db.get('SELECT 1 FROM items WHERE id=?', p.itemId)) throw new RpcError('NOT_FOUND', '找不到事项')
      const previous = db.get<NoteLinkView>(`SELECT ${LINK_COLUMNS} FROM note_links WHERE rel='about' AND
        ((note_id=? AND item_id=?) OR (note_id=? AND target_note_id=?) OR (note_id=? AND target_note_id=?))`,
        p.noteId, p.itemId ?? null, p.noteId, p.targetNoteId ?? null, p.targetNoteId ?? null, p.noteId)
      if (previous) {
        const result = { link: previous, batchId: previous.batchId, existing: true as const }
        inTx?.(result)
        return result
      }
      const action = registerNoteBatch(db, who, clock.nowMs(), newId)
      const link: NoteLinkView = { id: newId('link'), noteId: p.noteId, rel: 'about', itemId: p.itemId ?? null,
        targetNoteId: p.targetNoteId ?? null, sourceBlockId: null, createdAtMs: action.at, createdBy: who.source, batchId: action.batchId }
      insertLink(db, link); auditLink(db, action, 'link_add', link)
      if (who.source === 'ui') db.run("INSERT INTO op_batches(id,source,kind,at_ms,meta) VALUES (?,'ui','note.split',?,?)", action.batchId, action.at, JSON.stringify({ action: 'link_add' }))
      changed = true
      const result = { link, batchId: action.batchId }
      inTx?.(result)
      return result
    })
    if (changed) notes.markCommitted()
    return out
  }
  remove(id: string, origin: NoteOrigin): { batchId: string } {
    id = noteParams(noteId, id)
    const who = noteParams(parseNoteOrigin, origin), { db, clock, newId, notes } = this.#d
    if (db.inTransaction) throw new RpcError('BAD_FIELD', '关联须拥有外层事务')
    const out = db.tx(() => {
      const link = getLink(db, id)
      if (!link) throw new RpcError('NOT_FOUND', '关联不存在')
      if (link.rel !== 'about') throw new RpcError('BAD_PARAMS', '只能移除相关关联；拆出来源请使用整批撤销')
      const action = registerNoteBatch(db, who, clock.nowMs(), newId)
      db.run('DELETE FROM note_links WHERE id=?', id); auditLink(db, action, 'link_remove', link)
      if (who.source === 'ui') db.run("INSERT INTO op_batches(id,source,kind,at_ms,meta) VALUES (?,'ui','note.split',?,?)", action.batchId, action.at, JSON.stringify({ action: 'link_remove' }))
      return { batchId: action.batchId }
    })
    notes.markCommitted()
    return out
  }
  relatedForItem(id: string): ItemNoteRelations {
    id = noteParams(noteId, id)
    const { db } = this.#d
    if (!db.get('SELECT 1 FROM items WHERE id=?', id)) throw new RpcError('NOT_FOUND', '找不到事项')
    const links = db.all<NoteLinkView>(`SELECT ${LINK_COLUMNS} FROM note_links WHERE item_id=? ORDER BY created_at_ms,id`, id)
    const source = links.find(l => l.rel === 'action')
    let from: NoteRef | null = source ? noteRef(db, source.noteId) : null
    // 清理笔记会级联删除关系；持久批次保留最小来源摘要，不保留正文。
    if (!from) {
      const ref = db.get<{ id: string; title: string; templateId: string }>(`SELECT json_extract(s.value,'$.id') AS id,
        json_extract(s.value,'$.title') AS title,json_extract(s.value,'$.templateId') AS templateId
        FROM op_batches b,json_each(b.meta,'$.sources') s,json_each(s.value,'$.itemIds') i
        WHERE i.value=? AND NOT EXISTS (SELECT 1 FROM notes n WHERE n.id=json_extract(s.value,'$.id'))
        ORDER BY b.at_ms DESC,b.id,CAST(s.key AS INTEGER) LIMIT 1`, id)
      if (ref) from = { ...ref, state: 'purged' }
    }
    const related = new Map<string, NoteRef>()
    for (const link of links.filter(l => l.rel === 'about' && l.noteId !== from?.id)) {
      const ref = noteRef(db, link.noteId)
      if (ref?.state === 'active') related.set(ref.id, { ...ref, linkId: link.id })
    }
    return { from, related: [...related.values()] }
  }
  linksForNote(id: string): NoteRelations {
    id = noteParams(noteId, id)
    const { db, notes } = this.#d, note = notes.get(id), tasks = parseNoteBlocks(note.body).tasks
    const raw = db.all<NoteLinkView>(`SELECT ${LINK_COLUMNS} FROM note_links WHERE note_id=? OR target_note_id=? ORDER BY created_at_ms,id`, id, id)
    const taskStates: NoteRelations['taskStates'] = {}
    const links = raw.map(link => {
      const item = link.itemId ? db.get<LinkedItem>(`SELECT i.id,i.text,CASE WHEN i.canonical_status='DONE' THEN 'done' ELSE 'open' END AS status,
        i.due_at AS dueAt,p.id AS projectId,p.name AS projectName FROM items i LEFT JOIN item_projects ip ON ip.item_id=i.id LEFT JOIN projects p ON p.id=ip.project_id WHERE i.id=?`, link.itemId) ?? null : null
      if (link.rel === 'action' && link.sourceBlockId) taskStates[link.sourceBlockId] = item?.status ?? 'missing'
      return { ...link, item, targetNote: link.itemId ? null : noteRef(db, link.noteId === id ? link.targetNoteId! : link.noteId),
        sourceInBody: link.rel === 'action' && tasks.some(t => t.blockId === link.sourceBlockId && t.duplicateOf === null) }
    })
    for (const t of tasks) if (t.blockId && t.duplicateOf === null && !Object.hasOwn(taskStates, t.blockId)) taskStates[t.blockId] = 'missing'
    return { links, taskStates, checkedInBody: tasks.filter(t => t.checked && !t.blockId && t.duplicateOf === null).length }
  }
}
