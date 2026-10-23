import { arrayOf, bool, int, nullable, object, oneOf, optional, str, ValidationError, type Validator } from '../validate.ts'
import { expectedRevision, noteDate, noteId } from './note-validation.ts'
import type { LinkAddInput, SplitCommitInput } from './split-types.ts'

export const parseSplitCommit = object({
  noteId, expectedRevision, previewToken: str({ pattern: /^[a-f0-9]{64}$/ }), requestKey: str({ min: 8, max: 128 }),
  rows: arrayOf(object({ line: int({ min: 0 }), blockId: optional(nullable(oneOf([]))), text: str({ min: 1, max: 2000 }),
    dueAt: optional(noteDate), planDate: optional(noteDate), domain: oneOf(['work', 'daily']),
    projectId: optional(nullable(noteId)), note: optional(str({ max: 20000 })) }), { max: 1000 }), addToToday: bool(),
}) satisfies Validator<SplitCommitInput>
export const parseLinkAdd: Validator<LinkAddInput> = (raw, path = '') => {
  const p = object({ noteId, itemId: optional(noteId), targetNoteId: optional(noteId), rel: oneOf(['about']) })(raw, path)
  if ((p.itemId === undefined) === (p.targetNoteId === undefined)) throw new ValidationError(path, 'itemId 与 targetNoteId 必须且只能填写一个')
  if (p.noteId === p.targetNoteId) throw new ValidationError(path, '不能关联笔记自身')
  return p
}
