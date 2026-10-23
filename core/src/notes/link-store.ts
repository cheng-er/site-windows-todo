import type { Db } from '../db.ts'
import { RpcError } from '../errors.ts'
import type { NoteAuditAction } from './note-audit.ts'
import type { NoteLinkView } from './note-types.ts'

export const LINK_COLUMNS = `id,note_id AS noteId,rel,item_id AS itemId,target_note_id AS targetNoteId,
  source_block_id AS sourceBlockId,created_at_ms AS createdAtMs,created_by AS createdBy,batch_id AS batchId`
export function getLink(db: Db, id: string): NoteLinkView | undefined {
  const row = db.get<NoteLinkView>(`SELECT ${LINK_COLUMNS} FROM note_links WHERE id=?`, id)
  return row ? { ...row } : undefined
}
export function insertLink(db: Db, link: NoteLinkView): void {
  db.run(`INSERT INTO note_links(id,note_id,rel,item_id,target_note_id,source_block_id,created_at_ms,created_by,batch_id)
    VALUES (?,?,?,?,?,?,?,?,?)`, link.id, link.noteId, link.rel, link.itemId, link.targetNoteId, link.sourceBlockId, link.createdAtMs, link.createdBy, link.batchId)
}
export function auditLink(db: Db, action: NoteAuditAction, op: 'link_add' | 'link_remove', link: NoteLinkView): void {
  const meta = { link, ...(action.origin.source === 'ai' ? { provider: action.origin.provider, model: action.origin.model } : {}) }
  db.run(`INSERT INTO note_edit_log(at_ms,source,batch_id,op,note_id,link_id,meta) VALUES (?,?,?,?,?,?,?)`,
    action.at, action.origin.source, action.batchId, op, link.noteId, link.id, JSON.stringify(meta))
}
export function requireActiveNote(db: Db, id: string): void {
  const row = db.get<{ trashed_at_ms: number | null }>('SELECT trashed_at_ms FROM notes WHERE id=?', id)
  if (!row) throw new RpcError('NOT_FOUND', '找不到笔记')
  if (row.trashed_at_ms !== null) throw new RpcError('BAD_FIELD', '请先从回收站恢复笔记')
}
