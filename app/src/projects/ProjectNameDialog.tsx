import { useEffect, useRef, useState } from 'react'
import type { Project } from '@core/project-types.ts'
import { pushEscape } from '../lib/esc-stack'
import { rpcErrorText } from '../lib/errors'
import { useModalFocus } from '../lib/modal-focus'
import { useProjectsData } from './queries'

export function ProjectNameDialog({ project, onClose, onSaved }: {
  project?: Project; onClose: () => void; onSaved?: (project: Project) => void
}) {
  const data = useProjectsData()!
  const [name, setName] = useState(project?.name ?? '')
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const ref = useRef<HTMLDivElement>(null), input = useRef<HTMLInputElement>(null)
  useModalFocus(ref, input)
  useEffect(() => pushEscape(onClose), [onClose])
  const title = project ? '改名工程' : '新建工程'
  return <div className="dim" onClick={onClose}>
    <div ref={ref} tabIndex={-1} className="dlg project-dialog" role="dialog" aria-modal="true" aria-label={title} onClick={e => e.stopPropagation()}>
      <form onSubmit={e => {
        e.preventDefault()
        if (pending) return
        setPending(true); setError('')
        void data.mutate<Project>(project ? 'projects.rename' : 'projects.create', { ...(project ? { id: project.id } : {}), name })
          .then(p => { onSaved?.(p); onClose() })
          .catch(e => setError(rpcErrorText(e, '保存工程失败')))
          .finally(() => setPending(false))
      }}>
        <h3>{title}</h3>
        <label className="project-name">工程名称<input ref={input} value={name} onChange={e => setName(e.target.value)} aria-label="工程名称" maxLength={120} /></label>
        {error && <p className="project-error" role="alert">{error}</p>}
        <div className="acts"><button type="button" className="b ghost" onClick={onClose}>取消</button>
          <button type="submit" className="b" disabled={pending || !name.trim()}>{pending ? '保存中…' : '保存'}</button></div>
      </form>
    </div>
  </div>
}
