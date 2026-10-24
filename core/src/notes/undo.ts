import { isDeepStrictEqual } from 'node:util'
import { RpcError } from '../errors.ts'
import type { ItemUndoPlan, ItemTx } from '../service/items.ts'
import { parseNoteBlocks, withoutBlockMarker } from './markdown.ts'
import { auditLink, getLink, insertLink, LINK_COLUMNS } from './link-store.ts'
import { writeNoteAudit, type NoteAuditAction } from './note-audit.ts'
import { noteId as idParam, noteParams, parseNoteOrigin } from './note-validation.ts'
import type { NoteLinkView, NoteUiOrigin } from './note-types.ts'
import type { NoteOperationDeps, SplitBatchMeta, SplitMarker } from './split.ts'
import type { UndoPlan, UndoResult, UndoSkip } from './split-types.ts'

interface Batch { source: 'ui' | 'ai'; kind: string; meta: string | null; undone_at_ms: number | null }
export interface NoteLogRow {
  id: number; note_id: string; at_ms: number; batch_id: string; source: 'ui' | 'ai' | 'maintenance'
  op: string; field: string | null; link_id: string | null; old_value: string | null; new_value: string | null; meta: string | null
}
type NoteRow = { id: string; revision: number; body: string; props: string; trashed_at_ms: number | null; [key: string]: unknown }
type NoteAction = { kind: 'field'; noteId: string; field: string; old: unknown; value: unknown }
  | { kind: 'trash'; noteId: string }
  | { kind: 'link_add' | 'link_remove'; link: NoteLinkView }
interface InternalPlan { view: UndoPlan; items: ItemUndoPlan | null; notes: NoteAction[] }
const columns: Record<string, string> = { title: 'title', body: 'body', domain: 'domain', projectId: 'project_id', businessDate: 'business_date' }
const decode = (v: string | null): unknown => v === null ? undefined : JSON.parse(v)
const codeIs = (e: unknown, code: string) => e instanceof Error && 'code' in e && e.code === code

export class UndoCoordinator {
  readonly #d: NoteOperationDeps
  constructor(deps: NoteOperationDeps) { this.#d = deps }
  preview(id: string): UndoPlan {
    id = noteParams(idParam, id)
    return this.#d.db.tx(() => this.#d.items.inTx(tx => this.#plan(id, tx).view))
  }
  undo(id: string, origin: NoteUiOrigin = { source: 'ui' }): UndoResult {
    id = noteParams(idParam, id)
    const who = noteParams(parseNoteOrigin, origin), { db, items, notes, clock, newId } = this.#d
    if (who.source !== 'ui') throw new RpcError('FORBIDDEN', '撤销只允许由界面发起')
    if (db.inTransaction) throw new RpcError('BAD_FIELD', '撤销须拥有外层事务')
    let itemChanges = 0, noteChanges = 0
    const result = db.tx(() => items.inTx(tx => {
      const plan = this.#plan(id, tx)
      if (plan.view.alreadyUndone || plan.view.count === 0) return { ...plan.view, undone: 0 }
      const action: NoteAuditAction = { batchId: newId('undo'), at: clock.nowMs(), origin: { source: 'ui' } }
      const touched = new Map<string, number>()
      const touch = (noteId: string) => {
        if (!touched.has(noteId)) {
          const row = db.get<{ revision: number }>('SELECT revision FROM notes WHERE id=?', noteId)
          if (!row) throw new RpcError('NOT_FOUND', '撤销目标已清理')
          touched.set(noteId, row.revision)
          db.run('UPDATE notes SET revision=revision+1,updated_at_ms=? WHERE id=?', action.at, noteId)
        }
        return touched.get(noteId)!
      }
      for (const change of plan.notes) {
        if (change.kind === 'field') {
          const rev = touch(change.noteId)
          if (change.field.startsWith('props.')) {
            const row = db.get<{ props: string }>('SELECT props FROM notes WHERE id=?', change.noteId)!, props = JSON.parse(row.props) as Record<string, unknown>
            if (change.value === undefined) delete props[change.field.slice(6)]
            else Object.defineProperty(props, change.field.slice(6), { value: change.value, enumerable: true })
            db.run('UPDATE notes SET props=? WHERE id=?', JSON.stringify(props), change.noteId)
          } else db.run(`UPDATE notes SET ${columns[change.field]!}=? WHERE id=?`, change.value as string | null, change.noteId)
          writeNoteAudit(db, action, 'update', change.noteId, rev, rev + 1, change.field, change.old, change.value)
        } else if (change.kind === 'trash') {
          const rev = touch(change.noteId)
          db.run('UPDATE notes SET trashed_at_ms=?,purge_after_ms=? WHERE id=?', action.at, action.at + 30 * 86400000, change.noteId)
          writeNoteAudit(db, action, 'trash', change.noteId, rev, rev + 1)
        } else {
          if (change.kind === 'link_add') insertLink(db, change.link)
          else db.run('DELETE FROM note_links WHERE id=?', change.link.id)
          auditLink(db, action, change.kind, change.link)
        }
        noteChanges++
      }
      // 先反向处理关系，再删除本批新建事项，避免同批 add/remove 的临时恢复触发外键失败。
      if (plan.items) itemChanges = tx.applyUndo(plan.items, { source: 'ui', batchId: action.batchId }, { marker: 'none' }).undone
      db.run('UPDATE op_batches SET undone_at_ms=?,undo_batch_id=? WHERE id=?', action.at, action.batchId, id)
      return { ...plan.view, undone: itemChanges + noteChanges, undoBatchId: action.batchId }
    }))
    if (itemChanges) items.markCommitted()
    if (noteChanges) notes.markCommitted()
    return result
  }
  #plan(id: string, tx: ItemTx): InternalPlan {
    const { db } = this.#d, batch = db.get<Batch>('SELECT * FROM op_batches WHERE id=?', id)
    if (!batch) throw new RpcError('NOT_FOUND', '批次未登记；旧事项批次请使用 ai.undo')
    if (batch.undone_at_ms !== null) return { view: { batchId: id, count: 0, skipped: [], alreadyUndone: true }, items: null, notes: [] }
    const meta = batch.meta ? JSON.parse(batch.meta) as Partial<SplitBatchMeta> : {}
    const protectedIds = db.all<{ item_id: string }>(`SELECT DISTINCT e.item_id FROM edit_log e JOIN note_links l ON l.item_id=e.item_id
      WHERE e.batch_id=? AND e.op='create' AND l.batch_id<>?`, id, id).map(r => r.item_id)
    let items: ItemUndoPlan | null = null
    try { items = tx.planUndo(id, { source: batch.source, baselines: meta.baselines, protectedItemIds: protectedIds }) }
    catch (e) { if (!codeIs(e, 'NOT_FOUND')) throw e }
    const skipped: UndoSkip[] = (items?.skipped ?? []).map(s => ({ entity: 'item', id: s.itemId, field: s.field, reason: s.reason }))
    const preservedItems = new Set(items?.skipped.map(s => s.itemId) ?? [])
    const actions: NoteAction[] = [], state = new Map<string, NoteRow | null>(), links = new Map<string, NoteLinkView | null>()
    const rows = db.all<NoteLogRow>('SELECT * FROM note_edit_log WHERE batch_id=? ORDER BY id DESC', id)
    const creations = new Set(rows.filter(r => r.op === 'create').map(r => r.note_id))
    const skip = (r: NoteLogRow, reason: string, entity: UndoSkip['entity'] = 'note') => skipped.push({ entity, id: entity === 'link' ? r.link_id! : r.note_id, field: r.field, reason })
    const getNote = (noteId: string) => {
      if (!state.has(noteId)) state.set(noteId, db.get<NoteRow>('SELECT * FROM notes WHERE id=?', noteId) ?? null)
      return state.get(noteId)!
    }
    for (const r of rows) {
      const extra = r.meta ? JSON.parse(r.meta) as { link?: NoteLinkView; splitMarkers?: SplitMarker[] } : {}
      if (r.op === 'link_add' || r.op === 'link_remove') {
        const link = extra.link
        if (!link || link.id !== r.link_id) { skip(r, 'missing_link_snapshot', 'link'); continue }
        if (link.rel === 'action' && link.itemId && preservedItems.has(link.itemId)) { skip(r, 'item_preserved', 'link'); continue }
        if (!links.has(link.id)) links.set(link.id, getLink(db, link.id) ?? null)
        const current = links.get(link.id)
        // 不覆盖后续对同一关系的编辑，即使后来又恢复成相同值。
        if (db.get('SELECT 1 FROM note_edit_log WHERE link_id=? AND id>? AND batch_id<>? LIMIT 1', link.id, r.id, id)) { skip(r, 'value_changed', 'link'); continue }
        if (r.op === 'link_add') {
          if (!current || !isDeepStrictEqual(current, link)) { skip(r, current ? 'value_changed' : 'link_missing', 'link'); continue }
          actions.push({ kind: 'link_remove', link }); links.set(link.id, null)
        } else {
          if (current) { skip(r, 'value_changed', 'link'); continue }
          const endpoints = getNote(link.noteId) && (!link.targetNoteId || getNote(link.targetNoteId)) && (!link.itemId || db.get('SELECT 1 FROM items WHERE id=?', link.itemId))
          const candidates = db.all<NoteLinkView>(`SELECT ${LINK_COLUMNS} FROM note_links WHERE (note_id=? AND rel=? AND item_id=?) OR
            (note_id=? AND rel=? AND target_note_id=?) OR (note_id=? AND rel=? AND target_note_id=?) OR (note_id=? AND source_block_id=?)`,
            link.noteId, link.rel, link.itemId, link.noteId, link.rel, link.targetNoteId, link.targetNoteId, link.rel, link.noteId, link.noteId, link.sourceBlockId)
          const effective = new Map<string, NoteLinkView | null>(candidates.map(candidate => [candidate.id, candidate]))
          for (const [key, value] of links) effective.set(key, value)
          const collision = [...effective.values()].some(candidate => candidate && candidate.id !== link.id && (
            (link.itemId && candidate.noteId === link.noteId && candidate.rel === link.rel && candidate.itemId === link.itemId)
            || (link.targetNoteId && candidate.rel === link.rel && ((candidate.noteId === link.noteId && candidate.targetNoteId === link.targetNoteId)
              || (candidate.noteId === link.targetNoteId && candidate.targetNoteId === link.noteId)))
            || (link.sourceBlockId && candidate.noteId === link.noteId && candidate.sourceBlockId === link.sourceBlockId)))
          if (!endpoints || collision) { skip(r, !endpoints ? 'target_missing' : 'value_changed', 'link'); continue }
          actions.push({ kind: 'link_add', link }); links.set(link.id, link)
        }
        continue
      }
      const note = getNote(r.note_id)
      if (!note) { skip(r, 'note_missing'); continue }
      if (r.op === 'create') {
        const changed = db.get("SELECT 1 FROM note_edit_log WHERE note_id=? AND id>? AND batch_id<>? AND source<>'maintenance' LIMIT 1", r.note_id, r.id, id)
          || db.get('SELECT 1 FROM note_links WHERE (note_id=? OR target_note_id=?) AND batch_id<>? LIMIT 1', r.note_id, r.note_id, id)
        if (batch.source !== 'ai' || changed || note.trashed_at_ms !== null) { skip(r, changed ? 'value_changed' : 'not_undoable'); continue }
        actions.push({ kind: 'trash', noteId: r.note_id }); continue
      }
      if (creations.has(r.note_id)) continue // 新建笔记以整篇进回收站撤销，不还原其中的字段。
      if (r.op !== 'update' || !r.field || (!columns[r.field] && !r.field.startsWith('props.'))) { skip(r, 'unsupported_operation'); continue }
      if (extra.splitMarkers) {
        for (const marker of extra.splitMarkers) {
          if (preservedItems.has(marker.itemId)) { skip(r, 'item_preserved'); continue }
          const task = parseNoteBlocks(note.body).tasks.find(t => t.blockId === marker.blockId && t.duplicateOf === null)
          if (!task) { skip(r, 'marker_moved'); continue }
          const edit = withoutBlockMarker(note.body, task.line, marker.blockId)
          if (!edit.changed) { skip(r, 'marker_moved'); continue }
          actions.push({ kind: 'field', noteId: r.note_id, field: 'body', old: note.body, value: edit.body }); note.body = edit.body
        }
        continue
      }
      const props = JSON.parse(note.props) as Record<string, unknown>, field = r.field
      const current = field.startsWith('props.') ? props[field.slice(6)] : note[columns[field]!]
      const later = db.get("SELECT 1 FROM note_edit_log WHERE note_id=? AND field=? AND id>? AND batch_id<>? AND source<>'maintenance' LIMIT 1", r.note_id, field, r.id, id)
      const previous = decode(r.old_value)
      const missingProject = field === 'projectId' && previous !== null && previous !== undefined && !db.get('SELECT 1 FROM projects WHERE id=?', previous as string)
      if (later || missingProject || !isDeepStrictEqual(current, decode(r.new_value))) { skip(r, 'value_changed'); continue }
      actions.push({ kind: 'field', noteId: r.note_id, field, old: current, value: previous })
      if (field.startsWith('props.')) {
        if (previous === undefined) delete props[field.slice(6)]
        else Object.defineProperty(props, field.slice(6), { value: previous, enumerable: true, configurable: true })
        note.props = JSON.stringify(props)
      } else note[columns[field]!] = previous
    }
    for (const entry of skipped) {
      if (entry.entity === 'item') entry.label = db.get<{ text: string }>('SELECT text FROM items WHERE id=?', entry.id)?.text ?? '已删除事项'
      else if (entry.entity === 'note') entry.label = db.get<{ title: string }>('SELECT title FROM notes WHERE id=?', entry.id)?.title || '无标题笔记'
      else {
        const row = rows.find(r => r.link_id === entry.id)
        const link = row?.meta ? (JSON.parse(row.meta) as { link?: NoteLinkView }).link : undefined
        entry.label = link?.itemId ? db.get<{ text: string }>('SELECT text FROM items WHERE id=?', link.itemId)?.text ?? '已删除事项'
          : link?.targetNoteId ? db.get<{ title: string }>('SELECT title FROM notes WHERE id=?', link.targetNoteId)?.title || '关联笔记' : '关联'
      }
    }
    return { view: { batchId: id, count: (items?.actions.length ?? 0) + actions.length, skipped }, items, notes: actions }
  }
}
