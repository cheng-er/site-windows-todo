import { NOTE_FIELD_TYPES, type NoteTemplateField, type NoteTemplateOption } from '@core/notes/template-types.ts'
import { FIELD_LABELS } from './template-form'

export interface FormField extends NoteTemplateField {
  editorId: number
  existing: boolean
  defaultText?: string
  options: (NoteTemplateOption & { existing?: boolean })[]
}

function DefaultInput({ field, path, change }: { field: FormField; path: string; change: (patch: Partial<FormField>) => void }) {
  const common = { 'aria-label': `${field.label || field.key || '新字段'}默认值`, 'data-path': `${path}.default` }
  if (field.type === 'checkbox') return <select {...common} value={field.default === null ? '' : String(field.default)}
    onChange={e => change({ default: e.target.value === '' ? null : e.target.value === 'true' })}>
    <option value="">不预填</option><option value="true">勾选</option><option value="false">不勾选</option>
  </select>
  if (field.type === 'select') return <select {...common} value={String(field.default ?? '')} onChange={e => change({ default: e.target.value || null })}>
    <option value="">不预填</option>
    {field.default !== null && !field.options.some(o => o.key === field.default) && <option value={String(field.default)}>{String(field.default)}（已不在选项中）</option>}
    {field.options.map((o, i) => <option key={i} value={o.key}>{o.label || o.key}</option>)}
  </select>
  if (field.type === 'multiselect') return <select {...common} multiple value={Array.isArray(field.default) ? field.default : []}
    onChange={e => change({ default: [...e.target.selectedOptions].map(o => o.value) })}>
    {field.options.map((o, i) => <option key={i} value={o.key}>{o.label || o.key}</option>)}
  </select>
  const array = field.type === 'people' || field.type === 'tags'
  return <input {...common} type="text" inputMode={field.type === 'number' ? 'decimal' : undefined}
    placeholder={field.type === 'date' ? 'today 或 YYYY-MM-DD' : field.type === 'datetime' ? 'now 或 YYYY-MM-DDTHH:mm' : array ? '用逗号分开' : '不预填'}
    value={field.defaultText ?? (Array.isArray(field.default) ? field.default.join(', ') : String(field.default ?? ''))}
    onChange={e => {
      const value = e.target.value
      change({ defaultText: value, default: value === '' ? null : array ? value.split(/[,，]/).map(s => s.trim()) : field.type === 'number' ? Number(value) : value })
    }} />
}

export function TemplateFields({ fields, onChange, onAdd }: {
  fields: FormField[]
  onChange: (fields: FormField[]) => void
  onAdd: () => void
}) {
  const change = (index: number, patch: Partial<FormField>) => onChange(fields.map((f, i) => i === index ? { ...f, ...patch } : f))
  const move = (from: number, to: number) => {
    const next = [...fields]
    next.splice(to, 0, next.splice(from, 1)[0])
    onChange(next)
  }
  return <section aria-label="字段"><h4>字段</h4>
    <p className="tpl-muted">已有编号只读，不能改编号。改名称仍按编号对应；删字段后旧值保留，显示为「模板里已没有」。</p>
    <div className="tpl-fields" data-path="fields" tabIndex={-1}>
      <div className="tpl-field-head"><span>编号（稳定）</span><span>名称</span><span>类型</span><span>默认值</span><span>排序 / 删除</span></div>
      {fields.map((field, i) => {
        const path = `fields[${i}]`, choice = field.type === 'select' || field.type === 'multiselect'
        return <div className="tpl-field" key={field.editorId}>
          <div className="tpl-field-row">
            <input aria-label={`字段 ${i + 1} 编号`} data-path={`${path}.key`} value={field.key} readOnly={field.existing}
              onChange={e => { if (!field.existing) change(i, { key: e.target.value }) }} spellCheck={false} />
            <input aria-label={`字段 ${i + 1} 名称`} data-path={`${path}.label`} value={field.label} onChange={e => change(i, { label: e.target.value })} />
            <select aria-label={`${field.label || '新字段'}类型`} data-path={`${path}.type`} value={field.type}
              onChange={e => {
                const type = e.target.value as FormField['type']
                change(i, { type, default: null, defaultText: undefined, options: choice && (type === 'select' || type === 'multiselect') ? field.options : [] })
              }}>{NOTE_FIELD_TYPES.map(type => <option key={type} value={type}>{FIELD_LABELS[type]}</option>)}</select>
            <DefaultInput field={field} path={path} change={patch => change(i, patch)} />
            <div className="tpl-row-actions">
              <button type="button" aria-label={`上移${field.label || '新字段'}`} disabled={i === 0} onClick={() => move(i, i - 1)}>↑</button>
              <button type="button" aria-label={`下移${field.label || '新字段'}`} disabled={i === fields.length - 1} onClick={() => move(i, i + 1)}>↓</button>
              <button type="button" className="tpl-error" aria-label={`删除${field.label || '新字段'}`} onClick={() => onChange(fields.filter((_, index) => index !== i))}>×</button>
            </div>
          </div>
          {choice && <fieldset className="tpl-options" data-path={`${path}.options`} tabIndex={-1}>
            <legend>{field.label || '新字段'}选项</legend>
            {field.options.map((option, n) => <div className="tpl-option" key={n}>
              <input aria-label={`${field.label}选项 ${n + 1} 编号`} data-path={`${path}.options[${n}].key`} value={option.key} readOnly={option.existing === true}
                onChange={e => { if (!option.existing) change(i, { options: field.options.map((o, index) => index === n ? { ...o, key: e.target.value } : o) }) }} />
              <input aria-label={`${field.label}选项 ${n + 1} 名称`} data-path={`${path}.options[${n}].label`} value={option.label}
                onChange={e => change(i, { options: field.options.map((o, index) => index === n ? { ...o, label: e.target.value } : o) })} />
              <button type="button" aria-label={`删除${field.label}选项 ${n + 1}`} onClick={() => change(i, { options: field.options.filter((_, index) => index !== n) })}>删除选项</button>
            </div>)}
            <button type="button" disabled={field.options.length >= 50} onClick={() => change(i, { options: [...field.options, { key: '', label: '' }] })}>添加{field.label}选项</button>
          </fieldset>}
        </div>
      })}
      <button type="button" className="tpl-add" disabled={fields.length >= 40} onClick={onAdd}>＋ 加字段</button>
    </div>
  </section>
}
