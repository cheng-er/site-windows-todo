/* 仅浏览器预览；本文件拥有拆分模拟状态，不修改事项后端只读快照。 */
import type { MockNoteHandler } from './index'
import type { NoteDetail } from '@core/notes/note-types.ts'
import type { NoteHistoryEntry, NoteRef, NoteRelation, SplitCommitInput, SplitCommitResult, SplitPreview } from '@core/notes/split-types.ts'

const source: NoteRef = { id: 'split-demo', title: '10-17 监理例会', templateId: 'meeting', state: 'active' }
const other: NoteRef = { id: 'split-related', title: '10-15 幕墙深化图协调会', templateId: 'meeting', state: 'active' }
const texts = ['周一核收幕墙深化图第二版', '安排下周三混凝土浇筑旁站', '通知架子班组修复安全网']
const states = new Map<string, { revision: number; links: NoteRelation[]; history: NoteHistoryEntry[] }>()
const requests = new Map<string, { input: string; result: SplitCommitResult }>()
const batches = new Map<string, { added: NoteRelation[]; removed: NoteRelation[]; undone: boolean }>()
let seq = 0
function state(id: string) {
  if (!states.has(id)) states.set(id, { revision: 12, links: [], history: [] })
  return states.get(id)!
}
const ref = (id: string): NoteRef => ({ ...(id === other.id ? other : source), id })
function preview(id: string): SplitPreview {
  const s = state(id)
  return { noteId: id, revision: s.revision, previewToken: `${s.revision.toString(16).padStart(64, '0')}`, domain: 'work', projectId: null,
    candidates: texts.map((text, line) => {
      const link = s.links.find(l => l.sourceBlockId === `t-demo000${line}`)
      return { line, text, checked: line === 2, blockId: link?.sourceBlockId ?? null, state: link ? 'linked' : line === 2 ? 'checked_in_body' : 'new',
        ...(link ? { taskState: link.item!.status, itemId: link.itemId! } : {}),
        suggested: { text, domain: 'work', projectId: null, ...(line < 2 ? { dueAt: line === 0 ? '2026-10-20' : '2026-10-22', note: line === 0 ? '@张工' : undefined } : {}) } }
    }) }
}
function detail(id: string): NoteDetail {
  const s = state(id)
  return { id, templateId: 'meeting', templateStatus: 'ok', title: source.title, excerpt: '', listValues: [], domain: 'work', projectId: null,
    businessDate: '2026-10-17', createdAtMs: 1792250400000, updatedAtMs: 1792250400000, revision: s.revision, props: {}, defHash: 'a'.repeat(64), fields: [], trashed: false,
    body: texts.map((t, i) => `- [${i === 2 ? 'x' : ' '}] ${t}${s.links.find(l => l.sourceBlockId === `t-demo000${i}`) ? ` ^t-demo000${i}` : ''}`).join('\n'), links: s.links }
}
export const splitMock: MockNoteHandler = (method, raw, ctx) => {
  const p = (raw ?? {}) as Record<string, string>
  const handled = (result: unknown) => ({ handled: true as const, result })
  if (method === 'notes.split.preview') return handled(preview(p.noteId))
  if (method === 'notes.split.commit') {
    const input = raw as SplitCommitInput, s = state(input.noteId), saved = requests.get(input.requestKey)
    if (saved) {
      if (saved.input !== JSON.stringify(input)) throw new Error('请求键已用于不同内容')
      return handled(saved.result)
    }
    if (input.expectedRevision !== s.revision || input.previewToken !== preview(input.noteId).previewToken) return handled({ conflict: { latest: detail(input.noteId), reason: 'revision' } })
    const batchId = `mock-split-${++seq}`, created: SplitCommitResult['created'] = [], existing: SplitCommitResult['existing'] = []
    for (const row of input.rows) {
      const blockId = `t-demo000${row.line}`, found = s.links.find(l => l.sourceBlockId === blockId)
      if (found) { existing.push({ line: row.line, itemId: found.itemId!, blockId }); continue }
      const itemId = `split-item-${++seq}`
      s.links.push({ id: `split-link-${seq}`, noteId: input.noteId, rel: 'action', itemId, targetNoteId: null, sourceBlockId: blockId,
        createdAtMs: Date.now(), createdBy: 'ui', batchId, item: { id: itemId, text: row.text, status: 'open', dueAt: row.dueAt ?? null, projectId: row.projectId ?? null, projectName: row.projectId ? '二期主体结构' : null }, targetNote: null, sourceInBody: true })
      created.push({ line: row.line, itemId, blockId })
    }
    s.revision++
    batches.set(batchId, { added: structuredClone(s.links.filter(l => l.batchId === batchId)), removed: [], undone: false })
    s.history.unshift({ batchId, atMs: Date.now(), source: 'ui', summary: `拆出 ${created.length} 条待办`, canUndo: true, rows: [] })
    const result: SplitCommitResult = { batchId, created, existing, skipped: texts.flatMap((_, line) => input.rows.some(r => r.line === line) ? [] : [{ line, reason: line === 2 ? 'checked_in_body' : 'not_selected' }]), note: detail(input.noteId) }
    requests.set(input.requestKey, { input: JSON.stringify(input), result }); ctx.bump(); return handled(result)
  }
  if (method === 'notes.links.forNote') {
    const s = state(p.noteId)
    const incoming = [...states.values()].flatMap(n => n.links).filter(l => l.targetNoteId === p.noteId).map(l => ({ ...l, targetNote: ref(l.noteId) }))
    return handled({ links: [...s.links, ...incoming], checkedInBody: 1, taskStates: Object.fromEntries(s.links.filter(l => l.rel === 'action').map(l => [l.sourceBlockId, l.item!.status])) })
  }
  if (method === 'notes.links.forItem') {
    const links = [...states.values()].flatMap(s => s.links).filter(l => l.itemId === p.itemId)
    const from = links.find(l => l.rel === 'action')
    return handled({ from: from ? ref(from.noteId) : null, related: [...new Map(links.filter(l => l.rel === 'about' && l.noteId !== from?.noteId).map(l => [l.noteId, { ...ref(l.noteId), linkId: l.id }])).values()] })
  }
  if (method === 'notes.links.add') {
    const s = state(p.noteId), batchId = `mock-link-${++seq}`
    const existing = [...states.values()].flatMap(n => n.links).find(l => l.rel === 'about' && ((l.noteId === p.noteId && (p.itemId ? l.itemId === p.itemId : l.targetNoteId === p.targetNoteId)) || (!!p.targetNoteId && l.noteId === p.targetNoteId && l.targetNoteId === p.noteId)))
    if (existing) return handled({ link: existing, batchId: existing.batchId, existing: true })
    const item = p.itemId ? (ctx.items() as { id: string; text: string; status: string; dueAt?: string }[]).find(i => i.id === p.itemId) : null
    const link: NoteRelation = { id: `link-${seq}`, noteId: p.noteId, rel: 'about', itemId: p.itemId ?? null, targetNoteId: p.targetNoteId ?? null,
      sourceBlockId: null, createdAtMs: Date.now(), createdBy: 'ui', batchId, sourceInBody: false,
      item: item ? { id: item.id, text: item.text, status: item.status === 'DONE' ? 'done' : 'open', dueAt: item.dueAt ?? null, projectId: null, projectName: null } : null,
      targetNote: p.targetNoteId ? { ...other, id: p.targetNoteId } : null }
    s.links.push(link); batches.set(batchId, { added: [structuredClone(link)], removed: [], undone: false })
    s.history.unshift({ batchId, atMs: Date.now(), source: 'ui', summary: '添加关联', canUndo: true, rows: [] }); ctx.bump(); return handled({ link, batchId })
  }
  if (method === 'notes.links.remove') {
    const batchId = `mock-remove-${++seq}`, removed = [...states.values()].flatMap(s => s.links).filter(l => l.id === p.linkId)
    for (const s of states.values()) s.links = s.links.filter(l => l.id !== p.linkId)
    batches.set(batchId, { added: [], removed: structuredClone(removed), undone: false })
    if (removed[0]) state(removed[0].noteId).history.unshift({ batchId, atMs: Date.now(), source: 'ui', summary: '移除关联', canUndo: true, rows: [] })
    ctx.bump(); return handled({ batchId })
  }
  if (method === 'notes.history') return handled(state(p.noteId).history)
  if (method === 'undo.preview') {
    const batch = batches.get(p.batchId)
    return handled({ batchId: p.batchId, count: batch && !batch.undone ? batch.added.length + batch.removed.length : 0, skipped: [], ...(batch?.undone ? { alreadyUndone: true } : {}) })
  }
  if (method === 'undo.run') {
    const batch = batches.get(p.batchId)
    if (batch?.undone) return handled({ batchId: p.batchId, count: 0, undone: 0, skipped: [], alreadyUndone: true })
    for (const s of states.values()) { s.links = s.links.filter(l => !batch?.added.some(a => a.id === l.id)); s.revision++; s.history = s.history.map(h => h.batchId === p.batchId ? { ...h, canUndo: false, reason: '已撤销' } : h) }
    for (const link of batch?.removed ?? []) state(link.noteId).links.push(link)
    if (batch) batch.undone = true
    ctx.bump(); return handled({ batchId: p.batchId, count: 0, undone: 1, skipped: [] })
  }
  return { handled: false }
}
