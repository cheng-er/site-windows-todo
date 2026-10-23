/* notes.* 的 RPC 方法表（1.7，W2-笔记服务负责）。
 *
 * 由 rpc.ts 并入 METHODS；键不得与 rpc.ts 已有方法重复。写法照 rpc.ts 里的 MethodDef：
 * 权限一律 'local-only'；不标 ai（第四波另定）。
 * 需要的服务用模块扩充加到 Services 上，例如：
 *
 *   declare module './rpc.ts' { interface Services { notes?: NoteService | null } }
 *
 * 这里只能 import type 自 rpc.ts（避免运行期循环依赖）。 */
import type { MethodDef, Services } from './rpc.ts'
import { RpcError } from './errors.ts'
import { int, nullable, object, oneOf, optional, str, ValidationError, type Validator } from './validate.ts'
import type { NoteSearchQuery } from './notes/note-search-types.ts'
import { NoteConflictError, type NoteService } from './notes/note-service.ts'
import type { NoteTemplateStore } from './notes/template-store.ts'
import type { NoteTemplateSaveInput, NoteTemplateSaveResult } from './notes/template-types.ts'
import type { NoteConflictResult, NoteGetParams, NoteMutationResult, NoteSwitchTemplateParams, NoteTemplateWriteResult, NoteTrashParams, NoteUpdateParams } from './notes/note-types.ts'
import { expectedRevision, noteId, parseNoteCreate, parseNoteList, parseNotePatch, sessionId, templateId } from './notes/note-validation.ts'

declare module './rpc.ts' {
  interface Services {
    notes?: NoteService | null
    noteTemplates?: NoteTemplateStore | null
    openNoteTemplatesFolder?: () => Promise<unknown>
  }
}
const notes = (svc: Services) => {
  if (!svc.notes) throw new RpcError('INTERNAL', '笔记服务未初始化')
  return svc.notes
}
const templates = (svc: Services) => {
  if (!svc.noteTemplates) throw new RpcError('INTERNAL', '模板服务未初始化')
  return svc.noteTemplates
}
const ui = { source: 'ui' } as const
const idParams = object({ id: noteId }), templateParams = object({ id: templateId }), empty = object({})
const saveParams: Validator<NoteTemplateSaveInput> = (raw, path = '') => {
  const parsed = object({ id: optional(templateId), file: optional(str({ min: 1, max: 255 })), text: str({ max: 65536 }),
    expectedFileHash: nullable(str({ pattern: /^[a-f0-9]{64}$/ })) })(raw, path)
  if ((parsed.id === undefined) === (parsed.file === undefined)) throw new ValidationError(path, 'id 与 file 必须且只能填写一个')
  return parsed.id !== undefined ? { id: parsed.id, text: parsed.text, expectedFileHash: parsed.expectedFileHash }
    : { file: parsed.file!, text: parsed.text, expectedFileHash: parsed.expectedFileHash }
}
function conflict(fn: () => NoteMutationResult): NoteConflictResult {
  try { return fn() } catch (error) {
    if (error instanceof NoteConflictError) return { conflict: { latest: error.latest } }
    throw error
  }
}
function templateResult(result: NoteTemplateSaveResult): NoteTemplateWriteResult {
  if (result.ok) return { entry: result.entry }
  if (result.code === 'CONFLICT') return { conflict: { text: result.currentText, fileHash: result.currentFileHash } }
  if (result.code === 'INVALID_TEMPLATE') return { diagnostics: result.diagnostics }
  throw new RpcError(result.code, result.message)
}

export const NOTE_METHODS: Record<string, MethodDef> = {
  'notes.list': { permission: 'local-only', kind: 'read', parse: parseNoteList, run: (svc, p) => notes(svc).list(p) },
  'notes.today': { permission: 'local-only', kind: 'read', parse: empty, run: svc => notes(svc).today() },
  'notes.search': {
    permission: 'local-only', kind: 'read',
    parse: object({ text: str({ max: 400 }), templateId: optional(templateId), projectId: optional(noteId),
      domain: optional(oneOf(['work', 'daily'])), from: optional(str({ pattern: /^\d{4}-\d{2}-\d{2}$/ })), to: optional(str({ pattern: /^\d{4}-\d{2}-\d{2}$/ })),
      cursor: optional(nullable(str({ min: 1, max: 4096 }))), limit: optional(int({ min: 1, max: 100 })) }),
    run: (svc, p: NoteSearchQuery) => notes(svc).search(p),
  },
  'notes.get': { permission: 'local-only', kind: 'read', parse: idParams, run: (svc, p: NoteGetParams) => notes(svc).get(p.id) },
  'notes.create': { permission: 'local-only', kind: 'write', parse: parseNoteCreate, run: (svc, p) => notes(svc).create(p, ui) },
  'notes.update': {
    permission: 'local-only', kind: 'write', parse: object({ id: noteId, patch: parseNotePatch, expectedRevision, sessionId }),
    run: (svc, p: NoteUpdateParams) => conflict(() => notes(svc).update(p.id, p.patch, p.expectedRevision, { source: 'ui', ...(p.sessionId ? { sessionId: p.sessionId } : {}) })),
  },
  'notes.switchTemplate': {
    permission: 'local-only', kind: 'write', parse: object({ id: noteId, templateId, expectedRevision }),
    run: (svc, p: NoteSwitchTemplateParams) => conflict(() => notes(svc).switchTemplate(p.id, p.templateId, p.expectedRevision, ui)),
  },
  'notes.trash': {
    permission: 'local-only', kind: 'write', parse: object({ id: noteId, expectedRevision }),
    run: (svc, p: NoteTrashParams) => conflict(() => notes(svc).trash(p.id, p.expectedRevision, ui)),
  },
  'notes.restore': { permission: 'local-only', kind: 'write', parse: idParams, run: (svc, p: NoteGetParams) => notes(svc).restore(p.id, ui) },
  'notes.trashList': { permission: 'local-only', kind: 'read', parse: empty, run: svc => notes(svc).trashList() },
  'noteTemplates.list': { permission: 'local-only', kind: 'read', parse: empty, run: svc => templates(svc).list() },
  'noteTemplates.get': { permission: 'local-only', kind: 'read', parse: templateParams, run: (svc, p: NoteGetParams) => templates(svc).get(p.id) },
  'noteTemplates.save': { permission: 'local-only', kind: 'write', parse: saveParams, run: (svc, p) => templateResult(templates(svc).save(p)) },
  'noteTemplates.duplicate': { permission: 'local-only', kind: 'write', parse: templateParams, run: (svc, p: NoteGetParams) => templateResult(templates(svc).duplicate(p.id)) },
  'noteTemplates.restoreBuiltin': { permission: 'local-only', kind: 'write', parse: templateParams, run: (svc, p: NoteGetParams) => templateResult(templates(svc).restoreBuiltin(p.id)) },
  'noteTemplates.openFolder': { permission: 'local-only', kind: 'read', parse: empty, run: svc => {
    if (!svc.openNoteTemplatesFolder) throw new RpcError('INTERNAL', '模板文件夹服务未初始化')
    return svc.openNoteTemplatesFolder()
  } },
}
