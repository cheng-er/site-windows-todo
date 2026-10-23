import { useState } from 'react'
import type { AppClient } from '@core/client.ts'
import { Popover } from '../../components/Popover'
import { useNoteTemplates } from '../queries'
import { noteTemplateLabel } from '../template-label'

export function NoteNewMenu({ client, onNew }: { client: AppClient; onNew(templateId: string): void }) {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null)
  return <>
    <button type="button" className="notes-primary" aria-haspopup="menu" aria-expanded={!!anchor} onClick={e => setAnchor(e.currentTarget)}>＋ 记一笔 ▾</button>
    {anchor && <NoteTypeMenu client={client} onNew={onNew} anchor={anchor} onClose={() => setAnchor(null)} />}
  </>
}
export function NoteTypeMenu({ client, onNew, anchor, onClose }: { client: AppClient; onNew(id: string): void; anchor: HTMLElement; onClose(): void }) {
  const templates = useNoteTemplates(client)
  return <Popover className="notes-new-pop" anchor={anchor} width={280} alignEnd onClose={onClose}>
      <div role="menu" aria-label="选择笔记类型">
        {templates.isPending ? <p role="status">正在读取模板…</p> : templates.isError ? <p role="alert">模板载入失败 <button type="button" onClick={() => void templates.refetch()}>重试</button></p>
          : !templates.data?.length ? <p>还没有可用模板，请在设置中添加。</p> : templates.data.map((entry, i) => <button key={entry.id ?? i} type="button" role="menuitem" disabled={entry.status !== 'ok' || !entry.definition} title={entry.status !== 'ok' ? `${entry.file}：${entry.diagnostics.map(d => d.message).join('；')}` : undefined}
            onClick={() => { if (entry.id) onNew(entry.id); onClose() }}><span>{entry.definition?.icon ?? '◇'}</span><span>{noteTemplateLabel(entry)}</span>{entry.status !== 'ok' && <small>模板不可用</small>}</button>)}
      </div>
    </Popover>
}
