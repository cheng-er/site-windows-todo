import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { AppClient } from '@core/client.ts'
import { NOTES_KEY, useNotesTrash, useNoteTemplates } from '../queries'
import { openNote } from '../nav'
import { TbSlot } from '../../components/TbSlot'
import { businessDateTimeParts } from '../../lib/business-date'

export function NoteTrashPage({ client }: { client: AppClient }) {
  const query = useNotesTrash(client), templates = useNoteTemplates(client), qc = useQueryClient()
  const [busy, setBusy] = useState<string | null>(null), [error, setError] = useState('')
  const deferred = query.data?.filter(n => n.deferred).length ?? 0
  const restore = async (id: string) => {
    setBusy(id); setError('')
    try { await client.mutate('notes.restore', { id }); await qc.invalidateQueries({ queryKey: NOTES_KEY }); await qc.invalidateQueries({ queryKey: ['projects'] }) }
    catch (e) { setError(e instanceof Error ? e.message : '恢复没有完成，请重试。') }
    finally { setBusy(null) }
  }
  return <section className="notes-page" aria-label="笔记回收站"><TbSlot><h1 className="tb-title">回收站</h1><span className="tb-sub">{query.data?.length ?? '…'} 篇</span></TbSlot>
    <p className="notes-hint">删除 30 天后自动清理；关机期间不会准点清理，已有备份文件不受影响。</p>
    {deferred > 0 && <p className="notes-banner">{deferred} 篇因恢复旧备份或长期未打开，延后 7 天清理。想留就恢复。</p>}
    {error && <p role="alert" className="notes-error">{error}</p>}
    {query.isError ? <p className="notes-empty" role="alert">回收站载入失败 <button type="button" onClick={() => void query.refetch()}>重试</button></p> : query.isPending ? <p className="notes-empty" role="status">正在读取回收站…</p> : !query.data?.length ? <p className="notes-empty">回收站是空的</p>
      : <div className="notes-table-wrap"><table className="notes-table" aria-label="回收站笔记">
        <thead><tr><th>标题</th><th>类型</th><th>删除于</th><th>剩余天数</th><th>操作</th></tr></thead>
        <tbody>{query.data.map(n => <tr key={n.id}><td><button type="button" onClick={() => openNote(n.id)}>{n.title || '未命名笔记'}</button></td><td>{templates.data?.find(t => t.id === n.templateId)?.definition?.name ?? n.templateId}</td><td>{businessDateTimeParts(n.trashedAtMs).date}</td><td className={n.deferred ? 'notes-error' : ''}>{n.deferred ? '延后 · ' : ''}{n.remainingDays} 天</td><td><button type="button" disabled={busy !== null} onClick={() => void restore(n.id)}>{busy === n.id ? '正在恢复…' : '恢复'}</button></td></tr>)}</tbody></table></div>}
    <p className="notes-hint">回收站笔记不出现在列表、今天或搜索里；拆出的待办仍保留，恢复会保留原有链接与关联。</p>
  </section>
}
