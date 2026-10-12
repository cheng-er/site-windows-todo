import { memo } from 'react'
import type { Item, ViewKey } from '../types'
import { closable } from '../types'
import type { Bucket } from '../lib/date'
import { doneWord } from '../lib/item'
import { issueDotLabel, rowTail } from '../lib/row-tail'
import { CompletionButton } from './CompletionButton'
import { Icon, IconCheck } from './icons'
import { PhotoThumb } from './PhotoImage'
import { RowMeta } from './RowMeta'

type RowView = ViewKey | 'search' | 'filter'

/** 修饰键语义：Ctrl/⌘ 切换单条多选；Shift 做锚点区间。由 ListPane 消化。 */
export interface RowMods { ctrl: boolean; shift: boolean }
export interface MenuAt { x: number; y: number }

/** 智能列表里才写类型字——在「问题」列表里每行都写「问题」是噪声 */
const showsTypeTag = (v: RowView) =>
  v === 'myday' || v === 'plan' || v === 'all'
  || v === 'search' || v === 'filter'

/* 事项行（1.4.4 B3）：高 40、圆角 6；悬停 --hover，选中 --selbg。
 * 从左到右：勾选框（多选时换成圆圈，二者不同时出现；记录是同宽空位）→ 标题 → 行尾一段提示灰文字。
 * 问题行在行首外侧多一个 6px 圆点（严重度高赭红），不占标题起点。
 * 「加到今天」和 ⋯ 浮在行尾上，只在悬停、选中、行内有焦点时出现（透明度 + pointer-events，
 * 仍在 DOM 和 Tab 顺序里），出现与否不挪动任何东西。
 * 带照片的行在标题下面多一排缩略图——点缩略图直接开照片查看器。 */
export const ItemRow = memo(function ItemRow({
  item, view, group, dateGrouped = false, selected, pending, selecting, checked,
  focusable, flashed, unanswered = false, actionLabel, onAction, viewDay, aiOrder,
  onSelect, onNavigate, onToggle, onCheck, onCheckRange, onEnterMulti, onMenu, onFocusRow, onOpenPhoto,
}: {
  item: Item
  view: RowView
  group?: Bucket
  viewDay?: string
  /** 分节段首已经有日期时，记录行不再盖日期章。由 ListPane 按分节方式传入，行内不反推 view。 */
  dateGrouped?: boolean
  selected: boolean
  pending: boolean
  selecting: boolean
  checked: boolean
  /** AI 旁注「先做这 N 件」的采纳顺序号（P2 线 D1）：紫色小号码，只标记不改数据 */
  aiOrder?: number
  /** 游走 tabindex：整个列表只有一个 tab 停靠点 */
  focusable: boolean
  /** 通知定位过来的行闪一下——让用户知道「跳过来的就是这条」 */
  flashed?: boolean
  /** 提醒响满次数还没理会（批次 6）——行尾挂琥珀小标，打开这条或点托盘入口才清 */
  unanswered?: boolean
  /** 新记等列表的行内主操作，复用工具按钮并为其预留在流宽度。 */
  actionLabel?: string
  onAction?: (id: string) => void
  onSelect: (id: string) => void
  /** 键盘激活/方向键：幂等选中（再按一次还是选中，不会反手关掉）。
   *  与 onSelect 分开——点击同一行「开关详情」是鼠标语义，键盘不该继承。 */
  onNavigate: (id: string) => void
  onToggle: (id: string) => void
  onCheck: (id: string) => void
  /** Shift 点选：把锚点到本行的区间设为勾选集 */
  onCheckRange: (id: string, additive: boolean) => void
  /** Ctrl/⌘ 点选：进入多选并勾上本行（含当前详情选中项） */
  onEnterMulti: (id: string) => void
  onMenu: (id: string, at: MenuAt) => void
  onFocusRow: (id: string) => void
  onOpenPhoto: (item: Item, index: number) => void
}) {
  const done = item.status === 'DONE'
  const isNote = !closable(item.type)

  const activate = (mods: RowMods) => {
    if (selecting) {
      /* 多选态：Shift 仍按锚点拉区间（Explorer 语义），Ctrl/⌘ 与裸点都是切换单条 */
      if (mods.shift) onCheckRange(item.id, mods.ctrl)
      else onCheck(item.id)
      return
    }
    /* 普通态与多选态同一个优先级：Shift 先判（B4）。
     * Ctrl+Shift = 从锚点拉区间并入现有选中；先判 Ctrl 会把它当成「Ctrl 点一下」，漏掉中间行。 */
    if (mods.shift) { onCheckRange(item.id, mods.ctrl); return }
    if (mods.ctrl) { onEnterMulti(item.id); return }
    onSelect(item.id)
  }
  const click = (e: React.MouseEvent) =>
    activate({ ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey })

  const menuAt = (e: React.MouseEvent | React.KeyboardEvent): MenuAt => {
    if ('clientX' in e && (e.clientX || e.clientY)) return { x: e.clientX, y: e.clientY }
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
    return { x: Math.min(r.right - 12, window.innerWidth - 200), y: r.top + r.height / 2 }
  }

  /** 多选态下左槽换成圆圈（v3 .pk）；否则问题/待办是方形勾选框。
   *  记录没有勾选框：左槽留同宽空位，标题起点与待办对齐（L5）；记录日期挪进行尾文字。 */
  const leftSlot = selecting ? (
    <span className={`row-check pk${checked ? ' on' : ''}`} aria-hidden="true"><IconCheck /></span>
  ) : isNote ? (
    <div className="row-date" aria-hidden="true" />
  ) : (
    <CompletionButton
      done={done}
      follow={item.status === 'FOLLOW_UP'}
      onToggle={() => onToggle(item.id)}
      tabIndex={-1}
      word={doneWord(item.type)}
    />
  )

  /* 行尾文字（lib/row-tail）：步骤 → 时间词 → 类型 → 分类 → 状态 → 其余；只有逾期赭红。
   * 放不下由 RowMeta 从后往前丢、被丢的进 title，和四象限同一个函数。 */
  const segs = rowTail(item, {
    typeTag: showsTypeTag(view),
    viewDay: view === 'myday' ? viewDay : undefined,
    myday: view === 'myday',
    unanswered,
    dateGrouped,
  })
  void group
  const rowSig = JSON.stringify([item.text, item.type, item.status, item.dueAt, item.remindAt, item.myDayDate, viewDay,
    item.severity, item.category, item.steps?.length, item.tags, item.repeat, unanswered, view, actionLabel])

  return (
    <div
      className={`row${done ? ' done' : ''}${pending ? ' pending' : ''}${checked ? ' checked' : ''}${flashed ? ' notice-flash' : ''}`}
      data-item-id={item.id}
      aria-selected={selecting ? checked : selected}
      onClick={click}
      /* Shift+点会顺手选中文字——mousedown 就拦掉，click 里再做区间语义 */
      onMouseDown={e => { if (e.shiftKey) e.preventDefault() }}
      onContextMenu={e => { e.preventDefault(); onMenu(item.id, menuAt(e)) }}
      role="option"
      tabIndex={focusable ? 0 : -1}
      onFocus={() => onFocusRow(item.id)}
      onKeyDown={e => {
        /* **嵌套控件的 Enter/Space 不归行管**——焦点在照片/⋯/勾选框上时，
         * 那个键属于按钮自己的原生 click（它已 stopPropagation）。
         * 行再来一手就是「按按钮顺带选了行」，一次按键两个动作。 */
        if ((e.key === 'Enter' || e.key === ' ') && e.target !== e.currentTarget) return
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          /* 带修饰键或在多选态：走 activate 的区间/多选语义；
             裸键：幂等选中，不会像点击那样把已选行再关掉。 */
          if (selecting || e.ctrlKey || e.metaKey || e.shiftKey)
            activate({ ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey })
          else onNavigate(item.id)
        }
        /* 键盘上的菜单键（ContextMenu / Shift+F10）：和右键同一个入口 */
        if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
          e.preventDefault()
          onMenu(item.id, menuAt(e))
        }
      }}
    >
      <div className="row-line">
        {leftSlot}
        {/* 只给严重度高留红点；中、低的灰点没有区分作用，去掉 */}
        {item.type === 'SITE_ISSUE' && item.severity === 'high' && (
          <span className="idot hi" role="img"
            aria-label={issueDotLabel(item)} title={issueDotLabel(item)} />
        )}
        {aiOrder !== undefined && !done && <span className="aino" title={`AI 建议第 ${aiOrder} 个做`}>{aiOrder}</span>}
        <div className="row-title" title={item.text}>{item.text}</div>
        <RowMeta segs={segs} rowContent={rowSig} />
        {/* 触控板没有右键——⋯ 是同一菜单的可见入口。1.4.4 B3 返工 r1：⋯ 和「加到今天」同一套焦点策略——
            所在行是当前可聚焦行（游走 tabindex）时 tabIndex 0，Tab 到它时 :focus-within 让按钮显出来；
            其余行 -1，Tab 环不会变长。ContextMenu 键 / Shift+F10 仍是菜单的键盘入口。 */}
        {onAction ? (
          <span className="row-acts">
            <button type="button" className="tbb tool" disabled={pending || selecting}
              tabIndex={focusable ? 0 : -1}
              onClick={e => { e.stopPropagation(); onAction(item.id) }}>{actionLabel}</button>
            <button type="button" className="tbb icon" tabIndex={focusable ? 0 : -1}
              aria-label={`${item.text} 的更多操作`} title="更多操作"
              onClick={e => { e.stopPropagation(); onMenu(item.id, menuAt(e)) }}
            ><Icon name="more" size="s" /></button>
          </span>
        ) : (
          <button type="button" className="row-menu" tabIndex={focusable ? 0 : -1}
            aria-label={`${item.text} 的更多操作`} title="更多操作"
            onClick={e => { e.stopPropagation(); onMenu(item.id, menuAt(e)) }}
          ><Icon name="more" size="s" /></button>
        )}
      </div>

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
  )
})
