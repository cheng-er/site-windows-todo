import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CanonicalStatus, CanonicalType, Item, ViewKey } from '../types'
import { closable, TYPE_LABEL } from '../types'
import { BUCKET_ORDER, bucketOf, dateHeading, type Bucket } from '../lib/date'
import { chips, isEmptyFilter, type Filter } from '../lib/filter'
import { motionDuration, motionEasing, prefersReducedMotion } from '../lib/motion'
import { ItemRow } from './ItemRow'
import { BatchBar } from './BatchBar'
import { FilterPopover } from './FilterPopover'
import { Popover } from './Popover'

export const VIEW_TITLE: Record<ViewKey, string> = {
  myday: '我的一天', today: '今天', plan: '计划内', all: '全部',
  SITE_ISSUE: '问题', WORK_TASK: '待办', WORK_NOTE: '记录',
}

/** 在哪个列表建，就建哪个类型；智能列表默认建待办 */
export const composeType = (v: ViewKey): CanonicalType =>
  v === 'SITE_ISSUE' || v === 'WORK_TASK' || v === 'WORK_NOTE' ? v : 'WORK_TASK'

/** 流水账 / 记录页共用：按业务日倒序，同一天一组。 */
function groupByBusinessDate(items: Item[]): [string, Item[]][] {
  const byDate = new Map<string, Item[]>()
  for (const it of [...items].sort((a, b) => b.businessDate.localeCompare(a.businessDate))) {
    const g = byDate.get(it.businessDate) ?? []
    g.push(it)
    byDate.set(it.businessDate, g)
  }
  return [...byDate]
}

type RowPosition = { left: number; top: number }

/** 同一视图内发生分组或顺序变化时，用 FLIP 让留下来的行接住旧位置。 */
function useRowLayoutMotion(
  ref: React.RefObject<HTMLDivElement | null>,
  motionKey: string,
  layoutItems: Item[],
  expanded: boolean,
) {
  const previous = useRef(new Map<string, RowPosition>())
  const previousKey = useRef(motionKey)
  const previousScrollTop = useRef(0)

  useLayoutEffect(() => {
    const container = ref.current
    if (!container) return

    // 大列表保护：超过阈值跳过布局动画，避免 500 条时无条件 getBoundingClientRect 造成长任务
    // 小列表与 133 行待办视图仍保留动画
    const LARGE_THRESHOLD = 200
    if (layoutItems.length > LARGE_THRESHOLD) {
      previous.current = new Map()
      previousKey.current = motionKey
      previousScrollTop.current = container.scrollTop
      return
    }

    const elements = [...container.querySelectorAll<HTMLElement>('[data-item-id]')]
    const next = new Map<string, RowPosition>()
    for (const el of elements) {
      const id = el.dataset['itemId']
      if (!id) continue
      const rect = el.getBoundingClientRect()
      next.set(id, { left: rect.left, top: rect.top })
    }

    const sameContext = previousKey.current === motionKey
      && Math.abs(previousScrollTop.current - container.scrollTop) < 1
    if (sameContext && !prefersReducedMotion()) {
      const duration = motionDuration('--motion-layout', 280)
      const easing = motionEasing('--motion-emphasized', 'cubic-bezier(.25,.8,.3,1)')
      for (const el of elements) {
        const id = el.dataset['itemId']
        const before = id ? previous.current.get(id) : undefined
        const after = id ? next.get(id) : undefined
        if (!before || !after || typeof el.animate !== 'function') continue
        const dx = before.left - after.left
        const dy = before.top - after.top
        if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue

        for (const animation of el.getAnimations()) {
          if (animation.id === 'row-layout') animation.cancel()
        }
        const animation = el.animate(
          [
            { transform: `translate3d(${dx}px, ${dy}px, 0)` },
            { transform: 'translate3d(0, 0, 0)' },
          ],
          { duration, easing },
        )
        animation.id = 'row-layout'
      }
    }

    previous.current = next
    previousKey.current = motionKey
    previousScrollTop.current = container.scrollTop
  }, [expanded, layoutItems, motionKey, ref])
}

const EMPTY_COPY: Record<string, [string, string]> = {
  myday: ['今天还没挑事项', '从别的列表把今天要盯的几件事加进来，明天会自动清空'],
  today: ['今天没有到期的事项', '轻松一天'],
  plan: ['没有设了截止日期的事项', '给待办设个截止，它就会出现在这里'],
  all: ['一条都没有', '在下面输入一行，回车即建'],
  SITE_ISSUE: ['没有问题记录', '在下面输入一行，回车即建'],
  WORK_TASK: ['没有待办', '在下面输入一行，回车即建'],
  WORK_NOTE: ['没有记录', '记录是流水，不参与闭环'],
  search: ['没有命中', '换个词试试'],
  filter: ['没有符合条件的事项', '放宽一点筛选条件试试'],
}

export function ListPane({
  view, title, items, query, filter, tags,
  selectedId, pendingIds, loading,
  selecting, checkedIds,
  onSelect, onToggle, onCreate, onFilter, onSaveFilter,
  onToggleSelecting, onCheck, onCheckAll, onOpenPhoto,
  onBatchStatus, onBatchPriority, onBatchMyDay, onBatchDelete, onBatchSaveTemplate,
  quickAddNonce,
}: {
  view: ViewKey
  title: string
  items: Item[]
  query: string
  filter: Filter
  tags: string[]
  selectedId: string | null
  pendingIds: Set<string>
  loading: boolean
  selecting: boolean
  checkedIds: Set<string>
  onSelect: (id: string) => void
  onToggle: (id: string) => void
  onCreate: (text: string) => void
  onFilter: (f: Filter) => void
  onSaveFilter: (name: string) => void
  onToggleSelecting: () => void
  onCheck: (id: string) => void
  onCheckAll: (ids: string[]) => void
  onOpenPhoto: (item: Item, i: number) => void
  onBatchSaveTemplate: (name: string) => void
  /**
   * 全局快捷键按下的次数。**用计数器而不是布尔**——
   * 布尔要「用完置回 false」，那需要一次额外的往返；
   * 连按两次时第二次还会因为值没变而丢掉。计数器每次都变，effect 每次都跑。
   */
  quickAddNonce: number
  onBatchStatus: (s: CanonicalStatus) => void
  onBatchPriority: (p: 'high' | undefined) => void
  onBatchMyDay: () => void
  onBatchDelete: () => void
}) {
  const [showDone, setShowDone] = useState(false)
  const [draft, setDraft] = useState('')
  const addRef = useRef<HTMLInputElement>(null)
  const rowsRef = useRef<HTMLDivElement>(null)
  const [filterAnchor, setFilterAnchor] = useState<DOMRect | null>(null)

  const searching = query.trim().length > 0
  const filtering = !isEmptyFilter(filter)
  const rowView = searching ? 'search' : filtering ? 'filter' : view
  /* 哪些页按业务日分节，只在这里决定，传给 ItemRow。不要让行自己反推 view。 */
  const dateGrouped = !searching && !filtering && (view === 'all' || view === 'WORK_NOTE')
  useRowLayoutMotion(
    rowsRef,
    `${rowView}|${title}|${dateGrouped ? 'date' : 'bucket'}`,
    items,
    showDone,
  )

  const open = items.filter(i => i.status !== 'DONE' || !closable(i.type))
  const done = items.filter(i => i.status === 'DONE' && closable(i.type))

  const sub = searching
    ? `命中 ${items.length} 条`
    : view === 'WORK_NOTE' ? `${items.length} 条 · 按日期倒序 · 记录不参与闭环`
    : view === 'all' ? `${items.length} 条 · 按业务日倒序`
    : view === 'myday' ? `${open.length} 条 · 次日自动清空`
    : `${open.length} 条未闭环 · 按截止分节`

  const rowOf = (it: Item, group?: Bucket) => (
    <ItemRow
      key={it.id}
      item={it}
      view={rowView}
      group={group}
      dateGrouped={dateGrouped}
      selected={selectedId === it.id}
      pending={pendingIds.has(it.id)}
      selecting={selecting}
      checked={checkedIds.has(it.id)}
      onSelect={onSelect}
      onToggle={onToggle}
      onCheck={onCheck}
      onOpenPhoto={onOpenPhoto}
    />
  )

  let body: React.ReactNode

  if (loading) {
    body = <div className="skeleton" role="status" aria-label="正在载入">
      {Array.from({ length: 6 }, (_, i) => <i key={i} />)}
    </div>
  } else if (items.length === 0) {
    const key = searching ? 'search' : filtering ? 'filter' : view
    const [t, hint] = EMPTY_COPY[key] ?? ['没有内容', '']
    body = <div className="empty-state"><strong>{t}</strong>{hint}</div>
  } else if (dateGrouped) {
    body = <>{groupByBusinessDate(items).map(([d, list]) => (
      <div key={d}>
        <div className="group-head">{dateHeading(d)}</div>
        {list.map(it => rowOf(it))}
      </div>
    ))}</>
  } else if (searching || filtering) {
    body = <>{items.map(it => rowOf(it))}</>
  } else {
    const byBucket = new Map<Bucket, Item[]>()
    for (const it of open) {
      const b = closable(it.type) ? bucketOf(it.dueAt) : '无日期'
      const g = byBucket.get(b) ?? []
      g.push(it); byBucket.set(b, g)
    }
    body = <>
      {BUCKET_ORDER.filter(b => byBucket.has(b)).map(b => (
        <div key={b}>
          <div className={`group-head${b === '已逾期' ? ' overdue' : ''}`}>{b}</div>
          {byBucket.get(b)!.map(it => rowOf(it, b))}
        </div>
      ))}
      {done.length > 0 && (
        <>
          <button className="done-fold" aria-expanded={showDone} onClick={() => setShowDone(v => !v)}>
            <span className="caret">▸</span>已闭环 {done.length}
          </button>
          {showDone && done.map(it => rowOf(it))}
        </>
      )}
    </>
  }

  /* 全局快捷键 `Ctrl+Alt+N`：把光标放进「添加」框。
   *
   * **只在框真的在时才聚焦**——搜索中、多选中没有这个框，
   * 那时 ref 是 null。不判的话是个静默的空操作：快捷键看着没反应，
   * 而用户不知道是因为当前视图没有添加框。所以那种情况下退回到列表视图，
   * 由 App 负责（它拿得到页面状态）。 */
  useEffect(() => {
    if (quickAddNonce > 0) addRef.current?.focus()
  }, [quickAddNonce])

  /* 提示语从 composeType 推导，不手写。
   * 手写会漂——「全部」页写着「添加事项」其实建的是待办，
   * 程环宇 2026-08-27 就是被这一处问住的。推导出来的东西漂不了。 */
  const placeholder = `添加${TYPE_LABEL[composeType(view)]}`

  const submit = () => {
    const t = draft.trim()
    if (!t) return
    onCreate(t)
    setDraft('')
  }

  const checkedCount = checkedIds.size
  const allDone = checkedCount > 0 &&
    items.filter(i => checkedIds.has(i.id)).every(i => i.status === 'DONE')

  return (
    <main className="listpane">
      <div className="listpane-head">
        <div className="listpane-head-top">
          <div>
            <h1>{searching ? `搜索「${query.trim()}」` : title}</h1>
            <div className="sub">{sub}</div>
          </div>
          <div className="head-tools">
            <button className="tool" aria-pressed={filtering}
              onClick={e => setFilterAnchor(e.currentTarget.getBoundingClientRect())}>
              筛选{filtering && <span className="dot-badge" />}
            </button>
            <button className="tool" aria-pressed={selecting} onClick={onToggleSelecting}>
              {selecting ? '退出多选' : '多选'}
            </button>
          </div>
        </div>

        {filtering && (
          <div className="filter-chips">
            {chips(filter).map(c => <span key={c} className="tag-chip">{c}</span>)}
            <button className="linkish" onClick={() => onFilter({})}>清除</button>
          </div>
        )}

        {selecting && (
          <div className="select-all">
            <button className="linkish" onClick={() => onCheckAll(items.map(i => i.id))}>
              全选本页 {items.length} 条
            </button>
          </div>
        )}
      </div>

      <div ref={rowsRef} className="listpane-rows" role="listbox" aria-label={title}>
        {body}
      </div>

      {selecting && checkedCount > 0 && (
        <BatchBar
          count={checkedCount}
          allDone={allDone}
          onStatus={onBatchStatus}
          onPriority={onBatchPriority}
          onMyDay={onBatchMyDay}
          onDelete={onBatchDelete}
          onSaveTemplate={onBatchSaveTemplate}
          onClear={() => onCheckAll([])}
        />
      )}

      {!searching && !selecting && (
        <div className="composer">
          <div className="composer-box">
            <span className="plus" aria-hidden="true">＋</span>
            <input
              ref={addRef}
              value={draft}
              onChange={e => setDraft(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') submit() }}
              placeholder={placeholder}
              aria-label={placeholder}
            />
          </div>
        </div>
      )}

      {filterAnchor && (
        <Popover anchor={filterAnchor} onClose={() => setFilterAnchor(null)} width={300}>
          <FilterPopover
            filter={filter}
            tags={tags}
            onChange={onFilter}
            onSave={name => { onSaveFilter(name); setFilterAnchor(null) }}
            onClear={() => onFilter({})}
          />
        </Popover>
      )}
    </main>
  )
}
