import { useState } from 'react'
import { Popover } from '../components/Popover'
import { ProjectManager } from './ProjectManager'

export function ProjectPageActions({ projectId }: { projectId: string }) {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null)
  const [managing, setManaging] = useState(false)
  return <>
    <button type="button" className="tbb" aria-label="工程操作" title="工程操作" aria-haspopup="menu" aria-expanded={anchor !== null}
      onClick={e => setAnchor(e.currentTarget)}>⋯</button>
    {anchor && <Popover anchor={anchor} width={180} onClose={() => setAnchor(null)}>
      <div className="picker-list" role="menu" aria-label="工程操作">
        <button type="button" role="menuitem" onClick={() => { setAnchor(null); setManaging(true) }}>改名 / 归档</button>
      </div>
    </Popover>}
    {managing && <ProjectManager selectedId={projectId} onClose={() => setManaging(false)} />}
  </>
}
