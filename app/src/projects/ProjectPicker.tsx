import { useCallback, useState } from 'react'
import { createPortal } from 'react-dom'
import { Popover } from '../components/Popover'
import { rpcErrorText } from '../lib/errors'
import { Icon } from '../components/icons'
import { ProjectNameDialog } from './ProjectNameDialog'
import { projectLabel, useProjectsData } from './queries'

/** 绑定单独通过 local-only 方法写入，绝不并入事项字段补丁。 */
export function ProjectPicker({ itemId }: { itemId: string }) {
  const data = useProjectsData()
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null)
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const close = useCallback(() => setAnchor(null), [])
  if (!data?.enabled) return null
  const selected = data.bindings[itemId] ?? null
  const choose = async (projectId: string | null) => {
    if (projectId === selected) { close(); return }
    setPending(true); setError('')
    try { await data.mutate('items.setProject', { itemId, projectId }); close() }
    catch (e) { setError(rpcErrorText(e, '设置工程失败')) }
    finally { setPending(false) }
  }
  return <>
    <button type="button" className="pv-b project-picker" aria-label={`工程：${data.error ? '载入失败' : projectLabel(data.projects, selected)}`} aria-haspopup="dialog" aria-expanded={!!anchor}
      disabled={pending || data.loading || !!data.error} onClick={e => { setAnchor(e.currentTarget); setError('') }}>
      <span>{data.error ? '载入失败' : data.loading ? '载入中…' : projectLabel(data.projects, selected)}</span><Icon name="chevD" size="xs" />
    </button>
    {data.error && <span role="status" className="project-error">工程载入失败<button type="button" onClick={data.retry}>重试</button></span>}
    {error && !anchor && <span role="alert" className="project-error">{error}</span>}
    {/* 详情正文有入场 transform；浮层移到 body，保持视口定位且不触发正文横滚。 */}
    {anchor && createPortal(<Popover anchor={anchor} onClose={close} width={264}>
      <div className="picker-list project-options" role="group" aria-label="选择工程">
        {[{ id: null, name: '未分配' }, ...data.projects.filter(p => p.archivedAtMs === null)].map(p =>
          <button type="button" key={p.id ?? 'none'} data-autofocus={selected === p.id ? true : undefined} aria-pressed={selected === p.id}
            disabled={pending} onClick={() => { void choose(p.id) }}><span>{p.name}</span>{selected === p.id && <span aria-hidden="true">✓</span>}</button>)}
        <button type="button" disabled={pending} onClick={() => { close(); setCreating(true) }}>＋ 新建工程</button>
        {error && <p role="alert" className="project-error">{error}</p>}
      </div>
    </Popover>, document.body)}
    {creating && createPortal(<ProjectNameDialog onClose={() => setCreating(false)} onSaved={p => { void choose(p.id) }} />, document.body)}
  </>
}
