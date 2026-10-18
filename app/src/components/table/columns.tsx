/* 待办表格的列定义与单元格内容（1.6 · 段 1）
 *
 * 列宽、列序照任务单第 2 条；单元格样式照方向稿的 cell()。
 * 组件只认 key 和这里的 COLUMN 表——第 2 段「我的一天」加列时改这里，不改表格本体。
 */

import type { Item } from '../../types'
import { dayLabel, diffDays, today } from '../../lib/date'
import { repeatLabel } from '../../lib/item'
import { relativeDay, remindText, dueBucketOf } from '../../lib/table-model'
import type { TableColumnKey } from '../../lib/table-prefs'
import { Icon, IconCheck, type IconName } from '../icons'

export interface TableColumnSpec {
  key: TableColumnKey
  label: string
  icon: IconName
  /** 固定宽度；标题、备注不填 */
  width?: number
  flex?: number
  min?: number
  /** 点表头能排序；勾选列不能 */
  sortable?: boolean
}

export const TABLE_COLUMNS: Record<TableColumnKey, TableColumnSpec> = {
  check: { key: 'check', label: '完成', icon: 'check', width: 36 },
  title: { key: 'title', label: '标题', icon: 'text', flex: 1.75, min: 250, sortable: true },
  status: { key: 'status', label: '状态', icon: 'status', width: 96, sortable: true },
  due: { key: 'due', label: '截止', icon: 'due', width: 150, sortable: true },
  plan: { key: 'plan', label: '哪天做', icon: 'sun', width: 116, sortable: true },
  priority: { key: 'priority', label: '优先级', icon: 'flag', width: 78, sortable: true },
  steps: { key: 'steps', label: '步骤', icon: 'multi', width: 90, sortable: true },
  remind: { key: 'remind', label: '提醒', icon: 'bell', width: 112, sortable: true },
  tags: { key: 'tags', label: '标签', icon: 'tag', width: 136, sortable: true },
  domain: { key: 'domain', label: '归属', icon: 'folder', width: 70, sortable: true },
  note: { key: 'note', label: '备注', icon: 'rec', flex: 1, min: 150, sortable: true },
}

/** 「全部事项 → 待办」的列序。归属列由调用方按归属选择追加显示。 */
export const TODO_TABLE_COLUMNS: readonly TableColumnKey[] = [
  'check', 'title', 'status', 'due', 'plan', 'priority', 'steps', 'remind', 'tags', 'domain', 'note',
]

/** 可编辑的格子；已完成的行只留标题和备注。 */
export function isCellEditable(item: Item, key: TableColumnKey): boolean {
  if (item.status === 'DONE') return key === 'title' || key === 'note'
  return key !== 'check'
}

/** 空格子：鼠标悬停时显示浅灰「＋」。 */
export function isCellEmpty(item: Item, key: TableColumnKey): boolean {
  switch (key) {
    case 'due': return !item.dueAt
    case 'plan': return !item.myDayDate
    case 'priority': return item.priority !== 'high'
    case 'steps': return !(item.steps?.length)
    case 'remind': return !item.remindAt
    case 'tags': return item.tags.length === 0
    case 'note': return !(item.note?.trim())
    default: return false
  }
}

const statusText = (item: Item): string =>
  item.status === 'DONE'
    ? (item.type === 'SITE_ISSUE' ? '已闭环' : '已完成')
    : item.status === 'FOLLOW_UP' ? '跟进中' : '未处理'

function dueCell(item: Item): React.ReactNode {
  if (!item.dueAt) return null
  const t = dayLabel(item.dueAt)
  const [date, week] = [t.slice(0, t.indexOf(' ')), t.slice(t.indexOf(' ') + 1)]
  // 已完成的行只显示日期：相对词（今天/明天/逾期）对做完的事没有意义。
  if (item.status === 'DONE') {
    return <span className="it-date num">{date}<span className="it-wd">{week}</span></span>
  }
  const over = dueBucketOf(item.dueAt) === 'over'
  const rel = over ? `逾期 ${diffDays(item.dueAt, today())} 天` : relativeDay(item.dueAt)
  return (
    <>
      <span className={`it-date num${over ? ' over' : item.dueAt === today() ? ' today' : ''}`}>
        {date}<span className="it-wd">{week}</span>
        {rel && <span className="it-rel">{rel}</span>}
      </span>
      {item.repeat && (
        <span className="it-rep" title={`重复：${repeatLabel(item.repeat)}`} aria-label={`重复：${repeatLabel(item.repeat)}`}>
          <Icon name="repeat" size="xs" />
        </span>
      )}
    </>
  )
}

function planCell(item: Item): React.ReactNode {
  if (!item.myDayDate) return null
  const t = dayLabel(item.myDayDate)
  const date = t.slice(0, t.indexOf(' '))
  const week = t.slice(t.indexOf(' ') + 1)
  const rel = relativeDay(item.myDayDate)
  return (
    <span className={`it-date num${item.myDayDate === today() ? ' today' : ''}`}>
      {date}<span className="it-wd">{week}</span>{rel && <span className="it-rel">{rel}</span>}
    </span>
  )
}

function stepsCell(item: Item): React.ReactNode {
  const steps = item.steps ?? []
  if (!steps.length) return null
  const done = steps.filter(s => s.done).length
  return (
    <span className="it-steps num">
      {done}/{steps.length}
      <span className="it-bar" aria-hidden="true"><i style={{ width: `${(done / steps.length) * 100}%` }} /></span>
    </span>
  )
}

function titleCell(
  item: Item, onOpen: () => void, onPhoto: (index: number) => void, unanswered: boolean,
): React.ReactNode {
  return (
    <div className="it-ttl">
      <span className="t" title={item.text}>{item.text}</span>
      {item.photos.length > 0 && (
        <button type="button" className="it-ph" tabIndex={-1}
          title={`${item.photos.length} 张照片`} aria-label={`查看照片，${item.photos.length} 张`}
          onClick={e => { e.stopPropagation(); onPhoto(0) }}>
          <Icon name="photo" size="xs" />{item.photos.length}
        </button>
      )}
      {unanswered && <span className="mark-unans" title="提醒没回应">提醒没回应</span>}
      <button type="button" className="it-open" tabIndex={-1} onClick={e => { e.stopPropagation(); onOpen() }}>
        <Icon name="open" size="xs" />打开
      </button>
    </div>
  )
}

/**
 * 一格的内容。`onOpen` 只在标题列用到（悬停「打开」按钮）。
 * 不做成 memo 组件：单元格是纯函数，整表重渲染时 React 的 diff 已经够快，
 * 500 行以下没有实测收益；多一层 memo 反而让 props 比较成为新的维护面。
 */
export function renderTableCell(
  item: Item, key: TableColumnKey,
  opts: { onOpen: () => void; onPhoto: (index: number) => void; unanswered?: boolean },
): React.ReactNode {
  switch (key) {
    case 'check':
      return (
        <span className={`it-check${item.status === 'DONE' ? ' on' : ''}`} aria-hidden="true">
          {item.status === 'DONE' ? <IconCheck /> : null}
        </span>
      )
    case 'title': return titleCell(item, opts.onOpen, opts.onPhoto, opts.unanswered === true)
    case 'status': return (
      item.status === 'DONE' ? (
        <span className="it-st done"><IconCheck />{statusText(item)}</span>
      ) : (
        <span className={`it-st ${item.status === 'FOLLOW_UP' ? 'follow' : 'open'}`}>
          <i className="dot" aria-hidden="true" />{statusText(item)}
        </span>
      )
    )
    case 'due': return dueCell(item)
    case 'plan': return planCell(item)
    case 'priority':
      return item.priority === 'high'
        ? <span className="it-pri"><Icon name="flagF" size="xs" />高</span>
        : null
    case 'steps': return stepsCell(item)
    case 'remind':
      return item.remindAt
        ? <span className="it-remind num">{remindText(item.remindAt)}</span>
        : null
    case 'tags':
      return item.tags.length
        ? <span className="it-tags">{item.tags.map(tag => <span className="it-tag" key={tag}>{tag}</span>)}</span>
        : null
    case 'domain': return item.domain === 'daily' ? '日常' : '工程'
    case 'note': {
      const first = (item.note ?? '').split(/\r?\n/, 1)[0]?.trim()
      return first ? <span className="it-note" title={item.note ?? ''}>{first}</span> : null
    }
    default: return null
  }
}

/** 表头排序方向符号；没有排序时为空。 */
export const sortArrow = (dir: 1 | -1): string => (dir > 0 ? '↑' : '↓')

/** 单元格无障碍名称：表头列名 + 内容文字。 */
export function cellAriaLabel(item: Item, key: TableColumnKey): string {
  const label = TABLE_COLUMNS[key].label
  switch (key) {
    case 'check': return `${label}：${item.status === 'DONE' ? '已完成' : '未完成'}`
    case 'title': return `${item.text}`
    case 'status': return `${label}：${statusText(item)}`
    case 'due': return `${label}：${item.dueAt ? dayLabel(item.dueAt) : '未设'}`
    case 'plan': return `${label}：${item.myDayDate ? dayLabel(item.myDayDate) : '未安排'}`
    case 'priority': return `${label}：${item.priority === 'high' ? '高' : '普通'}`
    case 'steps': return `${label}：${(item.steps ?? []).filter(s => s.done).length}/${(item.steps ?? []).length}`
    case 'remind': return `${label}：${item.remindAt ? remindText(item.remindAt) : '未设'}`
    case 'tags': return `${label}：${item.tags.join('、') || '无'}`
    case 'domain': return `${label}：${item.domain === 'daily' ? '日常' : '工程'}`
    case 'note': return `${label}：${(item.note ?? '').split(/\r?\n/, 1)[0] ?? ''}`
    default: return label
  }
}
