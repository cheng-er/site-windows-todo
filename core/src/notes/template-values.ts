import { businessDateTimeParts, isDateKey, todayKey } from '../domain/date.ts'
import { validateFieldValue } from './props.ts'
import type { NoteProps, NoteTemplateDefinition, NoteTemplateField } from './template-types.ts'

interface TitleToken { raw: string; key: string; format?: string }
function tokens(title: string, fields: readonly NoteTemplateField[]): TitleToken[] | null {
  const result: TitleToken[] = []
  const rest = title.replace(/\{\{([^{}]*)\}\}/g, (raw: string, expr: string) => {
    const colon = expr.indexOf(':')
    const key = colon < 0 ? expr : expr.slice(0, colon), format = colon < 0 ? undefined : expr.slice(colon + 1)
    const f = fields.find(field => field.key === key)
    if ((key !== '$date' && (!f || !['date', 'datetime', 'text', 'select'].includes(f.type)))
      || (format !== undefined && (!format.length || !/^(?:YYYY|MM|DD|HH|mm|[-./: ])+$/.test(format)))) {
      result.push({ raw, key: '' }); return ''
    }
    result.push({ raw, key, format }); return ''
  })
  return rest.includes('{{') || rest.includes('}}') || result.some(t => !t.key) ? null : result
}

export function isNoteTitleValid(title: string, fields: readonly NoteTemplateField[]): boolean {
  return tokens(title, fields) !== null
}

/** 返回 props 默认值；系统默认领域保留在 def.system，不混进 props。now 为毫秒时间戳。 */
export function evaluateDefaults(def: NoteTemplateDefinition, now: number): NoteProps {
  if (!Number.isFinite(now)) throw new RangeError('默认值求值时间不合法')
  const values: NoteProps = {}
  const parts = businessDateTimeParts(now, 'Asia/Shanghai')
  for (const f of def.fields) {
    if (f.default === null) continue
    const value = f.type === 'date' && f.default === 'today' ? todayKey(now, 'Asia/Shanghai')
      : f.type === 'datetime' && f.default === 'now' ? `${parts.date}T${String(parts.hour).padStart(2, '0')}:${String(parts.minute).padStart(2, '0')}`
      : f.default
    values[f.key] = validateFieldValue(f, value)
  }
  return values
}

export function renderTitleHint(def: NoteTemplateDefinition, values: NoteProps, businessDate: string): string | null {
  if (def.title === null || !isDateKey(businessDate)) return null
  const parsed = tokens(def.title, def.fields)
  if (parsed === null) return null
  let index = 0
  return def.title.replace(/\{\{[^{}]*\}\}/g, () => {
    const token = parsed[index++]!
    const f = def.fields.find(field => field.key === token.key)
    let value: unknown = token.key === '$date' ? businessDate : values[token.key]
    if (value === null || value === undefined) return ''
    if (f) {
      try { value = validateFieldValue(f, value) } catch { return '' }
      if (f.type === 'select') value = f.options.find(o => o.key === value)?.label ?? ''
    }
    const text = String(value)
    if (!token.format) return text
    // text / select 可以带格式符；仅当值为日期文本时展开，其余保持文字。
    if (!/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2})?$/.test(text) || !isDateKey(text.slice(0, 10))) return text
    const parts: Record<string, string> = { YYYY: text.slice(0, 4), MM: text.slice(5, 7), DD: text.slice(8, 10), HH: text.slice(11, 13) || '00', mm: text.slice(14, 16) || '00' }
    return token.format.replace(/YYYY|MM|DD|HH|mm/g, k => parts[k]!)
  })
}
