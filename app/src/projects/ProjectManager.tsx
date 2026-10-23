import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Project } from '@core/project-types.ts'
import { ConfirmDialog } from '../components/Popover'
import { pushEscape } from '../lib/esc-stack'
import { rpcErrorText } from '../lib/errors'
import { useModalFocus } from '../lib/modal-focus'
import { ProjectNameDialog } from './ProjectNameDialog'
import { useProjectsData } from './queries'

export function ProjectManager({ onClose, selectedId }: { onClose: () => void; selectedId?: string }) {
  const data = useProjectsData()!
  const [editing, setEditing] = useState<Project | 'new' | null>(null)
  const [removing, setRemoving] = useState<Project | null>(null)
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const selectedRef = useRef<HTMLDivElement>(null)
  useModalFocus(ref, selectedRef)
  useLayoutEffect(() => { selectedRef.current?.scrollIntoView({ block: 'nearest' }) }, [selectedId])
  const close = useCallback(() => onClose(), [onClose])
  useEffect(() => pushEscape(close), [close])
  const mutate = async (method: string, id: string) => {
    setPending(true); setError('')
    try { await data.mutate(method, { id }) }
    catch (e) { setError(rpcErrorText(e, '工程操作失败')) }
    finally { setPending(false) }
  }
  return <>
    <div className="dim" onClick={close}><div ref={ref} tabIndex={-1} className="dlg project-manager" role="dialog" aria-modal="true" aria-label="工程管理" onClick={e => e.stopPropagation()}>
      <div className="project-manager-head"><h3>工程管理</h3><button className="b" type="button" onClick={() => setEditing('new')}>＋ 新建工程</button></div>
      {data.error && <p role="alert" className="project-error">工程载入失败<button type="button" onClick={data.retry}>重试</button></p>}
      {data.loading && <p role="status">载入中…</p>}
      {!data.loading && !data.projects.length && <p className="sub">还没有工程。新建一个，集中查看相关事项。</p>}
      <div className="project-manager-list">{data.projects.map(p => <div key={p.id} className="project-manager-row"
        ref={p.id === selectedId ? selectedRef : undefined} tabIndex={p.id === selectedId ? -1 : undefined} data-selected={p.id === selectedId ? 'true' : undefined}>
        <div><b>{p.name}{p.archivedAtMs !== null && '（已归档）'}</b><small>{p.itemCount} 条事项</small></div>
        <button type="button" className="b ghost" disabled={pending} onClick={() => setEditing(p)}>改名</button>
        <button type="button" className="b ghost" disabled={pending} onClick={() => { void mutate(p.archivedAtMs === null ? 'projects.archive' : 'projects.unarchive', p.id) }}>{p.archivedAtMs === null ? '归档' : '取消归档'}</button>
        <button type="button" className="b ghost project-delete" disabled={pending} onClick={() => setRemoving(p)}>删除</button>
      </div>)}</div>
      {error && <p role="alert" className="project-error">{error}</p>}
      <div className="acts"><button className="b ghost" type="button" onClick={close}>关闭</button></div>
    </div></div>
    {editing && <ProjectNameDialog project={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} />}
    {removing && <ConfirmDialog title={`删除工程「${removing.name}」？`} body="仅无事项和笔记引用的工程可以删除。" onCancel={() => setRemoving(null)}
      onConfirm={() => { const id = removing.id; setRemoving(null); void mutate('projects.remove', id) }} />}
  </>
}
