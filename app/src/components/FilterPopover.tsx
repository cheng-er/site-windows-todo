import { useState } from 'react'
import { typesForSide } from '@core/domain/item-types.ts'
import type { CanonicalStatus, IssueCategory, Priority, Severity } from '../types'
import { ISSUE_CATEGORIES, SEVERITY_LABEL, STATUS_LABEL, TYPE_LABEL } from '../types'
import type { Filter } from '../lib/filter'
import { isEmptyFilter, suggestName } from '../lib/filter'
import { isComposing } from '../lib/ime'
import { Icon } from './icons'

const STATUSES: CanonicalStatus[] = ['OPEN', 'FOLLOW_UP', 'DONE']
const SEVS: Severity[] = ['high', 'mid', 'low']

/** 多选：点一下加进去，再点一下拿出来 */
function toggle<T>(list: T[] | undefined, v: T): T[] | undefined {
  const cur = list ?? []
  const next = cur.includes(v) ? cur.filter(x => x !== v) : [...cur, v]
  return next.length ? next : undefined
}

export function FilterPopover({
  filter, tags, onChange, onSave, onClear, hideIssue = false,
}: {
  filter: Filter
  tags: string[]
  onChange: (f: Filter) => void
  onSave: (name: string) => void
  onClear: () => void
  /** 日常归属下问题不出现——类型选项和问题专属条件都不摆出来 */
  hideIssue?: boolean
}) {
  const [naming, setNaming] = useState(false)
  const [name, setName] = useState('')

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

      <div className="picker-foot filter-foot">
        <button className="linkish" onClick={onClear} disabled={isEmptyFilter(filter)}>清除条件</button>
        {!naming ? (
          <button className="linkish" disabled={isEmptyFilter(filter)}
            onClick={() => { setName(suggestName(filter)); setNaming(true) }}>存为清单</button>
        ) : (
          <span className="save-row">
            <input value={name} onChange={e => setName(e.target.value)} autoFocus
              onKeyDown={e => { if (e.key === 'Enter' && !isComposing(e) && name.trim()) onSave(name.trim()) }}
              aria-label="清单名称" />
            <button className="linkish" disabled={!name.trim()} onClick={() => onSave(name.trim())}>保存</button>
          </span>
        )}
      </div>

      <div className="picker-note">
        保存后显示在左侧栏，仅在这台电脑上可用。
      </div>
    </div>
  )
}
