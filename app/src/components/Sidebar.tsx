import type { ViewKey } from '../types'
import type { SavedFilter } from '../lib/filter'
import {
  IconSun, IconToday, IconPlan, IconAll,
  IconIssue, IconTask, IconNote, IconSearch, IconStats, IconSettings,
} from './icons'

export type Page = 'list' | 'calendar' | 'stats' | 'settings'

type IconCmp = (p: { filled?: boolean }) => React.ReactElement

const SMART: { key: ViewKey; name: string; Icon: IconCmp }[] = [
  { key: 'myday', name: '我的一天', Icon: IconSun },
  { key: 'today', name: '今天', Icon: IconToday },
  { key: 'plan', name: '计划内', Icon: IconPlan },
  { key: 'all', name: '全部', Icon: IconAll },
]

const TYPES: { key: ViewKey; name: string; Icon: IconCmp }[] = [
  { key: 'SITE_ISSUE', name: '问题', Icon: IconIssue },
  { key: 'WORK_TASK', name: '待办', Icon: IconTask },
  { key: 'WORK_NOTE', name: '记录', Icon: IconNote },
]

export function Sidebar({
  view, savedId, page, onView, onSaved, onPage, counts, query, onQuery, saved, onDeleteSaved,
}: {
  view: ViewKey
  savedId: string | null
  page: Page
  onPage: (p: Page) => void
  onView: (v: ViewKey) => void
  onSaved: (id: string) => void
  counts: Record<string, number>
  query: string
  onQuery: (q: string) => void
  saved: SavedFilter[]
  onDeleteSaved: (id: string) => void
}) {
  const item = ({ key, name, Icon }: { key: ViewKey; name: string; Icon: IconCmp }) => {
    const on = page === 'list' && view === key && !savedId
    return (
      <button key={key} className="nav-item" aria-current={on} onClick={() => onView(key)}>
        {/* 选中时切实心 */}
        <span className="ico"><Icon filled={on} /></span>
        <span className="label">{name}</span>
        {counts[key] > 0 && <span className="count num">{counts[key]}</span>}
      </button>
    )
  }

  return (
    <aside className="sidebar">
      <div className="sidebar-brand">工程记录</div>

      <div className="sidebar-search">
        <IconSearch />
        <input
          value={query}
          onChange={e => onQuery(e.target.value)}
          /* Esc：有词先清词（回到当前列表），没词就松开焦点 */
          onKeyDown={e => {
            if (e.key !== 'Escape') return
            e.stopPropagation()
            if (query) onQuery('')
            else e.currentTarget.blur()
          }}
          placeholder="搜索（Ctrl+F）"
          aria-label="搜索事项"
        />
        {query && (
          <button className="clear" onClick={() => onQuery('')} aria-label="清空搜索">✕</button>
        )}
      </div>

      <nav className="sidebar-nav">
        {SMART.map(item)}
        <div className="sidebar-sep" />
        {TYPES.map(item)}

        {saved.length > 0 && (
          <>
            <div className="sidebar-sep" />
            <div className="sidebar-caption">保存的筛选</div>
            {saved.map(f => {
              const on = page === 'list' && savedId === f.id
              return (
                <div key={f.id} className={`nav-item saved${on ? ' on' : ''}`}>
                  <button className="saved-main" aria-current={on} onClick={() => onSaved(f.id)}>
                    <span className="ico" aria-hidden="true">▤</span>
                    <span className="label">{f.name}</span>
                  </button>
                  <button className="saved-del" onClick={() => onDeleteSaved(f.id)}
                    aria-label={`删除清单 ${f.name}`} title="删除这个清单">✕</button>
                </div>
              )
            })}
          </>
        )}
      </nav>

      {/* 次级视图钉在底部：它们不是"事项的一个子集"，跟上面的清单不是一类东西 */}
      <div className="sidebar-foot">
        {([
          { key: 'calendar' as const, name: '日历', Icon: IconPlan },
          { key: 'stats' as const, name: '统计', Icon: IconStats },
          { key: 'settings' as const, name: '设置', Icon: IconSettings },
        ]).map(({ key, name, Icon }) => (
          <button key={key} className="nav-item" aria-current={page === key} onClick={() => onPage(key)}>
            <span className="ico"><Icon filled={page === key} /></span>
            <span className="label">{name}</span>
          </button>
        ))}
      </div>
    </aside>
  )
}
