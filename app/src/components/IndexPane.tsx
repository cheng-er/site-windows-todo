import { useState } from 'react'
import type { SavedFilter } from '../lib/filter'
import type { AllView } from '../lib/nav'
import { isComposing } from '../lib/ime'
import { addDays, addMonths, parse, today } from '../lib/date'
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
  /* 「今天」视图随 P1 批次 4 撤除：按天安排归「我的一天」管，这里只剩计划内。 */
  { key: 'plan', label: '计划内', icon: 'cal' },
]

export function AllIndex({
  view, savedId, counts, saved, onView, onSaved, onDeleteSaved,
  canSaveFilter, suggestedName, onSaveFilter, onCollapse, hideIssue = false,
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
    <Frame title="全部事项" onCollapse={onCollapse}>
      {TYPES.filter(t => !(hideIssue && t.key === 'SITE_ISSUE')).map(item)}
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

/* ============================================================
 * 我的一天 · 索引栏
 * ============================================================ */
const WEEK_CH = '日一二三四五六'
const WEEK_HEAD = ['一', '二', '三', '四', '五', '六', '日'] as const

/** 日志行：有安排或记录的一天，摘要先摆那天的记录标题，没有记录才摆安排的待办。 */
export interface JournalEntry { day: string; titles: string[] }

/** 「我的一天」的索引栏：上半月是历，下半是日志。
 *
 *  月历里今天是个实心点（.t），有安排或有记录的日子底下压一条墨点（.r），
 *  正在看的那天描一圈（.on）——三个状态可以同时叠在一天上。
 *  日志只摆最近几天，作用是「昨天干了啥、前天干了啥」一眼回去。 */
export function MydayIndex({ day, marked, journal, onDay, onCollapse }: {
  /** 正在看的那一天 */
  day: string
  /** 有安排或有记录的日期集合（画点用） */
  marked: ReadonlySet<string>
  journal: JournalEntry[]
  onDay: (d: string) => void
  onCollapse: () => void
}) {
  const t = today()
  const [cursor, setCursor] = useState(() => day.slice(0, 7) + '-01')
  /* 点日志跳到别的月份时，月历得跟过去——不然选中的日子在屏幕外。 */
  const [seenDay, setSeenDay] = useState(day)
  if (seenDay !== day) {
    setSeenDay(day)
    setCursor(day.slice(0, 7) + '-01')
  }

  const first = parse(cursor)
  const lead = (first.getDay() + 6) % 7 // 周一起头
  const daysInMonth = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate()
  const cells: string[] = [
    ...Array.from({ length: lead }, (_, i) => addDays(cursor, -(lead - i))),
    ...Array.from({ length: daysInMonth }, (_, i) => addDays(cursor, i)),
  ]
  while (cells.length % 7) cells.push(addDays(cells[cells.length - 1], 1))

  return (
    <nav className="idx" aria-label="我的一天">
      <div className="idx-body">
        <div className="mh">
          <b className="num">{first.getFullYear()} 年 {first.getMonth() + 1} 月</b>
          <span>
            <button type="button" className="chev" onClick={() => setCursor(addMonths(cursor, -1))} aria-label="上个月">
              <Icon name="chevL" size="xs" />
            </button>
            <button type="button" className="chev" onClick={() => setCursor(addMonths(cursor, 1))} aria-label="下个月">
              <Icon name="chev" size="xs" />
            </button>
          </span>
        </div>
        <div className="mg" role="grid" aria-label="选择要看的日子">
          {WEEK_HEAD.map(w => <i key={w} className="w">{w}</i>)}
          {cells.map(d => (
            <button type="button" key={d} role="gridcell"
              className={`d${d.slice(0, 7) !== cursor.slice(0, 7) ? ' o' : ''}${d === t ? ' t' : ''}${marked.has(d) ? ' r' : ''}${d === day ? ' on' : ''}`}
              aria-pressed={d === day}
              title={d === t ? '今天' : marked.has(d) ? '有安排或记录' : undefined}
              onClick={() => onDay(d)}>
              <span className="num">{Number(d.slice(8, 10))}</span>
            </button>
          ))}
        </div>
        <div className="isec">日志</div>
        {journal.map(j => (
          <button type="button" key={j.day}
            className={`je${j.day === day ? ' on' : ''}`}
            aria-pressed={j.day === day}
            onClick={() => onDay(j.day)}>
            <b>{j.day === t
              ? `今天 ${Number(j.day.slice(5, 7))}/${Number(j.day.slice(8, 10))}`
              : `${Number(j.day.slice(5, 7))}/${Number(j.day.slice(8, 10))} 周${WEEK_CH[parse(j.day).getDay()]}`}</b>
            <span>{j.titles.join('；')}</span>
          </button>
        ))}
        <div className="grow" />
      </div>
      <button type="button" className="fold" onClick={onCollapse}>
        <Icon name="layout" size="s" />收起这一栏
      </button>
    </nav>
  )
}

export type SettingsSection = 'general' | 'capture' | 'remind' | 'sync' | 'remote' | 'backup' | 'templates' | 'status' | 'danger'

const SETTINGS_SECTIONS: { key: SettingsSection; label: string; icon: IconName }[] = [
  { key: 'general', label: '常规', icon: 'gear' },
  /* 批次 7：随手记一节（快捷键、默认记到），页面上也排在常规后面 */
  { key: 'capture', label: '随手记', icon: 'pencil' },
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
