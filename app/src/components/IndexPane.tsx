import { typesForSide } from '@core/domain/item-types.ts'
import { TYPE_OPTION } from '../lib/type-options'
import type { AllView } from '../lib/nav'
import { Icon, type IconName } from './icons'

/* 全部事项的内置视图；历史保存筛选仍在数据库中，但不提供操作入口。 */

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

export function AllIndex({ view, counts, onView, hideIssue = false }: {
  /** 工程页传 null：索引不高亮任何视图，当前位置只在工程项上。 */
  view: AllView | null
  counts: Record<string, number>
  onView: (v: AllView) => void
  hideIssue?: boolean
}) {
  const item = ({ key, label, icon }: { key: AllView; label: string; icon: IconName }) => (
    <Item key={key} icon={icon} label={label} count={counts[key]}
      on={view === key} onClick={() => onView(key)} />
  )
  return <>
    <div className="side-sec">全部事项</div>
    {item({ key: 'today', label: '今天', icon: 'sun' })}
    {item({ key: 'all', label: '全部事项', icon: 'all' })}
    {typesForSide(hideIssue ? 'daily' : 'all').map(type => item({ key: type, ...TYPE_OPTION[type] }))}
  </>
}
