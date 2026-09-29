import { useState } from 'react'
import type { SavedFilter } from '../lib/filter'
import type { AllView } from '../lib/nav'
import { isComposing } from '../lib/ime'
import { Icon, type IconName } from './icons'

/* 索引栏（v3 .idx）：内容按页面换。本批只有「全部事项」和「设置」两页有索引，
 * 其余页面整列不显示。底部是「收起这一栏」，收起状态记进界面偏好。 */

function Frame({ title, onCollapse, children }: { title: string; onCollapse: () => void; children: React.ReactNode }) {
  return (
    <nav className="idx" aria-label={title}>
      <div className="ih" aria-hidden="true">{title}</div>
      <div className="idx-body">{children}</div>
      <button type="button" className="fold" onClick={onCollapse}>
        <Icon name="layout" size="s" />收起这一栏
      </button>
    </nav>
  )
}

function Item({ icon, label, count, on, onClick, danger }: {
  icon: IconName; label: string; count?: number; on: boolean; onClick: () => void; danger?: boolean
}) {
  return (
    <button type="button" className={`ni${on ? ' on' : ''}${danger ? ' danger' : ''}`}
      aria-current={on ? 'true' : undefined} onClick={onClick}>
      <Icon name={icon} size="s" />
      <span className="label">{label}</span>
      {count !== undefined && count > 0 && <span className="n num">{count}</span>}
    </button>
  )
}

const TYPES: { key: AllView; label: string; icon: IconName }[] = [
  { key: 'all', label: '全部', icon: 'all' },
  { key: 'WORK_TASK', label: '待办', icon: 'check' },
  { key: 'SITE_ISSUE', label: '问题', icon: 'warn' },
  { key: 'WORK_NOTE', label: '记录', icon: 'rec' },
]
const BY_DATE: { key: AllView; label: string; icon: IconName }[] = [
  { key: 'today', label: '今天', icon: 'due' },
  { key: 'plan', label: '计划内', icon: 'cal' },
]

export function AllIndex({
  view, savedId, counts, saved, onView, onSaved, onDeleteSaved,
  canSaveFilter, suggestedName, onSaveFilter, onCollapse,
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
  onCollapse: () => void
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
    <Frame title="全部事项" onCollapse={onCollapse}>
      {TYPES.map(item)}
      <div className="isec">按日期</div>
      {BY_DATE.map(item)}
      <div className="isec">清单</div>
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
    </Frame>
  )
}

export type SettingsSection = 'general' | 'remind' | 'sync' | 'remote' | 'backup' | 'templates' | 'status' | 'danger'

const SETTINGS_SECTIONS: { key: SettingsSection; label: string; icon: IconName }[] = [
  { key: 'general', label: '常规', icon: 'gear' },
  { key: 'remind', label: '提醒与系统', icon: 'bell' },
  { key: 'sync', label: '与手机同步', icon: 'phone' },
  { key: 'remote', label: '用手机浏览器打开', icon: 'wifi' },
  { key: 'backup', label: '备份与导出', icon: 'cloud' },
  { key: 'templates', label: '常用清单', icon: 'all' },
  /* 下面两节任务单的分节表里没列，但现有设置里有、内容要全部保留——
   * 放在最后，照样进索引（见交付说明「待确认」一节） */
  { key: 'status', label: '运行状态', icon: 'folder' },
  { key: 'danger', label: '危险操作', icon: 'warn' },
]

export function SettingsIndex({ current, onPick, onCollapse }: {
  current: SettingsSection
  onPick: (s: SettingsSection) => void
  onCollapse: () => void
}) {
  return (
    <Frame title="设置" onCollapse={onCollapse}>
      {SETTINGS_SECTIONS.map(s => (
        <Item key={s.key} icon={s.icon} label={s.label} on={current === s.key}
          danger={s.key === 'danger'} onClick={() => onPick(s.key)} />
      ))}
    </Frame>
  )
}
