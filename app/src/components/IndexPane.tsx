import { useState } from 'react'
import { typesForSide } from '@core/domain/item-types.ts'
import { TYPE_OPTION } from '../lib/type-options'
import type { SavedFilter } from '../lib/filter'
import type { AllView } from '../lib/nav'
import { isComposing } from '../lib/ime'
import { Icon, type IconName } from './icons'

/* 侧栏的「本页上下文」段（v4 .side-ctx）：1.4.4 B3 起只有「全部事项」有，
 * 由 Sidebar 包进 .side-ctx 里。我的一天的月历与记录列表撤掉（看别的日子走日历页，
 * 记录在全部事项里按类型筛）。v3 的 nav.idx 外壳、.ih 标题、.fold「收起这一栏」
 * 都随侧栏合并删掉了（§9.2 S1）。 */

function Item({ icon, label, count, on, onClick }: {
  icon: IconName; label: string; count?: number; on: boolean; onClick: () => void
}) {
  return (
    <button type="button" className={`ni${on ? ' on' : ''}`}
      aria-current={on ? 'true' : undefined} onClick={onClick}>
      <Icon name={icon} size="s" />
      <span className="label">{label}</span>
      {count !== undefined && count > 0 && <span className="n num">{count}</span>}
    </button>
  )
}

const BY_DATE: { key: AllView; label: string; icon: IconName }[] = [
  /* 「今天」视图随 P1 批次 4 撤除：按天安排归「我的一天」管，这里只剩有截止。 */
  { key: 'plan', label: '有截止', icon: 'cal' },
]

export function AllIndex({
  view, savedId, counts, saved, onView, onSaved, onDeleteSaved,
  canSaveFilter, suggestedName, onSaveFilter, hideIssue = false,
}: {
  view: AllView
  savedId: string | null
  counts: Record<string, number>
  saved: SavedFilter[]
  onView: (v: AllView) => void
  onSaved: (id: string) => void
  onDeleteSaved: (id: string) => void
  /** 当前有筛选条件才存得了 */
  canSaveFilter: boolean
  suggestedName: string
  onSaveFilter: (name: string) => void
  /** 日常归属下问题不进「全部事项」的类型列表 */
  hideIssue?: boolean
}) {
  const [naming, setNaming] = useState<string | null>(null)
  const item = ({ key, label, icon }: { key: AllView; label: string; icon: IconName }) => (
    <Item key={key} icon={icon} label={label} count={counts[key]}
      on={!savedId && view === key} onClick={() => onView(key)} />
  )
  const commit = () => {
    const t = (naming ?? '').trim()
    if (!t) return
    onSaveFilter(t)
    setNaming(null)
  }

  return (
    <>
      <div className="side-sec">全部事项</div>
      {item({ key: 'all', label: '全部', icon: 'all' })}
      {typesForSide(hideIssue ? 'daily' : 'all').map(type => item({ key: type, ...TYPE_OPTION[type] }))}
      <div className="side-sec">按日期</div>
      {BY_DATE.map(item)}
      <div className="side-sec">清单</div>
      {saved.map(f => {
        const on = savedId === f.id
        return (
          <div key={f.id} className={`ni saved${on ? ' on' : ''}`}>
            <button type="button" className="saved-main" aria-current={on ? 'true' : undefined}
              onClick={() => onSaved(f.id)}>
              <Icon name="flag" size="s" />
              <span className="label">{f.name}</span>
            </button>
            <button type="button" className="saved-del" onClick={() => onDeleteSaved(f.id)}
              aria-label={`删除清单 ${f.name}`} title="删除这个清单">
              <Icon name="x" size="xs" />
            </button>
          </div>
        )
      })}
      {naming === null ? (
        <button type="button" className="ni add" disabled={!canSaveFilter}
          title={canSaveFilter ? undefined : '先用「筛选」挑好条件，再存成清单'}
          onClick={() => setNaming(suggestedName)}>
          <Icon name="plus" size="s" />
          <span className="label">把当前筛选存成清单</span>
        </button>
      ) : (
        <div className="ni naming">
          <Icon name="flag" size="s" />
          <input autoFocus value={naming} aria-label="清单名称"
            onChange={e => setNaming(e.target.value)}
            onBlur={() => setNaming(null)}
            onKeyDown={e => {
              /* 组词中的 Enter 是选字，不是保存 */
              if (e.key === 'Enter' && !isComposing(e)) { e.preventDefault(); commit() }
              /* Esc 只取消命名，不穿透去关详情 */
              if (e.key === 'Escape') { e.stopPropagation(); setNaming(null) }
            }} />
        </div>
      )}
    </>
  )
}
