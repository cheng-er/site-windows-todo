import type { NoteOperationDeps } from './split.ts'
import type { UndoCoordinator, NoteLogRow } from './undo.ts'
import type { NoteHistoryEntry } from './split-types.ts'
import { noteId, noteParams } from './note-validation.ts'
import { reasonLabel } from './undo-labels.ts'

export class NoteHistoryService {
  readonly #d: NoteOperationDeps & { undo: UndoCoordinator }
  constructor(deps: NoteOperationDeps & { undo: UndoCoordinator }) { this.#d = deps }
  historyForNote(id: string): NoteHistoryEntry[] {
    id = noteParams(noteId, id)
    const { db, undo } = this.#d
    return db.tx(() => {
      const rows = db.all<NoteLogRow>(`SELECT e.* FROM note_edit_log e WHERE e.note_id=? OR
        (e.op IN ('link_add','link_remove') AND json_extract(e.meta,'$.link.targetNoteId')=?) ORDER BY e.id DESC`, id, id)
      const groups = new Map<string, NoteLogRow[]>()
      for (const row of rows) { const group = groups.get(row.batch_id) ?? []; group.push(row); groups.set(row.batch_id, group) }
      return [...groups].map(([batchId, logs]) => {
        const first = logs.at(-1)!, meta = first.meta ? JSON.parse(first.meta) as { provider?: string; model?: string; splitMarkers?: unknown } : {}
        const batch = db.get<{ undone_at_ms: number | null }>('SELECT undone_at_ms FROM op_batches WHERE id=?', batchId)
        let canUndo = false, reason: string | undefined
        if (!batch) reason = '未登记为可撤销批次'
        else if (batch.undone_at_ms !== null) reason = '已撤销'
        else {
          try {
            const plan = undo.preview(batchId)
            canUndo = plan.count > 0
            if (!canUndo) reason = plan.skipped[0] ? reasonLabel(plan.skipped[0].reason) : '没有可撤销的改动'
          } catch (error) {
            console.error('notes.history: 撤销预览失败，批次', batchId, error)
            reason = '无法核对撤销状态，请检查日志'
          }
        }
        const fields = [...new Set(logs.filter(r => r.op === 'update').map(r => r.field))]
        const split = logs.some(r => r.op === 'update' && r.meta && Object.hasOwn(JSON.parse(r.meta) as object, 'splitMarkers'))
        const original = db.get<{ meta: string | null }>('SELECT meta FROM op_batches WHERE undo_batch_id=? LIMIT 1', batchId)
        const wasSplit = original?.meta && Object.hasOwn(JSON.parse(original.meta) as object, 'markers')
        const summary = original ? (wasSplit ? '撤销拆分' : logs.some(r => r.op === 'link_add' || r.op === 'link_remove') ? '撤销关联' : '撤销改动')
          : split ? `拆出 ${logs.filter(r => r.op === 'link_add').length} 条待办` : logs.some(r => r.op === 'create') ? '新建笔记'
          : logs.some(r => r.op === 'link_add') ? '添加关联' : logs.some(r => r.op === 'link_remove') ? '移除关联'
          : fields.length ? `修改 ${fields.map(f => f === 'body' ? '正文' : f === 'title' ? '标题' : f === 'domain' ? '归属' : f === 'projectId' ? '工程' : f === 'businessDate' ? '业务日' : '字段').join('、')}`
            : first.op === 'trash' ? '移到回收站' : first.op === 'purge' ? '清理笔记' : first.op === 'restore' ? '恢复笔记' : first.op === 'template_switch' ? '切换模板' : first.op === 'template_adopt' ? '采纳模板更新' : '更新笔记'
        return { batchId, atMs: first.at_ms, source: first.source, ...(meta.provider ? { provider: meta.provider, model: meta.model } : {}),
          summary, canUndo, ...(reason ? { reason } : {}), rows: logs.toReversed().map(r => ({ id: r.id, op: r.op, field: r.field,
            oldValue: r.old_value === null ? null : JSON.parse(r.old_value) as unknown, newValue: r.new_value === null ? null : JSON.parse(r.new_value) as unknown })) }
      })
    })
  }
}
