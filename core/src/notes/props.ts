import { isDateKey } from '../domain/date.ts'
import type { NoteFieldValue, NoteFieldView, NoteFieldViewResult, NoteProps, NoteTemplateDefinition, NoteTemplateField } from './template-types.ts'

export class NotePropsError extends Error {
  readonly code = 'BAD_PROPS'
  readonly key: string
  constructor(key: string, message: string) { super(message); this.name = 'NotePropsError'; this.key = key }
}

const length = (s: string) => [...s].length
const record = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)

/** 返回校验后的值（数组去重且保序）；不强转、不修改输入，错误抛 NotePropsError。 */
export function validateFieldValue(field: NoteTemplateField, value: unknown): NoteFieldValue {
  if (value === null) return null
  const fail = (): never => { throw new NotePropsError(field.key, `字段「${field.label}」的值不符合 ${field.type} 类型`) }
  switch (field.type) {
    case 'text': return typeof value === 'string' && length(value) >= 1 && length(value) <= 2000 ? value : fail()
    case 'date': return isDateKey(value) ? value : fail()
    case 'datetime': {
      if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/.test(value) || !isDateKey(value.slice(0, 10))) return fail()
      return value
    }
    case 'select': return typeof value === 'string' && field.options.some(o => o.key === value) ? value : fail()
    case 'multiselect':
    case 'people':
    case 'tags': {
      if (!Array.isArray(value) || !Array.from(value).every((v): v is string => typeof v === 'string')) return fail()
      const unique = [...new Set(value)]
      if (field.type === 'multiselect') {
        if (value.some(v => !field.options.some(o => o.key === v))) return fail()
      } else {
        const max = field.type === 'people' ? 50 : 10, width = field.type === 'people' ? 40 : 20
        if (unique.length > max || unique.some(v => length(v) < 1 || length(v) > width)) return fail()
      }
      return unique
    }
    case 'number': return typeof value === 'number' && Number.isFinite(value) ? value : fail()
    case 'checkbox': return typeof value === 'boolean' ? value : fail()
    case 'url': {
      if (typeof value !== 'string' || value.trim() !== value || !/^https?:\/\//i.test(value) || length(value) > 2000) return fail()
      let parsed: URL
      try { parsed = new URL(value) } catch { return fail() }
      return ['http:', 'https:'].includes(parsed.protocol) ? value : fail()
    }
  }
}

export function applyPropsPatch(
  defs: readonly NoteTemplateField[], snapshotDefs: readonly NoteTemplateField[], props: NoteProps,
  patch: unknown, { allowDiscard }: { allowDiscard: boolean },
): NoteProps {
  if (!record(patch)) throw new NotePropsError('', '字段补丁必须是对象')
  const fields = new Map(snapshotDefs.map(f => [f.key, f]))
  for (const f of defs) fields.set(f.key, f)
  const next = structuredClone(props)
  for (const [key, value] of Object.entries(patch)) {
    const field = fields.get(key)
    if (!field) throw new NotePropsError(key, '字段不在当前定义或笔记快照中')
    if (record(value) && value['$discard'] === true && Object.keys(value).length === 1) {
      if (!allowDiscard) throw new NotePropsError(key, '当前调用不允许丢弃字段')
      if (defs.some(f => f.key === key)) throw new NotePropsError(key, '只能丢弃当前定义中已不存在的孤儿字段')
      delete next[key]
    } else {
      Object.defineProperty(next, key, { value: validateFieldValue(field, value), enumerable: true, writable: true, configurable: true })
    }
  }
  return next
}

export function buildFieldView(
  currentDef: Pick<NoteTemplateDefinition, 'fields'> | null,
  snapshotDef: Pick<NoteTemplateDefinition, 'fields'>, props: NoteProps,
): NoteFieldViewResult {
  const defs = currentDef?.fields ?? snapshotDef.fields, known = new Set(defs.map(f => f.key))
  const fields: NoteFieldView[] = defs.map(f => {
    let state: NoteFieldView['state'] = 'ok'
    if (Object.hasOwn(props, f.key)) {
      try { validateFieldValue(f, props[f.key]) }
      catch (e) { if (!(e instanceof NotePropsError)) throw e; state = 'type_mismatch' }
    }
    return { key: f.key, label: f.label, type: f.type, ...(f.options.length ? { options: structuredClone(f.options) } : {}), state }
  })
  for (const key of Object.keys(props)) {
    if (known.has(key)) continue
    const f = snapshotDef.fields.find(field => field.key === key)
    fields.push({ key, label: f?.label ?? key, type: f?.type ?? 'text', ...(f?.options.length ? { options: structuredClone(f.options) } : {}), state: 'orphan' })
  }
  return { fields, canAutoAdopt: currentDef !== null && fields.every(f => f.state !== 'type_mismatch') }
}
