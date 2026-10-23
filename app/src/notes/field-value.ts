import type { NoteTemplateField } from '@core/notes/template-types.ts'

export function noteFieldValue(value: unknown, field?: Pick<NoteTemplateField, 'type' | 'options'>): string {
  if (value == null) return '—'
  const option = (v: unknown) => field?.options.find(o => o.key === v)?.label ?? String(v)
  if (field?.type === 'select') return option(value)
  if (Array.isArray(value)) return value.map(v => field?.type === 'multiselect' ? option(v) : String(v)).join('、') || '—'
  if (typeof value === 'boolean') return value ? '是' : '否'
  if (field?.type === 'datetime' && typeof value === 'string') return value.replace('T', ' ')
  return String(value)
}
