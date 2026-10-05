import { memo } from 'react'
import type { Item, ViewKey } from '../types'
import { SEVERITY_LABEL, closable } from '../types'
import { dueText, today, type Bucket } from '../lib/date'
import { doneWord, whenChip, repeatLabel } from '../lib/item'
import { CompletionButton } from './CompletionButton'
import { Icon, IconCheck } from './icons'
import { PhotoThumb } from './PhotoImage'
import { RowMeta, type MetaChip } from './RowMeta'

type RowView = ViewKey | 'search' | 'filter'

/** 修饰键语义：Ctrl/⌘ 切换单条多选；Shift 做锚点区间。由 ListPane 消化。 */
export interface RowMods { ctrl: boolean; shift: boolean }
export interface MenuAt { x: number; y: number }

/** 智能列表里才标类型——在「问题」列表里每行都挂个问题图标是噪声 */
const showsTypeTag = (v: RowView) =>
  v === 'myday' || v === 'plan' || v === 'all'
  || v === 'search' || v === 'filter'

/* 事项行（v4）：高 36、圆角 6；悬停 --hover，选中 --selbg。
 * 从左到右：勾选框（多选时换成圆圈，二者不同时出现）→ 类型标记 → 标题 → 重要旗 → 行尾小标 → ⋯。
 * 行尾只放小标；⋯ 只在悬停或行内有焦点时出现，只用键盘也能操作。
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

  /** 多选态下左槽换成圆圈（v3 .pk）；否则问题/待办是方形勾选框、记录是日期。
   *  分节页里日期章与段首重复，左槽留空占位（宽度与勾选框一致），不塞别的图标。 */
  const leftSlot = selecting ? (
    <span className={`row-check pk${checked ? ' on' : ''}`} aria-hidden="true"><IconCheck /></span>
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
      tabIndex={-1}
      word={doneWord(item.type)}
    />
  )

  /* 类型标记：问题是红色警告图标，记录是 rec，待办不标 */
  const glyph = !showsTypeTag(view) ? null
    : item.type === 'SITE_ISSUE' ? <span className="ty p" title="问题" role="img" aria-label="问题"><Icon name="warn" size="s" /></span>
    : item.type === 'WORK_NOTE' ? <span className="ty" title="记录" role="img" aria-label="记录"><Icon name="rec" size="s" /></span>
    : null

  /* 行尾小标（修复单 13-1）：按优先级排——截止日 → 提醒 → 严重度 → 其余。
   * 放不下的由 RowMeta 从后往前收成「+N」，和四象限同一个函数。逾期、今天截止用红，其余中性。 */
  const chips: MetaChip[] = []
  if (!isNote) {
    const due = done ? null : dueText(item.dueAt, group)
    const openSteps = item.steps?.filter(s => !s.done).length ?? 0
    if (due) {
      const earlier = !!item.myDayDate && item.dueAt! < item.myDayDate
      const hot = due.overdue || item.dueAt === today() || earlier
      const automatic = view === 'myday' && !!viewDay && item.myDayDate !== viewDay && item.dueAt! <= viewDay
      chips.push({ key: 'due', cls: `num plain due${hot ? ' red' : ''}${due.overdue ? ' overdue' : ''}`, label: due.text, icon: 'due',
        title: automatic ? '截止到了，自动列进我的一天' : earlier ? `截止早于哪天做 ${item.myDayDate!.slice(5).replace('-', '/')}` : due.text })
    }
    for (const chip of whenChip(item, view === 'myday' ? viewDay : undefined)) chips.push({ ...chip, cls: 'num plain' })
    /* 「提醒没回应」跟在提醒小标后面：没有它的话单看这个标看不出是没回应 */
    if (unanswered) chips.push({ key: 'unans', cls: 'amber', label: '没回应', icon: 'bell' })
    if (item.type === 'SITE_ISSUE' && item.severity) {
      chips.push({ key: 'sev', cls: item.severity === 'high' ? 'red' : undefined, label: `严重 ${SEVERITY_LABEL[item.severity]}` })
    }
    if (item.status === 'FOLLOW_UP') chips.push({ key: 'st', label: '跟进中' })
    /* 叫法（修复单 6-4）：待办说「完成」，问题说「闭环」 */
    if (done) chips.push({ key: 'closed', cls: 'green', label: item.type === 'SITE_ISSUE' ? '已闭环' : '已完成' })
    if (item.type === 'SITE_ISSUE' && item.category) chips.push({ key: 'cat', label: item.category })
    if (item.steps?.length) chips.push({ key: 'stp', cls: 'num', label: `${item.steps.length - openSteps}/${item.steps.length} 步骤` })
    if (item.repeat) chips.push({ key: 'rp', label: repeatLabel(item.repeat), icon: 'repeat' })
    /* 标签拼成一枚，限宽省略；全文放 title */
    if (item.tags.length) {
      const tagText = item.tags.map(t => `#${t}`).join(' ')
      chips.push({ key: 'tg', cls: 'tags plain', label: tagText, title: tagText })
    }
  }
  const rowSig = JSON.stringify([item.text, item.type, item.status, item.priority, item.dueAt, item.remindAt, item.myDayDate, viewDay,
    item.severity, item.category, item.steps?.length, item.tags, item.repeat, unanswered, group, view, actionLabel])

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
        {glyph}
        {aiOrder !== undefined && !done && <span className="aino" title={`AI 建议第 ${aiOrder} 个做`}>{aiOrder}</span>}
        <div className="row-title" title={item.text}>{item.text}</div>
        {item.priority === 'high' && !done && (
          <span className="row-flag" title="高优先级" role="img" aria-label="高优先级"><Icon name="flagF" size="xs" /></span>
        )}
        <RowMeta chips={chips} rowContent={rowSig} />
        {onAction && chips.length === 0 && <span className="grow" aria-hidden="true" />}
        {onAction && <button type="button" className="tbb tool" disabled={pending || selecting}
          tabIndex={focusable ? 0 : -1}
          onClick={e => { e.stopPropagation(); onAction(item.id) }}>{actionLabel}</button>}
        {/* 触控板没有右键——⋯ 是同一菜单的可见入口。tabIndex -1：键盘走 ContextMenu 键，
            不让它变成第二个 tab 停靠点。 */}
        <button
          className={onAction ? 'tbb icon' : 'row-menu'}
          tabIndex={-1}
          aria-label={`${item.text} 的更多操作`}
          title="更多操作"
          onClick={e => { e.stopPropagation(); onMenu(item.id, menuAt(e)) }}
        ><Icon name="more" size="s" /></button>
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
