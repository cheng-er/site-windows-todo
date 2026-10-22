import { isDateKey } from '../domain/date.ts'
import { RpcError } from '../errors.ts'
import { int, nullable, object, oneOf, optional, str, ValidationError, type Validator } from '../validate.ts'
import type { NoteProps } from './template-types.ts'

export const noteId = str({ min: 1, max: 128 })
export const templateId = str({ min: 2, max: 32, pattern: /^[a-z][a-z0-9_]*$/ })
export const expectedRevision = int({ min: 1 })
export const sessionId = optional(str({ min: 1, max: 128 }))
const text = (max: number): Validator<string> => (raw, path = '') => {
  if (typeof raw !== 'string' || [...raw].length > max) throw new ValidationError(path, `要求不超过 ${max} 字的字符串`)
  return raw
}
export const noteDate: Validator<string> = (raw, path = '') => {
  if (!isDateKey(raw)) throw new ValidationError(path, '要求真实日期 YYYY-MM-DD')
  return raw
}
export const propsPatch: Validator<NoteProps> = (raw, path = '') => {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new ValidationError(path, '要求字段补丁对象')
  const out: NoteProps = {}
  for (const [key, value] of Object.entries(raw)) {
    const valid = value === null || typeof value === 'string' || typeof value === 'boolean'
      || (typeof value === 'number' && Number.isFinite(value))
      || (Array.isArray(value) && Array.from(value).every(v => typeof v === 'string'))
      || (value !== null && typeof value === 'object' && !Array.isArray(value)
        && Object.keys(value).length === 1 && Object.hasOwn(value, '$discard') && value['$discard'] === true)
    if (!valid) throw new ValidationError(`${path}.${key}`, '字段补丁值不合法')
    Object.defineProperty(out, key, { value: structuredClone(value), enumerable: true, writable: true, configurable: true })
  }
  return out
}
const patchShape = {
  title: optional(text(200)), body: optional(text(200000)), props: optional(propsPatch),
  domain: optional(oneOf(['work', 'daily'])), projectId: optional(nullable(noteId)), businessDate: optional(noteDate),
}
export const parseNotePatch = object(patchShape)
export const parseNoteCreate = object({ templateId, ...patchShape })
export const parseNoteList = object({
  templateId: optional(templateId), projectId: optional(noteId), domain: optional(oneOf(['work', 'daily'])),
  from: optional(noteDate), to: optional(noteDate), sort: optional(oneOf(['updated', 'businessDate'])),
  cursor: optional(str({ min: 1, max: 4096 })), limit: optional(int({ min: 1, max: 100 })),
})
export const parseNoteOrigin = (raw: unknown) => {
  if (raw !== null && typeof raw === 'object' && 'source' in raw && raw.source === 'ai') {
    return object({ source: oneOf(['ai']), opId: noteId, provider: noteId, model: noteId })(raw)
  }
  return object({ source: oneOf(['ui']), sessionId })(raw)
}
/** 服务直接调用与 RPC 共用校验，领域边界也拒绝未知键。 */
export function noteParams<T>(parse: Validator<T>, raw: unknown): T {
  try { return parse(raw) }
  catch (error) {
    if (!(error instanceof ValidationError)) throw error
    throw new RpcError('BAD_PARAMS', error.message)
  }
}
