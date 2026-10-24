import { useState } from 'react'
import { Icon } from '../components/icons'
import { ProjectManager } from './ProjectManager'
import { ProjectNameDialog } from './ProjectNameDialog'
import { useProjectsData } from './queries'

export function ProjectSidebar({ active, selectedId, unassignedCount, onSelect }: {
  active: boolean; selectedId: string | null; unassignedCount: number; onSelect: (id: string | null) => void
}) {
  const data = useProjectsData()
  const [creating, setCreating] = useState(false), [managing, setManaging] = useState(false)
  if (!data?.enabled) return null
  const entries = [...data.projects.filter(p => p.archivedAtMs === null).map(p => ({ id: p.id as string | null, name: p.name, count: p.itemCount })),
    { id: null, name: '未分配', count: unassignedCount }]
  return <section className="side-projects" aria-label="工程">
    <div className="side-sec project-section-title"><span>工程</span><button type="button" className="ib" aria-label="新建工程" title="新建工程" onClick={() => setCreating(true)}>＋</button></div>
    {data.error ? <div className="project-error" role="status">工程载入失败<button type="button" onClick={data.retry}>重试</button></div>
      : data.loading ? <div className="side-sec" role="status">载入中…</div> : entries.map(p => <button type="button" key={p.id ?? 'none'} className={`ni${active && selectedId === p.id ? ' on' : ''}`}
        aria-current={active && selectedId === p.id ? 'page' : undefined} title={p.name} onClick={() => onSelect(p.id)}>
        <Icon name="folder" size="s" /><span className="label">{p.name}</span><span className="n num">{p.count}</span>
      </button>)}
    <button type="button" className="ni project-manage-link" onClick={() => setManaging(true)}><Icon name="gear" size="s" /><span className="label">管理工程</span></button>
    {creating && <ProjectNameDialog onClose={() => setCreating(false)} />}
    {managing && <ProjectManager onClose={() => setManaging(false)} />}
  </section>
}
