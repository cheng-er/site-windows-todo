import { useId, useRef, useState } from 'react'
import type { NoteDetail, NotePatch } from '@core/notes/note-types.ts'
import type { NoteFieldView, NoteTemplateDefinition } from '@core/notes/template-types.ts'
import { projectLabel, useProjectsData } from '../../projects/queries'
import { validateFieldValue } from '@core/notes/props.ts'
import { noteFieldValue } from '../field-value'

const TYPE_LABEL = { text: '文字', date: '日期', datetime: '日期时间', select: '单选', multiselect: '多选', people: '人员', tags: '标签', number: '数字', checkbox: '勾选', url: '网址' }
const BUSINESS_DATE_FIELD: NoteFieldView = { key: '$businessDate', label: '日期', type: 'date', state: 'ok' }
export function FieldControl({ field, value, disabled, required, onChange }: {
  field: NoteFieldView; value: unknown; disabled?: boolean; required?: boolean; onChange(value: unknown): void
}) {
  const [raw, setRaw] = useState(value), [previous, setPrevious] = useState(value), [error, setError] = useState('')
  const errorId = useId()
  if (JSON.stringify(previous) !== JSON.stringify(value)) { setPrevious(value); setRaw(value); setError('') }
  const change = (next: unknown): boolean => {
    setRaw(next)
    let valid: unknown
    try {
      if (required && next === null) throw new Error('日期不能为空')
      valid = validateFieldValue({ ...field, options: field.options ?? [], default: null }, next)
    } catch {
      const hint = field.type === 'url' ? '请填写 http:// 或 https:// 网址，最多 2000 字'
        : field.type === 'people' ? '人员每项 1–40 字，最多 50 人'
          : field.type === 'tags' ? '标签每项 1–20 字，最多 10 个'
            : field.type === 'text' ? '文字最多 2000 字' : required && next === null ? '日期不能为空' : `请填写有效的${TYPE_LABEL[field.type]}`
      setError(hint); return false
    }
    setError(''); onChange(valid); return true
  }
  const str = typeof raw === 'string' || typeof raw === 'number' ? String(raw) : ''
  const attrs = { 'aria-label': field.label, 'aria-invalid': !!error, 'aria-describedby': error ? errorId : undefined, disabled }
  let control: React.ReactNode
  if (field.type === 'checkbox') control = <input {...attrs} type="checkbox" checked={raw === true} onChange={e => change(e.target.checked)} />
  else if (field.type === 'select' || field.type === 'multiselect') control = <select {...attrs}
    multiple={field.type === 'multiselect'} value={field.type === 'multiselect' ? Array.isArray(raw) ? raw as string[] : [] : str}
    onChange={e => { const selected = [...e.target.selectedOptions].map(o => o.value); change(field.type === 'multiselect' ? selected.length ? selected : null : e.target.value || null) }}>
    {field.type === 'select' && <option value="">未填写</option>}
    {field.options?.map(o => <option key={o.key} value={o.key}>{o.label}</option>)}
  </select>
  else if (field.type === 'people' || field.type === 'tags') control = <ArrayControl field={field} value={value} disabled={disabled} invalid={!!error} describedBy={error ? errorId : undefined} onChange={change} />
  else {
    const type = field.type === 'datetime' ? 'datetime-local' : field.type === 'text' ? 'text' : field.type
    control = <input {...attrs} type={type} step={field.type === 'number' ? 'any' : undefined} value={str}
      onChange={e => change(e.target.value === '' ? null : field.type === 'number' ? Number(e.target.value) : e.target.value)} />
  }
  return <div className="notes-property-wrap">{field.type === 'people' || field.type === 'tags' || field.type === 'checkbox' ? control
    : <PropertyValue text={noteFieldValue(raw, { ...field, options: field.options ?? [] })}>{control}</PropertyValue>}
    {error && <small id={errorId} className="notes-field-error" role="alert">{error}</small>}</div>
}
function ArrayControl({ field, value, disabled, invalid, describedBy, onChange }: { field: NoteFieldView; value: unknown; disabled?: boolean; invalid?: boolean; describedBy?: string; onChange(value: unknown): boolean }) {
  const [raw, setRaw] = useState(''), [adding, setAdding] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const values = Array.isArray(value) ? value as string[] : []
  const commit = () => {
    if (!raw.trim()) { setAdding(false); return }
    const next = [...new Set([...values, ...raw.split(/[,，\n]/).map(s => s.trim()).filter(Boolean)])]
    if (onChange(next)) { setRaw(''); setAdding(false) }
  }
  return <div className="notes-tokens">{values.map(v => <span className={`notes-token ${field.type}`} key={v}>{field.type === 'people' && <i aria-hidden="true">{v.slice(0, 1)}</i>}{field.type === 'tags' ? '#' : ''}{v}
    {!disabled && <button type="button" aria-label={`移除${v}`} onClick={() => { const next = values.filter(s => s !== v); onChange(next.length ? next : null) }}>×</button>}</span>)}
    <input ref={input} className={`notes-token-input${adding ? ' adding' : ''}`} aria-label={field.label} aria-invalid={invalid} aria-describedby={describedBy} disabled={disabled} value={raw} placeholder="输入后回车"
      onFocus={() => setAdding(true)} onChange={e => setRaw(e.target.value)} onBlur={commit}
      onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); commit() } }} />
    {!disabled && <button type="button" className="notes-token-add" aria-label={`添加${field.label}`} onClick={() => { setAdding(true); input.current?.focus() }}>＋</button>}
  </div>
}
function PropertyValue({ text, children }: { text: string; children: React.ReactNode }) {
  return <div className="notes-property"><span className="notes-property-text" aria-hidden="true">{text}</span><div className="notes-property-input">{children}</div></div>
}
export function NoteFields({ note, definition, onChange }: { note: NoteDetail; definition?: NoteTemplateDefinition | null; onChange(patch: NotePatch): void }) {
  const projects = useProjectsData()
  const disabled = note.trashed
  return <div className="notes-fields" role="group" aria-label="笔记字段">
    {note.fields.map(f => <div className={`notes-field ${f.state}`} key={f.key}>
      <label><span>{f.label}</span><small>{TYPE_LABEL[f.type]}</small></label>
      {f.state === 'ok' ? <FieldControl field={f} value={note.props[f.key]} disabled={disabled} onChange={value => onChange({ props: { [f.key]: value } })} />
        : <div className="notes-legacy"><span>{noteFieldValue(note.props[f.key], { ...f, options: f.options ?? [] })} · {f.state === 'orphan' ? '模板里已没有这个字段' : '类型与模板不符，原值保留'} </span>
          {f.state === 'orphan' && !disabled && <>
            <select aria-label={`挪动${f.label}`} value="" onChange={e => { if (e.target.value) onChange({ props: { [e.target.value]: note.props[f.key], [f.key]: { $discard: true } } }) }}>
              <option value="">挪到…</option>{note.fields.filter(target => target.state === 'ok' && target.type === f.type && target.key !== f.key && note.props[target.key] == null)
                .map(target => <option key={target.key} value={target.key}>{target.label}</option>)}
            </select>
            <button type="button" onClick={() => onChange({ props: { [f.key]: { $discard: true } } })}>丢弃{f.label}</button>
          </>}
        </div>}
    </div>)}
    {(definition?.system.project.show ?? true) && <div className="notes-field"><label htmlFor={`project-${note.id}`}>工程 <small>系统</small></label>
      <PropertyValue text={projectLabel(projects?.projects ?? [], note.projectId)}><select id={`project-${note.id}`} disabled={disabled || !!projects?.error || projects?.loading} value={note.projectId ?? ''} onChange={e => onChange({ projectId: e.target.value || null })}>
        <option value="">未分配</option>
        {note.projectId && !projects?.projects.some(p => p.id === note.projectId && p.archivedAtMs === null) && <option value={note.projectId}>{projectLabel(projects?.projects ?? [], note.projectId)}</option>}
        {projects?.projects.filter(p => p.archivedAtMs === null).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select></PropertyValue></div>}
    {(definition?.system.domain.show ?? true) && <div className="notes-field"><label htmlFor={`domain-${note.id}`}>归属 <small>系统</small></label><PropertyValue text={note.domain === 'work' ? '工程' : '日常'}><select id={`domain-${note.id}`} disabled={disabled} value={note.domain} onChange={e => onChange({ domain: e.target.value as 'work' | 'daily' })}><option value="work">工程</option><option value="daily">日常</option></select></PropertyValue></div>}
    <div className="notes-field"><label>日期 <small>系统</small></label><FieldControl field={BUSINESS_DATE_FIELD} value={note.businessDate} required disabled={disabled} onChange={value => onChange({ businessDate: value as string })} /></div>
  </div>
}
