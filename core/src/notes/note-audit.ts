import type { Db } from '../db.ts'
import { RpcError } from '../errors.ts'
import type { NoteOrigin } from './note-types.ts'

export interface NoteAuditAction { at: number; batchId: string; origin: NoteOrigin | { source: 'maintenance' } }
type Op = 'create' | 'update' | 'trash' | 'restore' | 'purge' | 'template_adopt' | 'template_switch'
interface AuditRow { id: number; at_ms: number; source: string; session_id: string | null }

export function registerNoteBatch(db: Db, origin: NoteOrigin, at: number, newId: (prefix: string) => string): NoteAuditAction {
  const batchId = origin.source === 'ai' ? origin.opId : newId('nb')
  if (origin.source === 'ai') {
    const previous = db.get<{ source: string; kind: string; meta: string | null; undone_at_ms: number | null }>('SELECT source, kind, meta, undone_at_ms FROM op_batches WHERE id=?', batchId)
    if (previous) {
      const meta = previous.meta === null ? {} : JSON.parse(previous.meta) as Record<string, unknown>
      if (previous.source !== 'ai' || previous.kind !== 'ai' || previous.undone_at_ms !== null
        || meta.provider !== origin.provider || meta.model !== origin.model) throw new RpcError('BAD_FIELD', 'AI 批次来源不匹配或已撤回')
    } else {
      db.run("INSERT INTO op_batches(id,source,kind,at_ms,meta) VALUES (?,'ai','ai',?,?)", batchId, at, JSON.stringify({ provider: origin.provider, model: origin.model }))
    }
  }
  return { at, batchId, origin }
}

/** at_ms 保留首行时间；跨来源屏障按审计 id 判断，不能依赖可相同的时间戳。 */
export function writeNoteAudit(db: Db, action: NoteAuditAction, op: Op, noteId: string, before: number | null, after: number | null,
  field: string | null = null, oldValue: unknown = null, newValue: unknown = null, extra: Record<string, unknown> = {}): void {
  const { origin, at, batchId } = action, session = origin.source === 'ui' ? origin.sessionId ?? null : null
  if (op === 'update' && origin.source === 'ui' && session !== null) {
    const previous = db.get<AuditRow>("SELECT id,at_ms,source,session_id FROM note_edit_log WHERE note_id=? AND op='update' AND field=? ORDER BY id DESC LIMIT 1", noteId, field)
    if (previous && previous.source === 'ui' && previous.session_id === session && at >= previous.at_ms && at - previous.at_ms <= 600000
      && !db.get('SELECT 1 FROM note_edit_log WHERE note_id=? AND id>? AND source<>? LIMIT 1', noteId, previous.id, 'ui')) {
      db.run('UPDATE note_edit_log SET new_value=?,rev_after=? WHERE id=?', encode(newValue), after, previous.id)
      return
    }
  }
  const meta = { ...(origin.source === 'ai' ? { provider: origin.provider, model: origin.model } : {}), ...extra }
  db.run(`INSERT INTO note_edit_log(at_ms,source,batch_id,op,note_id,field,old_value,new_value,rev_before,rev_after,session_id,meta)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, at, origin.source, batchId, op, noteId, field,
  op === 'update' ? encode(oldValue) : null, op === 'update' ? encode(newValue) : null,
  before, after, session, Object.keys(meta).length ? JSON.stringify(meta) : null)
}
const encode = (value: unknown): string | null => value === undefined ? null : JSON.stringify(value)
