import type { NoteProps, NoteTemplateDiagnostic, NoteTemplateEntry } from '@core/notes/template-types.ts'

/* renderer 只需这些 RPC 视图。core/note-types 的搜索类型链会引入 Node 数据库类型。 */
export type TemplateWriteView = { entry: NoteTemplateEntry }
  | { conflict: { text: string | null; fileHash: string | null } }
  | { diagnostics: NoteTemplateDiagnostic[] }
export interface MigrationNote { id: string; title: string; props: NoteProps }
export interface TemplateNotesPage { notes: { id: string; title: string }[]; nextCursor: string | null }
