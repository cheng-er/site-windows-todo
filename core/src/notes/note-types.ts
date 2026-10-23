import type { NoteFieldView, NoteProps, NoteTemplateDiagnostic, NoteTemplateEntry, NoteTemplateSaveInput } from './template-types.ts'

export type NoteOrigin = { source: 'ui'; sessionId?: string }
  | { source: 'ai'; opId: string; provider: string; model: string }
export type NoteUiOrigin = Extract<NoteOrigin, { source: 'ui' }>
export type NoteTemplateStatus = 'ok' | 'updated' | 'unavailable' | 'missing'
export interface NoteListValue { key: string; label: string; value: unknown }
export interface NoteSummary {
  id: string
  templateId: string
  templateStatus: NoteTemplateStatus
  title: string
  excerpt: string
  listValues: NoteListValue[]
  domain: 'work' | 'daily'
  projectId: string | null
  businessDate: string
  createdAtMs: number
  updatedAtMs: number
  revision: number
  actionStats?: { total: number; done: number }
}
/** 同一关系可由出向或入向推导；noteId 始终是关系的原始所属笔记。 */
export interface NoteLinkView {
  id: string
  noteId: string
  rel: 'action' | 'about'
  itemId: string | null
  targetNoteId: string | null
  sourceBlockId: string | null
  createdAtMs: number
  createdBy: 'ui' | 'ai'
  batchId: string
}
export interface NoteDetail extends NoteSummary {
  body: string
  props: NoteProps
  defHash: string
  fields: NoteFieldView[]
  links: NoteLinkView[]
  trashed: boolean
  trashedAtMs?: number
  purgeAfterMs?: number
}
export interface TrashedNote extends NoteSummary {
  trashedAtMs: number
  purgeAfterMs: number
  remainingDays: number
  deferred: boolean
}
export interface NoteListParams {
  templateId?: string
  projectId?: string | 'none'
  domain?: 'work' | 'daily'
  from?: string
  to?: string
  sort?: 'updated' | 'businessDate'
  cursor?: string
  limit?: number
}
export interface NoteListResult { notes: NoteSummary[]; nextCursor: string | null }
/** notes.search：命中顺序同 ids；hits 以笔记 id 为键（标题 / 正文 / props.<key> 与摘要）。 */
// renderer 只依赖查询投影；不从含 SQLite/crypto 的搜索实现引类型。
export interface NoteSearchResultView { notes: NoteSummary[]; hits: Record<string, { field: 'title' | 'body' | `props.${string}`; snippet: string }>; nextCursor: string | null; empty?: true }
export interface NoteCreateParams {
  templateId: string
  title?: string
  body?: string
  props?: NoteProps
  domain?: 'work' | 'daily'
  projectId?: string | null
  businessDate?: string
}
export type NotePatch = Omit<NoteCreateParams, 'templateId'>
export interface NoteGetParams { id: string }
export interface NoteUpdateParams extends NoteGetParams { patch: NotePatch; expectedRevision: number; sessionId?: string }
export interface NoteSwitchTemplateParams extends NoteGetParams { templateId: string; expectedRevision: number }
export interface NoteTrashParams extends NoteGetParams { expectedRevision: number }
export type NoteRestoreParams = NoteGetParams
export interface NoteMutationResult { note: NoteDetail }
export type NoteConflictResult = NoteMutationResult | { conflict: { latest: NoteDetail } }
export type NoteTodayResult = NoteSummary[]
export type NoteGetResult = NoteDetail
export type NoteTrashListResult = TrashedNote[]
export type NoteEmptyParams = Record<string, never>
export type NoteTemplateListResult = NoteTemplateEntry[]
export type NoteTemplateGetParams = NoteGetParams
export type NoteTemplateGetResult = NoteTemplateEntry | null
export type NoteTemplateSaveParams = NoteTemplateSaveInput
export type NoteTemplateDuplicateParams = NoteGetParams
export type NoteTemplateRestoreBuiltinParams = NoteGetParams
export type NoteTemplateWriteResult = { entry: NoteTemplateEntry }
  | { conflict: { text: string | null; fileHash: string | null } }
  | { diagnostics: NoteTemplateDiagnostic[] }
export type NoteTemplateOpenFolderResult = unknown
export type NoteTodayParams = NoteEmptyParams
export type NoteTrashListParams = NoteEmptyParams
export type NoteCreateResult = NoteMutationResult
export type NoteUpdateResult = NoteConflictResult
export type NoteSwitchTemplateResult = NoteConflictResult
export type NoteTrashResult = NoteConflictResult
export type NoteRestoreResult = NoteMutationResult
export type NoteTemplateListParams = NoteEmptyParams
export type NoteTemplateOpenFolderParams = NoteEmptyParams
export type NoteTemplateSaveResult = NoteTemplateWriteResult
export type NoteTemplateDuplicateResult = NoteTemplateWriteResult
export type NoteTemplateRestoreBuiltinResult = NoteTemplateWriteResult
