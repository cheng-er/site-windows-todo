import { createHash } from 'node:crypto'
import type { Db } from '../db.ts'
import { RpcError } from '../errors.ts'
import { parseCapture } from '../capture/parse.ts'
import type { ItemCreateBaseline, ItemService } from '../service/items.ts'
import { parseNoteBlocks, newBlockId, withBlockMarker } from './markdown.ts'
import type { NoteService } from './note-service.ts'
import { noteId, noteParams, parseNoteOrigin } from './note-validation.ts'
import { parseSplitCommit } from './split-validation.ts'
import { registerNoteBatch, writeNoteAudit } from './note-audit.ts'
import { auditLink, insertLink, LINK_COLUMNS, requireActiveNote } from './link-store.ts'
import type { NoteLinkView, NoteOrigin } from './note-types.ts'
import type { SplitCandidate, SplitCommitInput, SplitCommitResult, SplitPreview, SplitResult } from './split-types.ts'

export interface NoteOperationDeps {
  db: Db; items: ItemService; notes: NoteService
  clock: { nowMs(): number; today(): string }; newId(prefix: string): string
}
export interface SplitMarker { noteId: string; itemId: string; line: number; blockId: string; original: string }
export interface SplitBatchMeta {
  baselines: Record<string, ItemCreateBaseline>; markers: SplitMarker[]
  from: { id: string; title: string; templateId: string }
  sources?: { id: string; title: string; templateId: string; itemIds: string[] }[]
}
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

export class NoteSplitService {
  readonly #d: NoteOperationDeps
  constructor(deps: NoteOperationDeps) { this.#d = deps }
  preview(id: string): SplitPreview {
    id = noteParams(noteId, id)
    return this.#d.db.tx(() => this.#preview(id))
  }
  #preview(id: string): SplitPreview {
    const { db, notes, clock } = this.#d
    requireActiveNote(db, id)
    const note = notes.get(id), blocks = parseNoteBlocks(note.body).tasks
    const links = db.all<NoteLinkView>(`SELECT ${LINK_COLUMNS} FROM note_links WHERE note_id=? AND rel='action'`, id)
    const candidates: SplitCandidate[] = blocks.map(block => {
      const link = links.find(l => l.sourceBlockId === block.blockId)
      const item = link?.itemId ? db.get<{ canonical_status: string }>('SELECT canonical_status FROM items WHERE id=?', link.itemId) : undefined
      const state = block.duplicateOf !== null ? 'duplicate' : link && item ? 'linked' : block.blockId ? 'orphan_marker' : block.checked ? 'checked_in_body' : 'new'
      const people = block.text.match(/@[^\s，,。；;：:]+/gu) ?? []
      const text = block.text.replace(/@[^\s，,。；;：:]+/gu, '').trim()
      const drafts = parseCapture(text, { today: clock.today(), now: '00:00', side: note.domain, type: 'WORK_TASK', typeManual: true })
      // 一行始终只拆成一个事项；多句识别时保留原文，避免丢失内容。
      const draft = drafts.length === 1 ? drafts[0] : undefined
      return { line: block.line, text: block.text, checked: block.checked, blockId: block.blockId, state,
        ...(state === 'linked' ? { itemId: link!.itemId!, taskState: item!.canonical_status === 'DONE' ? 'done' as const : 'open' as const } : state === 'orphan_marker' ? { taskState: 'missing' as const } : {}),
        suggested: { text: draft?.title || text || block.text, domain: note.domain, projectId: note.projectId,
          ...(draft?.due ? { dueAt: draft.due } : {}), ...(draft?.planDate ? { planDate: draft.planDate } : {}), ...(people.length ? { note: people.join(' ') } : {}) } }
    })
    return { noteId: id, revision: note.revision, domain: note.domain, projectId: note.projectId,
      previewToken: hash({ id, revision: note.revision, candidates }), candidates }
  }
  commit(raw: SplitCommitInput, origin: NoteOrigin): SplitResult {
    const p = noteParams(parseSplitCommit, raw), who = noteParams(parseNoteOrigin, origin), { db, items, notes, clock, newId } = this.#d
    if (db.inTransaction) throw new RpcError('BAD_FIELD', '拆分须拥有外层事务')
    const requestHash = hash({ ...p, rows: p.rows.toSorted((a, b) => a.line - b.line), origin: who })
    let committed = false
    const result = db.tx((): SplitResult => {
      // 重试携带的是旧 revision；先只读核对请求记录，才能返回第一次的原始结果。
      const saved = db.get<{ scope: string; request_hash: string; result: string }>('SELECT scope,request_hash,result FROM request_keys WHERE key=?', p.requestKey)
      if (saved) {
        if (saved.scope !== 'notes.split.commit' || saved.request_hash !== requestHash) throw new RpcError('BAD_PARAMS', '请求键已用于不同内容')
        return JSON.parse(saved.result) as SplitCommitResult
      }
      const preview = this.#preview(p.noteId), before = notes.get(p.noteId)
      if (preview.revision !== p.expectedRevision) return { conflict: { latest: before, reason: 'revision' } }
      if (preview.previewToken !== p.previewToken) return { conflict: { latest: before, reason: 'previewToken' } }
      if (new Set(p.rows.map(r => r.line)).size !== p.rows.length) throw new RpcError('BAD_PARAMS', '不能重复提交同一行')
      if (!p.rows.length) throw new RpcError('BAD_PARAMS', '至少选择一行')
      const action = registerNoteBatch(db, who, clock.nowMs(), newId)
      const out: SplitCommitResult = { batchId: action.batchId, created: [], existing: [], skipped: [], note: before }
      const previous = db.get<{ meta: string | null }>('SELECT meta FROM op_batches WHERE id=?', action.batchId)
      const prior = previous?.meta ? JSON.parse(previous.meta) as Partial<SplitBatchMeta> : {}
      const meta: SplitBatchMeta = { ...prior, baselines: { ...prior.baselines }, markers: [...(prior.markers ?? [])], sources: [...(prior.sources ?? [])],
        from: { id: before.id, title: before.title, templateId: before.templateId } }
      let body = before.body
      items.inTx(tx => {
        for (const row of p.rows.toSorted((a, b) => a.line - b.line)) {
          const c = preview.candidates.find(candidate => candidate.line === row.line)
          if (!c) throw new RpcError('BAD_PARAMS', '任务行不存在，请重新预览')
          if (c.state === 'linked') { out.existing.push({ line: c.line, itemId: c.itemId!, blockId: c.blockId! }); continue }
          if (c.state === 'duplicate' || c.state === 'orphan_marker') { out.skipped.push({ line: c.line, reason: c.state }); continue }
          const audit = who.source === 'ai' ? { source: who.source, batchId: action.batchId, provider: who.provider, model: who.model } : { source: who.source, batchId: action.batchId }
          const { item, baseline } = tx.create({ type: 'WORK_TASK', text: row.text, domain: row.domain, dueAt: row.dueAt,
            myDayDate: p.addToToday ? clock.today() : row.planDate, projectId: row.projectId === undefined ? before.projectId : row.projectId, note: row.note }, audit)
          let blockId: string
          do { blockId = newBlockId() } while (body.includes('^' + blockId) || db.get('SELECT 1 FROM note_links WHERE note_id=? AND source_block_id=?', p.noteId, blockId))
          const edit = withBlockMarker(body, row.line, blockId)
          if (!edit.changed) throw new RpcError('CONFLICT', '无法写入块标记，请重新预览')
          body = edit.body
          const link: NoteLinkView = { id: newId('link'), noteId: p.noteId, rel: 'action', itemId: item.id, targetNoteId: null,
            sourceBlockId: blockId, createdAtMs: action.at, createdBy: who.source, batchId: action.batchId }
          insertLink(db, link); auditLink(db, action, 'link_add', link)
          out.created.push({ line: row.line, itemId: item.id, blockId }); meta.baselines[item.id] = baseline
          const task = parseNoteBlocks(before.body).tasks.find(t => t.line === row.line)!
          meta.markers.push({ noteId: p.noteId, itemId: item.id, line: row.line, blockId, original: before.body.slice(task.from, task.to) })
        }
      })
      for (const c of preview.candidates) if (!p.rows.some(r => r.line === c.line)) {
        if (c.state === 'linked') out.existing.push({ line: c.line, itemId: c.itemId!, blockId: c.blockId! })
        else out.skipped.push({ line: c.line, reason: c.state === 'new' ? 'not_selected' : c.state })
      }
      if (out.created.length) {
        meta.sources!.push({ ...meta.from, itemIds: out.created.map(c => c.itemId) })
        db.run('UPDATE notes SET body=?,revision=revision+1,updated_at_ms=? WHERE id=?', body, action.at, p.noteId)
        writeNoteAudit(db, { ...action, origin: who.source === 'ui' ? { source: 'ui' } : who }, 'update', p.noteId, before.revision, before.revision + 1, 'body', before.body, body,
          { splitMarkers: meta.markers.filter(m => out.created.some(c => c.itemId === m.itemId)) })
        if (previous) db.run('UPDATE op_batches SET meta=? WHERE id=?', JSON.stringify(meta), action.batchId)
        else db.run("INSERT INTO op_batches(id,source,kind,at_ms,meta) VALUES (?,?,'note.split',?,?)", action.batchId, who.source, action.at, JSON.stringify(meta))
        committed = true
      }
      out.note = notes.get(p.noteId)
      db.run('INSERT INTO request_keys(key,scope,request_hash,result,batch_id,at_ms) VALUES (?,?,?,?,?,?)',
        p.requestKey, 'notes.split.commit', requestHash, JSON.stringify(out), out.created.length ? action.batchId : null, action.at)
      return out
    })
    if (committed) { items.markCommitted(); notes.markCommitted() }
    return result
  }
}
