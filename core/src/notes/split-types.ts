import type { NoteDetail, NoteLinkView } from './note-types.ts'

export interface SplitRow {
  line: number; blockId?: null; text: string; dueAt?: string; planDate?: string
  domain: 'work' | 'daily'; projectId?: string | null; note?: string
}
export interface SplitCandidate {
  line: number; text: string; checked: boolean; blockId: string | null
  state: 'new' | 'checked_in_body' | 'linked' | 'orphan_marker' | 'duplicate'
  taskState?: 'open' | 'done' | 'missing'
  itemId?: string
  suggested: Omit<SplitRow, 'line' | 'blockId'>
}
export interface SplitPreview {
  noteId: string; revision: number; previewToken: string
  domain: 'work' | 'daily'; projectId: string | null; candidates: SplitCandidate[]
}
export interface SplitCommitInput {
  noteId: string; expectedRevision: number; previewToken: string; requestKey: string
  rows: SplitRow[]; addToToday: boolean
}
export interface SplitCreated { line: number; itemId: string; blockId: string }
export interface SplitCommitResult {
  batchId: string; created: SplitCreated[]; existing: SplitCreated[]
  skipped: { line: number; reason: string }[]; note: NoteDetail
}
export type SplitResult = SplitCommitResult | { conflict: { latest: NoteDetail; reason: 'revision' | 'previewToken' } }
export interface NoteRef {
  id: string; title: string; templateId: string; state: 'active' | 'trashed' | 'purged'
  linkId?: string
}
export interface ItemNoteRelations { from: NoteRef | null; related: NoteRef[] }
export interface LinkAddInput { noteId: string; itemId?: string; targetNoteId?: string; rel: 'about' }
export interface LinkedItem {
  id: string; text: string; status: 'open' | 'done' | 'missing'; dueAt: string | null
  projectId: string | null; projectName: string | null
}
export interface NoteRelation extends NoteLinkView {
  item: LinkedItem | null; targetNote: NoteRef | null
  sourceInBody: boolean
}
export interface NoteRelations { links: NoteRelation[]; checkedInBody: number; taskStates: Record<string, 'open' | 'done' | 'missing'> }
export interface UndoSkip { entity: 'item' | 'note' | 'link'; id: string; label?: string; field: string | null; reason: string }
export interface UndoPlan {
  batchId: string; alreadyUndone?: true; count: number; skipped: UndoSkip[]
}
export interface UndoResult extends UndoPlan { undone: number; undoBatchId?: string }
export interface NoteHistoryEntry {
  batchId: string; atMs: number; source: 'ui' | 'ai' | 'maintenance'
  provider?: string; model?: string; summary: string; canUndo: boolean; reason?: string
  rows: { id: number; op: string; field: string | null; oldValue: unknown; newValue: unknown }[]
}
