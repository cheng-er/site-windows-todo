import { useQuery } from '@tanstack/react-query'
import type { AppClient } from '@core/client.ts'
import { allNotes, NOTES_KEY, useNoteTemplates, useNotesTrash } from '../queries'
import { noteTemplateLabel } from '../template-label'

export function NoteSidebar({ client, templateId, trashActive, onTemplate, onTrash, onNew }: {
  client: AppClient; templateId: string | null; trashActive: boolean; onTemplate(id: string): void; onTrash(): void; onNew(anchor: HTMLButtonElement): void
}) {
  const templates = useNoteTemplates(client)
  const notes = useQuery({ queryKey: [...NOTES_KEY, 'counts'], queryFn: () => allNotes(client), staleTime: Infinity })
  const trash = useNotesTrash(client)
  return <section className="side-notes" aria-label="笔记">
    <div className="side-sec project-section-title"><span>笔记</span><button type="button" className="ib" aria-label="记一笔" onClick={e => onNew(e.currentTarget)}>＋</button></div>
    {templates.isError || notes.isError ? <p className="notes-side-error" role="status">笔记载入失败 <button type="button" onClick={() => { void templates.refetch(); void notes.refetch() }}>重试</button></p>
      : templates.isPending ? <p className="side-sec">载入中…</p>
        : !templates.data?.length ? <p className="side-sec">请先添加笔记模板</p>
          : templates.data.map((entry, i) => <button key={entry.id ?? i} type="button" className={`ni sn${entry.id === templateId ? ' on' : ''}`} disabled={!entry.id}
        aria-current={entry.id === templateId ? 'page' : undefined} data-unavailable={entry.status !== 'ok' || undefined}
        title={entry.status === 'ok' ? entry.definition?.name : `模板不可用：${entry.diagnostics.map(d => d.message).join('；')}；已有笔记仍可打开`}
        onClick={() => { if (entry.id) onTemplate(entry.id) }}>
        <span aria-hidden="true">{entry.definition?.icon ?? '◇'}</span><span className="label">{noteTemplateLabel(entry)}</span>
        <span className="n num">{notes.isPending ? '…' : notes.data?.filter(n => n.templateId === entry.id).length ?? 0}</span>
      </button>)}
    <button type="button" className={`ni sn${trashActive ? ' on' : ''}`} aria-current={trashActive ? 'page' : undefined} onClick={onTrash}><span aria-hidden="true">♲</span><span className="label">回收站</span><span className="n num">{trash.isError ? '!' : trash.isPending ? '…' : trash.data?.length ?? 0}</span></button>
  </section>
}
