import { typesForSide } from '@core/domain/item-types.ts'
import type { CanonicalStatus, IssueCategory, Priority, Severity } from '../types'
import { ISSUE_CATEGORIES, SEVERITY_LABEL, STATUS_LABEL, TYPE_LABEL } from '../types'
import type { Filter } from '../lib/filter'
import { isEmptyFilter } from '../lib/filter'
import { Icon } from './icons'
import { useProjectsData } from '../projects/queries'

const STATUSES: CanonicalStatus[] = ['OPEN', 'FOLLOW_UP', 'DONE']
const SEVS: Severity[] = ['high', 'mid', 'low']

/** 多选：点一下加进去，再点一下拿出来 */
function toggle<T>(list: T[] | undefined, v: T): T[] | undefined {
  const cur = list ?? []
  const next = cur.includes(v) ? cur.filter(x => x !== v) : [...cur, v]
  return next.length ? next : undefined
}

export function FilterPopover({
  filter, tags, onChange, onClear, hideIssue = false,
}: {
  filter: Filter
  tags: string[]
  onChange: (f: Filter) => void
  onClear: () => void
  /** 日常归属下问题不出现——类型选项和问题专属条件都不摆出来 */
  hideIssue?: boolean
}) {
  const projects = useProjectsData()

  const set = (patch: Partial<Filter>) => onChange({ ...filter, ...patch })
  const seg = (on: boolean) => ({ 'aria-pressed': on })

  return (
    <div className="picker filter-pop">
      <div className="filter-group">
        <div className="filter-label">类型</div>
        <div className="segment">
          {typesForSide(hideIssue ? 'daily' : 'all').map(t => (
            <button key={t} {...seg(!!filter.types?.includes(t))}
              onClick={() => set({ types: toggle(filter.types, t) })}>{TYPE_LABEL[t]}</button>
          ))}
        </div>
      </div>

      <div className="filter-group">
        <div className="filter-label">状态</div>
        <div className="segment">
          {STATUSES.map(s => (
            <button key={s} {...seg(!!filter.statuses?.includes(s))}
              onClick={() => set({ statuses: toggle(filter.statuses, s) })}>{STATUS_LABEL[s]}</button>
          ))}
        </div>
      </div>

      {!hideIssue && (
        <div className="filter-group">
          <div className="filter-label">问题分类</div>
          <div className="segment">
            {ISSUE_CATEGORIES.map(c => (
              <button key={c} {...seg(!!filter.categories?.includes(c))}
                onClick={() => set({ categories: toggle(filter.categories, c as IssueCategory) })}>{c}</button>
            ))}
          </div>
        </div>
      )}

      {!hideIssue && (
        <div className="filter-group">
          <div className="filter-label">严重度</div>
          <div className="segment">
            {SEVS.map(s => (
              <button key={s} {...seg(!!filter.severities?.includes(s))}
                onClick={() => set({ severities: toggle(filter.severities, s) })}>
                {SEVERITY_LABEL[s]}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="filter-group">
        <div className="filter-label">截止日</div>
        <div className="segment">
          {([['has', '有截止日'], ['none', '无截止日'], ['overdue', '已逾期']] as const).map(([k, label]) => (
            <button key={k} {...seg(filter.due === k)}
              onClick={() => set({ due: filter.due === k ? undefined : k })}>{label}</button>
          ))}
        </div>
      </div>

      {/* 高优先级和截止日不是一回事，单独成组（格式塔接近原则：挨在一块底板里就会被读成同一组） */}
      <div className="filter-group">
        <div className="filter-label">优先级</div>
        <div className="segment">
          <button {...seg(filter.priority === 'high')}
            onClick={() => set({ priority: filter.priority === 'high' ? undefined : 'high' as Priority })}><Icon name="flagF" size="xs" />高优先级</button>
        </div>
      </div>

      {tags.length > 0 && (
        <div className="filter-group">
          <div className="filter-label">标签</div>
          <div className="segment">
            {tags.map(t => (
              <button key={t} {...seg(filter.tag === t)}
                onClick={() => set({ tag: filter.tag === t ? undefined : t })}>#{t}</button>
            ))}
          </div>
        </div>
      )}

      {projects?.enabled && <div className="filter-group">
        <label className="filter-label" htmlFor="project-filter">工程</label>
        <select id="project-filter" className="project-filter" aria-label="按工程筛选" disabled={projects.loading || !!projects.error}
          value={filter.projectId === undefined ? '' : filter.projectId === null ? '__unassigned' : filter.projectId}
          onChange={e => set({ projectId: e.target.value === '' ? undefined : e.target.value === '__unassigned' ? null : e.target.value })}>
          <option value="">全部工程</option><option value="__unassigned">未分配</option>
          {projects.projects.map(p => <option key={p.id} value={p.id}>{p.name}{p.archivedAtMs !== null ? '（已归档）' : ''}</option>)}
        </select>
      </div>}
      <div className="picker-foot filter-foot">
        <button className="linkish" onClick={onClear} disabled={isEmptyFilter(filter)}>清除条件</button>
      </div>


    </div>
  )
}
