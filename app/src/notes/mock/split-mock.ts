/* 仅浏览器预览；拆分与关联共用 notes-mock 的那一篇笔记（正文、revision 与标题）。
 * 本文件只保存拆分自己的关系、撤销批次与历史，不再另造笔记数据。 */
import type { MockNoteContext, MockNoteHandler } from './index'
import type { NoteDetail, NoteLinkView } from '@core/notes/note-types.ts'
import type { LinkedItem, NoteHistoryEntry, NoteRef, NoteRelation, SplitCandidate, SplitCommitInput, SplitCommitResult, SplitPreview } from '@core/notes/split-types.ts'
import { parseNoteBlocks, withoutBlockMarker, withBlockMarker } from '@core/notes/markdown.ts'
import { parseCapture } from '@core/capture/parse.ts'
import { ClientError } from '@core/client.ts'
import { today } from '../../lib/date'

interface SplitLink extends NoteLinkView { item: LinkedItem | null }
interface SplitState { links: SplitLink[]; history: NoteHistoryEntry[] }
interface UndoBatch { noteId: string; added: SplitLink[]; removed: SplitLink[]; undone: boolean }
interface SavedCommit { input: string; result: SplitCommitResult }
type Policy = { noteId?: string; linkId?: string; batchId?: string; itemId?: string; targetNoteId?: string }

const handled = (result: unknown) => ({ handled: true as const, result })

/** 稳定的 64 位十六进制指纹；只在模拟里用作预览令牌。 */
function token(note: NoteDetail, candidates: SplitCandidate[]): string {
  let hash = 2166136261
  for (const char of JSON.stringify({ id: note.id, revision: note.revision, candidates })) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619)
  return (hash >>> 0).toString(16).padStart(8, '0').repeat(8)
}

function noteRef(ctx: MockNoteContext, id: string): NoteRef | null {
  const note = ctx.listNotes().find(n => n.id === id)
  return note ? { id, title: note.title, templateId: note.templateId, state: note.trashed ? 'trashed' : 'active' } : null
}

export function createSplitMock(): MockNoteHandler {
  const states = new Map<string, SplitState>()
  const requests = new Map<string, SavedCommit>()
  const batches = new Map<string, UndoBatch>()
  let seq = 0
  const state = (id: string): SplitState => {
    if (!states.has(id)) states.set(id, { links: [], history: [] })
    return states.get(id)!
  }
  const allLinks = (): SplitLink[] => [...states.values()].flatMap(s => s.links)
  const blockId = (): string => `t-${(++seq).toString(36).padStart(8, '0')}`
  const itemFrom = (ctx: MockNoteContext, id: string, text: string, status: string, dueAt?: string | null, projectId?: string | null): LinkedItem => {
    const project = projectId ? ctx.projects().find(p => p.id === projectId) : undefined
    return { id, text, status: status === 'DONE' ? 'done' : 'open', dueAt: dueAt ?? null,
      projectId: projectId ?? null, projectName: project?.name ?? null }
  }

  function preview(ctx: MockNoteContext, id: string): SplitPreview {
    const note = ctx.getNote(id)
    if (note.trashed) throw new ClientError('BAD_FIELD', '请先从回收站恢复笔记')
    const links = state(id).links, tasks = parseNoteBlocks(note.body).tasks
    const candidates: SplitCandidate[] = tasks.map(task => {
      const link = links.find(l => l.rel === 'action' && l.sourceBlockId === task.blockId)
      const kind: SplitCandidate['state'] = task.duplicateOf !== null ? 'duplicate' : link?.item ? 'linked' : task.blockId ? 'orphan_marker' : task.checked ? 'checked_in_body' : 'new'
      const people = task.text.match(/@[^\s，,。；;：:]+/gu) ?? []
      const text = task.text.replace(/@[^\s，,。；;：:]+/gu, '').trim()
      const draft = parseCapture(text, { today: today(), now: '00:00', side: note.domain, type: 'WORK_TASK', typeManual: true })[0]
      return { line: task.line, text: task.text, checked: task.checked, blockId: task.blockId, state: kind,
        ...(kind === 'linked' ? { itemId: link!.itemId!, taskState: link!.item!.status } : kind === 'orphan_marker' ? { taskState: 'missing' as const } : {}),
        suggested: { text: draft?.title || text || task.text, domain: note.domain, projectId: note.projectId,
          ...(draft?.due ? { dueAt: draft.due } : {}), ...(draft?.planDate ? { planDate: draft.planDate } : {}), ...(people.length ? { note: people.join(' ') } : {}) } }
    })
    return { noteId: id, revision: note.revision, domain: note.domain, projectId: note.projectId, previewToken: token(note, candidates), candidates }
  }

  function relationOf(ctx: MockNoteContext, id: string): NoteRelation[] {
    const note = ctx.getNote(id), tasks = parseNoteBlocks(note.body).tasks
    const outgoing = state(id).links
    const incoming = [...states.entries()].filter(([source]) => source !== id).flatMap(([, s]) => s.links).filter(l => l.targetNoteId === id)
    return [...outgoing, ...incoming].map(link => ({
      ...link, targetNote: link.itemId ? null : noteRef(ctx, link.noteId === id ? link.targetNoteId! : link.noteId),
      sourceInBody: link.rel === 'action' && tasks.some(t => t.blockId === link.sourceBlockId && t.duplicateOf === null),
    }))
  }

  function commit(ctx: MockNoteContext, input: SplitCommitInput): SplitCommitResult | { conflict: { latest: NoteDetail; reason: 'revision' | 'previewToken' } } {
    const saved = requests.get(input.requestKey)
    if (saved) {
      if (saved.input !== JSON.stringify(input)) throw new ClientError('BAD_PARAMS', '请求键已用于不同内容')
      return structuredClone(saved.result)
    }
    const note = ctx.getNote(input.noteId), p = preview(ctx, input.noteId)
    if (p.revision !== input.expectedRevision) return { conflict: { latest: note, reason: 'revision' } }
    if (p.previewToken !== input.previewToken) return { conflict: { latest: note, reason: 'previewToken' } }
    if (new Set(input.rows.map(r => r.line)).size !== input.rows.length) throw new ClientError('BAD_PARAMS', '不能重复提交同一行')
    if (!input.rows.length) throw new ClientError('BAD_PARAMS', '至少选择一行')
    const s = state(input.noteId), batchId = `mock-split-${++seq}`, created: SplitCommitResult['created'] = [], existing: SplitCommitResult['existing'] = []
    const skipped: SplitCommitResult['skipped'] = []
    let body = note.body
    for (const row of input.rows.toSorted((a, b) => a.line - b.line)) {
      const candidate = p.candidates.find(c => c.line === row.line)
      if (!candidate) throw new ClientError('BAD_PARAMS', '任务行不存在，请重新预览')
      if (candidate.state === 'linked') { existing.push({ line: row.line, itemId: candidate.itemId!, blockId: candidate.blockId! }); continue }
      if (candidate.state === 'duplicate' || candidate.state === 'orphan_marker') { skipped.push({ line: row.line, reason: candidate.state }); continue }
      const id = blockId(), edit = withBlockMarker(body, row.line, id)
      if (!edit.changed) throw new ClientError('CONFLICT', '无法写入块标记，请重新预览')
      body = edit.body
      const itemId = `split-item-${++seq}`
      const now = Date.now()
      ctx.addItem({ id: itemId, type: 'WORK_TASK', status: 'OPEN', text: row.text, domain: row.domain,
        businessDate: today(), createdBy: 'pc', createdAtMs: now, updatedAtMs: now, statusUpdatedAtMs: now,
        photos: [], tags: [], timeline: [], manualUrgent: false,
        ...(row.dueAt ? { dueAt: row.dueAt } : {}), ...(row.note ? { note: row.note } : {}),
        ...(input.addToToday || row.planDate ? { myDayDate: input.addToToday ? today() : row.planDate } : {}),
      }, row.projectId ?? null)
      s.links.push({ id: `split-link-${++seq}`, noteId: input.noteId, rel: 'action', itemId, targetNoteId: null, sourceBlockId: id,
        createdAtMs: Date.now(), createdBy: 'ui', batchId, item: itemFrom(ctx, itemId, row.text, 'OPEN', row.dueAt, row.projectId) })
      created.push({ line: row.line, itemId, blockId: id })
    }
    for (const candidate of p.candidates) if (!input.rows.some(r => r.line === candidate.line)) {
      if (candidate.state === 'linked') existing.push({ line: candidate.line, itemId: candidate.itemId!, blockId: candidate.blockId! })
      else skipped.push({ line: candidate.line, reason: candidate.state === 'new' ? 'not_selected' : candidate.state })
    }
    if (created.length) {
      const updated = ctx.updateNote(input.noteId, n => { n.body = body })
      s.history.unshift({ batchId, atMs: Date.now(), source: 'ui', summary: `拆出 ${created.length} 条待办`, canUndo: true, rows: [] })
      batches.set(batchId, { noteId: input.noteId, added: structuredClone(s.links.filter(l => l.batchId === batchId)), removed: [], undone: false })
      ctx.bump()
      const result: SplitCommitResult = { batchId, created, existing, skipped, note: updated }
      requests.set(input.requestKey, { input: JSON.stringify(input), result: structuredClone(result) })
      return result
    }
    const result: SplitCommitResult = { batchId, created, existing, skipped, note: ctx.getNote(input.noteId) }
    requests.set(input.requestKey, { input: JSON.stringify(input), result: structuredClone(result) })
    return result
  }

  return (method, raw, ctx) => {
    const p = (raw ?? {}) as Policy
    if (method === 'notes.split.preview') return handled(preview(ctx, p.noteId!))
    if (method === 'notes.split.commit') return handled(commit(ctx, raw as SplitCommitInput))
    if (method === 'notes.links.forNote') {
      const id = p.noteId!, note = ctx.getNote(id), tasks = parseNoteBlocks(note.body).tasks
      const taskStates: Record<string, 'open' | 'done' | 'missing'> = {}
      for (const link of state(id).links) if (link.rel === 'action' && link.sourceBlockId) taskStates[link.sourceBlockId] = link.item?.status ?? 'missing'
      for (const task of tasks) if (task.blockId && task.duplicateOf === null && !Object.hasOwn(taskStates, task.blockId)) taskStates[task.blockId] = 'missing'
      return handled({ links: relationOf(ctx, id), taskStates,
        checkedInBody: tasks.filter(t => t.checked && !t.blockId && t.duplicateOf === null).length })
    }
    if (method === 'notes.links.forItem') {
      const links = allLinks().filter(l => l.itemId === p.itemId), source = links.find(l => l.rel === 'action')
      const from = source ? noteRef(ctx, source.noteId) : null
      const related = new Map<string, NoteRef>()
      for (const link of links) {
        if (link.rel !== 'about' || link.noteId === from?.id) continue
        const ref = noteRef(ctx, link.noteId)
        if (ref?.state === 'active') related.set(ref.id, { ...ref, linkId: link.id })
      }
      return handled({ from, related: [...related.values()] })
    }
    if (method === 'notes.links.add') {
      const note = ctx.getNote(p.noteId!)
      if (note.trashed) throw new ClientError('BAD_FIELD', '请先从回收站恢复笔记')
      if (!p.itemId && !p.targetNoteId) throw new ClientError('BAD_PARAMS', '至少指定事项或笔记')
      if (p.targetNoteId) {
        const target = ctx.getNote(p.targetNoteId)
        if (target.trashed) throw new ClientError('BAD_FIELD', '请先从回收站恢复笔记')
      }
      const previous = allLinks().find(l => l.rel === 'about' && ((l.noteId === p.noteId && (p.itemId ? l.itemId === p.itemId : l.targetNoteId === p.targetNoteId))
        || (!!p.targetNoteId && l.noteId === p.targetNoteId && l.targetNoteId === p.noteId)))
      if (previous) return handled({ link: previous, batchId: previous.batchId, existing: true })
      let item: LinkedItem | null = null
      if (p.itemId) {
        const linked = allLinks().find(l => l.itemId === p.itemId)?.item
        const current = (ctx.items() as { id: string; text: string; status: string; dueAt?: string | null }[]).find(i => i.id === p.itemId)
        item = linked ?? (current ? itemFrom(ctx, current.id, current.text, current.status, current.dueAt) : null)
        if (!item) throw new ClientError('NOT_FOUND', '找不到事项')
      }
      const batchId = `mock-link-${++seq}`
      const link: SplitLink = { id: `link-${++seq}`, noteId: p.noteId!, rel: 'about', itemId: p.itemId ?? null, targetNoteId: p.targetNoteId ?? null,
        sourceBlockId: null, createdAtMs: Date.now(), createdBy: 'ui', batchId, item }
      state(p.noteId!).links.push(link)
      state(p.noteId!).history.unshift({ batchId, atMs: Date.now(), source: 'ui', summary: '添加关联', canUndo: true, rows: [] })
      batches.set(batchId, { noteId: p.noteId!, added: [structuredClone(link)], removed: [], undone: false })
      ctx.bump()
      return handled({ link, batchId })
    }
    if (method === 'notes.links.remove') {
      const found = [...states.entries()].flatMap(([noteId, s]) => s.links.map(link => ({ noteId, link }))).find(x => x.link.id === p.linkId)
      if (!found) throw new ClientError('NOT_FOUND', '关联不存在')
      if (found.link.rel !== 'about') throw new ClientError('BAD_PARAMS', '只能移除相关关联；拆出来源请使用整批撤销')
      for (const s of states.values()) s.links = s.links.filter(l => l.id !== p.linkId)
      const batchId = `mock-remove-${++seq}`
      batches.set(batchId, { noteId: found.noteId, added: [], removed: [structuredClone(found.link)], undone: false })
      state(found.noteId).history.unshift({ batchId, atMs: Date.now(), source: 'ui', summary: '移除关联', canUndo: true, rows: [] })
      ctx.bump()
      return handled({ batchId })
    }
    if (method === 'notes.history') return handled(structuredClone(state(p.noteId!).history))
    if (method === 'undo.preview') {
      const batch = batches.get(p.batchId!)
      return handled({ batchId: p.batchId, count: batch && !batch.undone ? batch.added.length + batch.removed.length : 0, skipped: [], ...(batch?.undone ? { alreadyUndone: true } : {}) })
    }
    if (method === 'undo.run') {
      const batch = batches.get(p.batchId!)
      if (batch?.undone) return handled({ batchId: p.batchId, count: 0, undone: 0, skipped: [], alreadyUndone: true })
      let undone = 0
      if (batch) {
        for (const s of states.values()) s.links = s.links.filter(l => !batch.added.some(a => a.id === l.id))
        for (const link of batch.removed) state(link.noteId).links.push(link)
        const additions = batch.added.filter(l => l.rel === 'action' && l.sourceBlockId)
        if (additions.length) {
          let body = ctx.getNote(batch.noteId).body, changed = false
          for (const link of additions) {
            if (link.itemId) ctx.removeItem(link.itemId)
            const task = parseNoteBlocks(body).tasks.find(t => t.blockId === link.sourceBlockId && t.duplicateOf === null)
            if (!task) continue
            const edit = withoutBlockMarker(body, task.line, link.sourceBlockId!)
            if (edit.changed) { body = edit.body; changed = true }
          }
          if (changed) ctx.updateNote(batch.noteId, n => { n.body = body })
        }
        for (const s of states.values()) s.history = s.history.map(h => h.batchId === p.batchId ? { ...h, canUndo: false, reason: '已撤销' } : h)
        batch.undone = true; undone = batch.added.length + batch.removed.length ? 1 : 0
      }
      ctx.bump()
      return handled({ batchId: p.batchId, count: 0, undone, skipped: [] })
    }
    return { handled: false }
  }
}

export const splitMock: MockNoteHandler = createSplitMock()
