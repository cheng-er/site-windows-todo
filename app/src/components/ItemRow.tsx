import { memo } from 'react'
import type { Item, ViewKey } from '../types'
import { TYPE_LABEL, SEVERITY_LABEL, closable } from '../types'
import { dueText, type Bucket } from '../lib/date'
import { repeatLabel } from '../lib/item'
import { CompletionButton } from './CompletionButton'
import { IconCheck } from './icons'
import { PhotoThumb } from './PhotoImage'

type RowView = ViewKey | 'search' | 'filter'

/** 智能列表里才显示类型标签——在「问题」列表里每行都写"问题"是噪声 */
const showsTypeTag = (v: RowView) =>
  v === 'myday' || v === 'today' || v === 'plan' || v === 'all'
  || v === 'search' || v === 'filter'

export const ItemRow = memo(function ItemRow({
  item, view, group, dateGrouped = false, selected, pending, selecting, checked,
  onSelect, onToggle, onCheck, onOpenPhoto,
}: {
  item: Item
  view: RowView
  group?: Bucket
  /** 分节段首已经有日期时，记录行不再盖日期章。由 ListPane 按分节方式传入，行内不反推 view。 */
  dateGrouped?: boolean
  selected: boolean
  pending: boolean
  selecting: boolean
  checked: boolean
  onSelect: (id: string) => void
  onToggle: (id: string) => void
  onCheck: (id: string) => void
  onOpenPhoto: (item: Item, index: number) => void
}) {
  const done = item.status === 'DONE'
  const isNote = !closable(item.type)

  const click = () => (selecting ? onCheck(item.id) : onSelect(item.id))

  /** 多选态下左槽换成方框；否则问题/待办是圆圈、记录是日期。
   *  分节页里日期章与段首重复，左槽留空占位（宽度与圆圈一致），不塞别的图标。 */
  const leftSlot = selecting ? (
    <span className={`row-check${checked ? ' on' : ''}`} aria-hidden="true"><IconCheck /></span>
  ) : isNote ? (
    <div className="row-date" aria-hidden={dateGrouped || undefined}>
      {!dateGrouped && <>
        <b>{Number(item.businessDate.slice(8, 10))}</b>
        <i>{Number(item.businessDate.slice(5, 7))}月</i>
      </>}
    </div>
  ) : (
    <CompletionButton
      done={done}
      follow={item.status === 'FOLLOW_UP'}
      onToggle={() => onToggle(item.id)}
      title={done ? '撤销闭环' : item.status === 'FOLLOW_UP' ? '跟进中 · 点击闭环' : '标记完成'}
    />
  )

  const meta: React.ReactNode[] = []
  if (!isNote) {
    const due = done ? null : dueText(item.dueAt, group)
    const openSteps = item.steps?.filter(s => !s.done).length ?? 0
    if (showsTypeTag(view)) meta.push(<span key="ty" className="tag-chip">{TYPE_LABEL[item.type]}</span>)
    if (item.status === 'FOLLOW_UP') meta.push(<span key="st" className="tag-chip follow">跟进中</span>)
    if (done) meta.push(<span key="closed" className="tag-chip">已闭环</span>)
    if (item.type === 'SITE_ISSUE' && item.category) {
      meta.push(
        <span key="cat" style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
          <span className={`sev-dot ${item.severity ?? 'low'}`}
            title={item.severity ? `严重度${SEVERITY_LABEL[item.severity]}` : undefined} />
          {item.category}
        </span>
      )
    }
    if (due) meta.push(<span key="due" className={due.overdue ? 'overdue' : undefined}>{due.text}</span>)
    if (item.steps?.length) meta.push(<span key="stp">{item.steps.length - openSteps}/{item.steps.length} 步骤</span>)
    if (item.repeat) meta.push(<span key="rp">{repeatLabel(item.repeat)}</span>)
    if (item.remindAt) meta.push(<span key="rm">已设提醒</span>)
    if (item.photos.length) meta.push(<span key="ph">{item.photos.length} 张照片</span>)
    if (item.tags.length) meta.push(<span key="tg">{item.tags.map(t => `#${t}`).join(' ')}</span>)
  } else if (showsTypeTag(view)) {
    meta.push(<span key="ty" className="tag-chip">{TYPE_LABEL[item.type]}</span>)
  }

  return (
    <div
      className={`row${done ? ' done' : ''}${pending ? ' pending' : ''}${checked ? ' checked' : ''}`}
      data-item-id={item.id}
      aria-selected={selecting ? checked : selected}
      onClick={click}
      role="option"
      tabIndex={0}
      onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); click() } }}
    >
      {leftSlot}

      <div className="row-body">
        <div className="row-title">{item.text}</div>
        {meta.length > 0 && (
          <div className="row-meta">
            {meta.map((m, i) => (
              <span key={i} style={{ display: 'contents' }}>
                {i > 0 && <span className="sep" />}
                {m}
              </span>
            ))}
          </div>
        )}
        {item.photos.length > 0 && (
          <div className="row-thumbs">
            {item.photos.slice(0, 3).map((refPath, i) => (
              <button key={i} className="thumb photo-thumb-button" aria-label={`查看第 ${i + 1} 张照片`}
                onClick={e => { e.stopPropagation(); onOpenPhoto(item, i) }}>
                <PhotoThumb key={`${item.id}:${refPath}:${i}`} itemId={item.id} refPath={refPath} index={i} alt={`第 ${i + 1} 张照片`} />
              </button>
            ))}
            {item.photos.length > 3 && (
              <button className="thumb-more num" aria-label="查看全部照片"
                onClick={e => { e.stopPropagation(); onOpenPhoto(item, 3) }}>+{item.photos.length - 3}</button>
            )}
          </div>
        )}
      </div>

      {item.priority === 'high' && !done && <div className="row-flag" title="高优先级">⚑</div>}
    </div>
  )
})
