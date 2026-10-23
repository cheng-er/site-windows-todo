import type { NoteTemplateDiagnostic, NoteTemplateEntry } from '@core/notes/template-types.ts'
import { diagnosticLocation, templateStatus } from './template-form'

export function TemplateDiagnostics({ diagnostics, text, onLocate }: {
  diagnostics: NoteTemplateDiagnostic[]
  text: string
  onLocate?: (path: string) => void
}) {
  if (!diagnostics.length) return null
  return <ul className="tpl-diagnostics">
    {diagnostics.map((d, i) => <li key={`${d.code}-${d.path}-${i}`} className={d.level === 'error' ? 'tpl-error' : ''}>
      <span>{d.level === 'error' ? '错误' : '提示'} · {diagnosticLocation(d, text)}：{d.message}</span>
      {onLocate && d.path && <button type="button" className="tpl-link" onClick={() => onLocate(d.path!)}>定位</button>}
    </li>)}
  </ul>
}

export function TemplateFileCheck({ entries }: { entries: NoteTemplateEntry[] }) {
  return <section aria-label="文件检查"><h4>文件检查</h4>
    {!entries.length && <p>没有模板文件。</p>}
    {entries.map(entry => <div key={entry.file} className="tpl-file-check">
      <span>{entry.file} · {templateStatus(entry)}</span>
      <TemplateDiagnostics diagnostics={entry.diagnostics} text={entry.text} />
    </div>)}
  </section>
}
