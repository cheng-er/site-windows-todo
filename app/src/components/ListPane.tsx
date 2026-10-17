import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CanonicalStatus, Item, ViewKey } from '../types'
import { closable, TYPE_LABEL } from '../types'
import { BUCKET_ORDER, bucketOf, dateHeading, today, type Bucket } from '../lib/date'
import { businessDateTimeParts } from '@core/domain/date.ts'
import { chipEntries, withoutChip, isEmptyFilter, type ChipKey, type Filter } from '../lib/filter'
import { motionDuration, motionEasing, prefersReducedMotion } from '../lib/motion'
import { perfMeasure } from '../lib/perf'
import { isComposing } from '../lib/ime'
import { dayTitle } from '../lib/nav'
import { composeType } from '../lib/list-view'
import { revealFocusRing } from '../lib/focus-ring'
import { pageRowIndex } from '../lib/page-navigation'
import { ItemRow, type MenuAt } from './ItemRow'
import { BatchBar } from './BatchBar'
import { FilterPopover } from './FilterPopover'
import { Popover } from './Popover'
import { TbSlot } from './TbSlot'
import { EmptyState } from './EmptyState'
import { Icon, IconCheck } from './icons'

/** 列表出现在哪一页：页头长得不一样，列表本身是同一套。
 *  · myday：眉题「归属 · 第 N 周」、标题是那天日期、导语、便签、要做/做完了/记录
 *  · all：全部事项页——标题、筛选行、多选
 *  · find：搜索页的结果——搜索框在页面上，这里只有结果摘要和结果 */
export type ListVariant = 'myday' | 'all' | 'find'

/** 「我的一天」一页要的页面数据。行列表本身在 items 里（排好序的「要做」），
 *  这里是它周围的东西：便签、做完了、记录，以及看别的日子时的回到今天。 */
export interface MydayProps {
  /** 正在看的那一天 */
  day: string
  /** day === 今天 */
  isToday: boolean
  /** 规则生成的导语；只在看今天时非空 */
  lede: React.ReactNode | null
  /** 首次使用（全库没有任何事项，含已完成和所有归属）：空态换新手文案，
   *  「开始使用」卡片由 App 传进 onboard，渲染在添加框上方。 */
  firstUse?: boolean
  /** 「开始使用」提示卡节点；非首次使用时 App 传 null */
  onboard?: React.ReactNode
  /** 安排日早于这一天、还没做完的 */
  carried: Item[]
  onCarryAll: () => void
  onCarry?: (id: string) => void
  /** 创建于这一天、未闭环且未安排的问题和待办（按创建时间排） */
  newItems: Item[]
  onAddNew: (ids: string[]) => void
  /** 安排日是这一天、已做完的（一行删除线） */
  doneList: Item[]
  /** 这一天的记录（按创建时间排） */
  logs: Item[]
  /** AI 旁注的折叠形态（P2 线 D1）：窗口放不下右栏时由 App 传进来，
   *  渲染在页头导语下面；右栏放得下 / 没配 AI 时为 null。 */
  aiNote?: React.ReactNode
  /** 「取消 1 2 3 标记」入口（返工 r1 / M-4）：有号码时才传；点了清掉采纳顺序。 */
  aiOrderCount?: number
  onClearAiOrder?: () => void
}

/** 载入失败（1.4.4 B3 · I1）：items.list 返回错误、手里也没有旧数据时由 App 传入。
 *  与空库分开——不说「还没有事项」、不出「开始使用」卡。 */
export interface LoadError {
  /** 原因（提示灰一行）；有错误码时已拼进去 */
  reason: string
  onRetry: () => void
  retrying: boolean
}

/** 「今天新记」默认露几条，其余收在「展开其余」后面 */
export const NEW_PEEK = 4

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
  ref: React.RefObject<HTMLElement | null>,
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

    const finishTiming = perfMeasure('listPane.layout')
    const elements = [...container.querySelectorAll<HTMLElement>('[data-item-id]')]
    const next = new Map<string, RowPosition>()
    for (const el of elements) {
      const id = el.dataset['itemId']
      if (!id) continue
      perfMeasure('listPane.rect')?.()
      const rect = el.getBoundingClientRect()
      next.set(id, { left: rect.left, top: rect.top })
    }

    const sameContext = previousKey.current === motionKey
      && Math.abs(previousScrollTop.current - container.scrollTop) < 1
    if (sameContext && !prefersReducedMotion()) {
      const duration = motionDuration('--motion-layout', 240)
      const easing = motionEasing('--motion-standard', 'cubic-bezier(.2,0,0,1)')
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
    finishTiming?.()
  }, [expanded, layoutItems, motionKey, ref])
}

const EMPTY_COPY: Record<string, [string, string]> = {
  myday: ['这一天没有安排', '可在「日历」里点日期，切换要看的日子。'],
  plan: ['没有设截止日的事项', '给待办或问题设截止日后，会显示在这里。'],
  all: ['还没有事项', '在下面输入一行，按回车添加。'],
  SITE_ISSUE: ['没有问题', '在下面输入一行，按回车添加。'],
  WORK_TASK: ['没有待办', '在下面输入一行，按回车添加。'],
  WORK_NOTE: ['没有记录', '记录用来留存经过，不需要完成。'],
  search: ['没有找到', '试试其他关键字，或打开「包括已完成」。'],
  filter: ['没有符合条件的事项', '可以放宽筛选条件。'],
}

export function ListPane({
  variant: variantProp, view, title, items, query, filter, editorFilter = filter, tags,
  selectedId, pendingIds, loading,
  selecting, checkedIds, flashId,
  onSelect, onNavigate, onToggle, onCreate, onFilter, onSaveFilter,
  onToggleSelecting, onSetSelecting, onCheck, onCheckAll, onOpenPhoto, onMenu,
  onBatchStatus, onBatchPriority, onBatchMyDay, onBatchDelete, onBatchSaveTemplate,
  quickAddNonce, myday, hideIssue = false, unansweredIds, aiOrder, domainEmpty, loadError = null,
}: {
  /** 不传就按 query / view 推：有搜索词是搜索结果，我的一天是我的一天，其余是全部事项 */
  variant?: ListVariant
  view: ViewKey
  title: string
  items: Item[]
  query: string
  filter: Filter
  /** 编辑保留原条件，避免改其他字段时丢掉当前归属隐藏的类型。 */
  editorFilter?: Filter
  tags: string[]
  /** myday 形态的页面数据（见 MydayProps）；别的形态不传 */
  myday?: MydayProps
  /** 日常归属下问题不出现——筛选面板里隐藏问题相关条件 */
  hideIssue?: boolean
  /** 全库有事项、当前归属没有（5.1「当前归属为空」）：空态换成这句 + 切换入口 */
  domainEmpty?: { text: string; action: string; onSwitch: () => void } | null
  /** 载入失败：列表区换成出错态（见 LoadError） */
  loadError?: LoadError | null
  selectedId: string | null
  pendingIds: Set<string>
  loading: boolean
  selecting: boolean
  checkedIds: Set<string>
  /** 通知定位来的那条，行上闪一下提示「跳的就是它」 */
  flashId?: string | null
  /** 「提醒没回应」标记集（批次 6）。App 拉一次透下来，行上挂琥珀小标。 */
  unansweredIds?: Set<string>
  /** AI 旁注采纳的顺序号（P2 线 D1）：id → 1/2/3，行上画紫色小号码 */
  aiOrder?: ReadonlyMap<string, number>
  onSelect: (id: string) => void
  /** 键盘路径的幂等选中：方向键/Enter/Space 不会把已选行反手关掉 */
  onNavigate: (id: string) => void
  onToggle: (id: string) => void
  onCreate: (text: string) => void
  onFilter: (f: Filter) => void
  onSaveFilter: (name: string) => void
  onToggleSelecting: () => void
  /** 键盘/修饰键路径显式进出多选，语义比 toggle 可靠 */
  onSetSelecting: (v: boolean) => void
  onCheck: (id: string) => void
  onCheckAll: (ids: string[]) => void
  onOpenPhoto: (item: Item, i: number) => void
  /** 行上右键 / ⋯ / ContextMenu 键 */
  onMenu: (id: string, at: MenuAt) => void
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
  const rowsRef = useRef<HTMLElement>(null)
  const setRowsRef = useCallback((node: HTMLElement | null) => { rowsRef.current = node }, [])
  const [filterAnchor, setFilterAnchor] = useState<HTMLButtonElement | null>(null)

  const searching = query.trim().length > 0
  const filtering = !isEmptyFilter(filter)
  const variant: ListVariant = variantProp ?? (searching ? 'find' : view === 'myday' ? 'myday' : 'all')
  const rowView = searching ? 'search' : filtering ? 'filter' : view
  /* 哪些页按业务日分节，只在这里决定，传给 ItemRow。不要让行自己反推 view。 */
  const dateGrouped = !searching && !filtering && (view === 'all' || view === 'WORK_NOTE')
  const newItems = myday?.newItems
  const onAddNew = myday?.onAddNew
  const addNewRow = useCallback((id: string) => onAddNew?.([id]), [onAddNew])
  /* 「今天新记」排在「要做」后面（1.4.4 B3 · L2），默认只露 NEW_PEEK 条。
   * 选中 / 通知定位到收起部分的那条时自动露出全部，免得选中的行看不见。 */
  const [newOpen, setNewOpen] = useState(false)
  /* 「之前安排、还没做完的」默认收成一行，点开再看全部 */
  const [carryOpen, setCarryOpen] = useState(false)
  const newShowAll = newOpen || !!newItems?.slice(NEW_PEEK).some(it => it.id === selectedId || it.id === flashId)
  const shownNew = useMemo(() => !newItems ? [] : newShowAll ? newItems : newItems.slice(0, NEW_PEEK), [newItems, newShowAll])
  const mydayRows = useMemo(() => variant === 'myday' && !loading && shownNew.length
    ? [...items, ...shownNew] : items, [variant, loading, shownNew, items])
  useRowLayoutMotion(
    rowsRef,
    `${rowView}|${title}|${dateGrouped ? 'date' : 'bucket'}`,
    mydayRows,
    showDone,
  )

  const [open, done] = useMemo(() => {
    const open: Item[] = [], done: Item[] = []
    for (const item of items) (item.status === 'DONE' && closable(item.type) ? done : open).push(item)
    return [open, done] as const
  }, [items])
  const dateGroups = useMemo(() => dateGrouped ? groupByBusinessDate(items) : [], [dateGrouped, items])
  const t = today()
  const byBucket = useMemo(() => {
    const groups = new Map<Bucket, Item[]>()
    if (variant === 'myday' || dateGrouped || searching || filtering) return groups
    for (const it of open) {
      const b = closable(it.type) ? bucketOf(it.dueAt, t) : '无日期'
      const group = groups.get(b) ?? []
      group.push(it); groups.set(b, group)
    }
    return groups
  }, [open, variant, dateGrouped, searching, filtering, t])

  /* ── 渲染顺序的单一事实来源 ─────────────────────────────
   * 键盘导航、Shift 区间、游走 tabindex 都拿它当「屏幕上第几行」。
   * 必须和下面 body 的分支产出同一个顺序——两种分节方式各算各的会漂移。 */
  const flatItems: Item[] = useMemo(() => {
    if (loading) return []
    if (variant === 'myday') return mydayRows
    if (items.length === 0) return []
    if (dateGrouped) return dateGroups.flatMap(([, l]) => l)
    if (searching || filtering) return items
    const flat = BUCKET_ORDER.filter(b => byBucket.has(b)).flatMap(b => byBucket.get(b)!)
    /* 只剩已完成时 done 不折叠、直接成列——顺序事实要和 body 一致 */
    return showDone || flat.length === 0 ? [...flat, ...done] : flat
  }, [loading, items, mydayRows, variant, dateGrouped, dateGroups, searching, filtering, byBucket, showDone, done])
  const flatIds = useMemo(() => flatItems.map(i => i.id), [flatItems])

  /* ── 游走 tabindex 与区间锚点 ───────────────────────────
   * 整个列表只有一个 tab 停靠点：上次聚焦的行 → 选中行 → 第一行。 */
  const [focusId, setFocusId] = useState<string | null>(null)
  const anchorId = useRef<string | null>(null)
  const focusableId =
    (focusId && flatIds.includes(focusId) ? focusId : null)
    ?? (selectedId && flatIds.includes(selectedId) ? selectedId : null)
    ?? flatIds[0]
    ?? null

  /* props/状态要进稳定回调——ItemRow 是 memo 的，回调每次新建等于白 memo。
   * 用 ref 读最新值，回调本体用 useCallback([]) 钉死。
   * ref 的更新放 layout effect：事件不可能在提交之前派发，事件时刻读到的
   * 一定是最新值，而且这样不会在渲染期写 ref（React Compiler 会拦）。 */
  const flatIdsRef = useRef<string[]>(flatIds)
  const checkedRef = useRef(checkedIds)
  const selectingRef = useRef(selecting)
  const selectedIdRef = useRef(selectedId)
  useLayoutEffect(() => {
    flatIdsRef.current = flatIds
    checkedRef.current = checkedIds
    selectingRef.current = selecting
    selectedIdRef.current = selectedId
  })

  const focusRowById = useCallback((id: string) => {
    setFocusId(id)
    const el = rowsRef.current?.querySelector<HTMLElement>(`[data-item-id="${CSS.escape(id)}"]`)
    el?.focus()
    el?.scrollIntoView({ block: 'nearest' })
  }, [])

  const handleRowSelect = useCallback((id: string) => {
    anchorId.current = id
    onSelect(id)
  }, [onSelect])

  const handleRowCheck = useCallback((id: string) => {
    anchorId.current = id
    onCheck(id)
  }, [onCheck])

  /* Shift+点/Shift+方向：从锚点到目标的连续区间。
   * additive（Ctrl+Shift）= 并进现有勾选集，否则替换（Explorer 语义）。 */
  const handleCheckRange = useCallback((id: string, additive: boolean) => {
    const ids = flatIdsRef.current
    const b = ids.indexOf(id)
    if (b < 0) return
    /* 锚点只认两个来源：刚才点过的行 → 详情当前选中的行。
     * **没有锚点不许造**（旧的 `?? ids[0]` 会把 Shift 第一下变成
     * 「从第一行拉过来」——那是凭空选一段，不是用户的意思）。 */
    const anchor = anchorId.current ?? selectedIdRef.current
    const a = anchor ? ids.indexOf(anchor) : -1
    const lo = a >= 0 && a <= b ? a : b
    const hi = a > b ? a : b
    /* 从普通态直接 Ctrl+Shift：「现有选中」是详情里选着的那一条（和 Ctrl 点一致） */
    const kept = additive
      ? [...checkedRef.current, ...(!selectingRef.current && selectedIdRef.current ? [selectedIdRef.current] : [])]
      : []
    onSetSelecting(true)
    const range = ids.slice(lo, hi + 1)
    onCheckAll(additive ? [...new Set([...kept, ...range])] : range)
  }, [onSetSelecting, onCheckAll])

  /* Ctrl/⌘+点：进入多选并勾上这条。当前详情选中项一并进集合——
   * 和文件管理器一致：Ctrl 点的是「加到选集」，不是「换选」。 */
  const handleEnterMulti = useCallback((id: string) => {
    onSetSelecting(true)
    const next = new Set(checkedRef.current)
    const sel = selectedIdRef.current
    if (sel) next.add(sel)
    next.add(id)
    onCheckAll([...next])
    anchorId.current = id
  }, [onSetSelecting, onCheckAll])

  const handleFocusRow = useCallback((id: string) => setFocusId(id), [])

  /* 行内键盘导航挂在容器上（事件委托）：
   * 焦点在行上、在行内的圆圈/缩略图按钮上都算数。
   * 输入框不在这个容器里，天然不会误伤打字。 */
  const onRowsKeyDown = (e: React.KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return
    const ids = flatIdsRef.current
    if (ids.length === 0) return
    const row = (e.target as HTMLElement).closest<HTMLElement>('[data-item-id]')
    /* 我的两节共用事件委托；页头、输入框等控件保留自己的方向键。 */
    if (!row && e.target !== rowsRef.current && !(e.target as HTMLElement).classList.contains('listpane-rows')) return
    const curId = row?.dataset['itemId'] ?? null
    const cur = curId ? ids.indexOf(curId) : -1
    const pageTarget = (direction: 1 | -1) => pageRowIndex(
      [...rowsRef.current!.querySelectorAll<HTMLElement>('[data-item-id]')],
      cur < 0 ? 0 : cur,
      direction,
    )

    const go = (idx: number, shift: boolean) => {
      const ni = Math.max(0, Math.min(ids.length - 1, idx))
      const nid = ids[ni]
      if (!nid) return
      if (shift) {
        /* Shift+方向：扩选区间但锚点不动——下一次 Shift 仍从同一个锚点拉 */
        handleCheckRange(nid, false)
        focusRowById(nid)
        return
      }
      anchorId.current = nid
      focusRowById(nid)
      /* 普通态：选中跟着焦点走（详情随行切换）；多选态：只移焦点，勾选不动。
       * 走 onNavigate 不走 onSelect——键盘在边界上停住再按一次必须幂等，
       * 不能触发「点同一行=关详情」的鼠标语义。 */
      if (!selectingRef.current) onNavigate(nid)
    }

    switch (e.key) {
      case 'ArrowDown': e.preventDefault(); go(cur < 0 ? 0 : cur + 1, e.shiftKey); break
      case 'ArrowUp': e.preventDefault(); go(cur < 0 ? 0 : cur - 1, e.shiftKey); break
      case 'Home': e.preventDefault(); go(0, e.shiftKey); break
      case 'End': e.preventDefault(); go(ids.length - 1, e.shiftKey); break
      case 'PageDown': e.preventDefault(); go(pageTarget(1), e.shiftKey); break
      case 'PageUp': e.preventDefault(); go(pageTarget(-1), e.shiftKey); break
    }
  }

  /* 全部事项页的副标题（v4 S2：搬去标题栏带）。**不带归属前缀**（opt S5：
   * 侧栏顶部的归属切换每页都看得见）；「全部事项」四个字是标题本身，
   * 副标题里再写一遍就是重复——剥掉前缀只留分组说明。 */
  const subBase = view === 'WORK_NOTE' ? '按日期倒序 · 记录不需要完成'
    : view === 'all' ? '按日期倒序'
    : '按截止日分组'
  const countText = view === 'WORK_NOTE' || view === 'all'
    ? `${items.length} 条`
    : `${open.length} 条${view === 'SITE_ISSUE' ? '未闭环' : '未完成'}`
  const doneFoldText = view === 'SITE_ISSUE' ? `已闭环 ${done.length}` : `已完成 ${done.length}`

  const rowOf = (it: Item, group?: Bucket, newEntry = false) => (
    <ItemRow
      key={it.id}
      item={it}
      view={rowView}
      group={group}
      viewDay={myday?.day}
      dateGrouped={dateGrouped}
      selected={selectedId === it.id}
      pending={pendingIds.has(it.id)}
      selecting={selecting}
      checked={checkedIds.has(it.id)}
      focusable={focusableId === it.id}
      flashed={flashId === it.id}
      unanswered={unansweredIds?.has(it.id) ?? false}
      aiOrder={aiOrder?.get(it.id)}
      onSelect={handleRowSelect}
      onNavigate={onNavigate}
      onToggle={onToggle}
      onCheck={handleRowCheck}
      onCheckRange={handleCheckRange}
      onEnterMulti={handleEnterMulti}
      onMenu={onMenu}
      onFocusRow={handleFocusRow}
      onOpenPhoto={onOpenPhoto}
      actionLabel={newEntry ? (myday?.isToday ? '加到今天' : '加到这天') : undefined}
      onAction={newEntry ? addNewRow : undefined}
    />
  )

  let body: React.ReactNode

  if (loading) {
    body = <div className="skeleton" role="status" aria-label="正在载入">
      {Array.from({ length: 6 }, (_, i) => <i key={i} />)}
    </div>
  } else if (loadError && items.length === 0) {
    body = <EmptyState tone="error" title="没能载入事项" hint={loadError.reason}
      action={{ label: loadError.retrying ? '正在重试…' : '重试', onClick: loadError.onRetry, disabled: loadError.retrying }} />
  } else if (items.length === 0) {
    const key = searching ? 'search' : filtering ? 'filter' : view
    const [t, hint] = EMPTY_COPY[key] ?? ['没有内容', '']
    let emptyTitle: React.ReactNode = searching && query.trim() ? `没有找到「${query.trim()}」` : t
    let emptyHint: React.ReactNode = hint
    /* 归属空的判定最优先：全库有东西、这一边没有——别说「没有事项」，
     * 东西在另一边，给个切过去的入口。 */
    if (!searching && !filtering && domainEmpty) {
      emptyTitle = domainEmpty.text
      emptyHint = ''
    } else if (variant === 'myday' && myday && !filtering) {
      /* 我的一天的空态按 5.2 细分：首次使用 / 今天没安排 / 今天都做完了 / 别的日子。
       * 新记小节有自己的列表，空标题只在「要做」那块说。 */
      if (myday.firstUse) [emptyTitle, emptyHint] = EMPTY_COPY['all']!
      else if (myday.newItems.length > 0) [emptyTitle, emptyHint] = ['还没有安排到这一天的事项', '']
      else if (myday.isToday && myday.doneList.length > 0) [emptyTitle, emptyHint] = ['今天的事都做完了', '']
      else if (myday.isToday) [emptyTitle, emptyHint] = ['今天还没有安排', '可以从「全部事项」加到今天，或直接在下面添加。']
    }
    body = <EmptyState title={emptyTitle} hint={emptyHint}
      action={domainEmpty && !searching && !filtering ? { label: domainEmpty.action, onClick: domainEmpty.onSwitch }
        : filtering ? { label: '清除条件', onClick: () => onFilter({}) } : null} />
  } else if (variant === 'myday') {
    /* items 已经是排好序的「要做」——四象限序在 App 侧做完，这里原样摆。
     * 便签/做完了/记录都在主区、不进这个滚动区（纸页整页滚）。 */
    body = <>{items.map(it => rowOf(it))}</>
  } else if (dateGrouped) {
    body = <>
      {/* 只剩已完成：和桶分组一样明说为什么没有未完成行（定稿 5.x「列表只剩已完成」） */}
      {open.length === 0 && done.length > 0 && (
        <EmptyState className="es-inline" title="没有未完成的事项" hint="已完成的在下方。" />
      )}
      {dateGroups.map(([d, list]) => (
        <div key={d}>
          <div className="group-head">{dateHeading(d)}</div>
          {list.map(it => rowOf(it))}
        </div>
      ))}
    </>
  } else if (searching || filtering) {
    body = <>{items.map(it => rowOf(it))}</>
  } else {
    body = <>
      {BUCKET_ORDER.filter(b => byBucket.has(b)).map(b => (
        <div key={b}>
          <div className={`group-head${b === '已逾期' ? ' overdue' : ''}`}>{b}</div>
          {byBucket.get(b)!.map(it => rowOf(it, b))}
        </div>
      ))}
      {/* 列表只剩已完成：明说上面为什么没有行，已完成的直接在下面摆开（不折叠） */}
      {open.length === 0 && done.length > 0 && (
        <EmptyState className="es-inline" title="没有未完成的事项" hint="已完成的在下方。" />
      )}
      {done.length > 0 && (open.length === 0 ? done.map(it => rowOf(it)) : (
        <>
          <button className="done-fold" aria-expanded={showDone} onClick={() => setShowDone(v => !v)}>
            <span className="caret"><Icon name="chev" size="xs" /></span>{doneFoldText}
          </button>
          {showDone && done.map(it => rowOf(it))}
        </>
      ))}
    </>
  }

  /* 全局快捷键 `Ctrl+Alt+N`：把光标放进「添加」框。
   *
   * **只在框真的在时才聚焦**——搜索中、多选中没有这个框，
   * 那时 ref 是 null。App 收到快捷键会先清搜索/退多选，但 query 走
   * deferredQuery、晚一帧才变——nonce 变化的这一帧 searching 可能还是
   * true。把 searching 放进依赖：框随下一次渲染出现时补一次聚焦，
   * 否则快捷键就是一次静默的空操作。 */
  useEffect(() => {
    if (quickAddNonce > 0 && !searching && !selecting) {
      addRef.current?.focus()
      revealFocusRing(addRef.current)
    }
  }, [quickAddNonce, searching, selecting])

  /* 提示语从 composeType 推导，不手写。
   * 手写会漂——「全部」页写着「添加事项」其实建的是待办，
   * 程环宇 2026-08-27 就是被这一处问住的。推导出来的东西漂不了。 */
  const placeholder = `添加${TYPE_LABEL[composeType(view, hideIssue ? 'daily' : 'all')]}`

  const submit = () => {
    const t = draft.trim()
    if (!t) return
    onCreate(t)
    setDraft('')
  }

  const checkedCount = checkedIds.size
  const checkedItems = mydayRows.filter(i => checkedIds.has(i.id))
  const checkedTasks = checkedItems.filter(i => closable(i.type))
  const allDone = checkedTasks.length > 0 && checkedTasks.every(i => i.status === 'DONE')
  const checkedKinds = {
    task: checkedItems.filter(i => i.type === 'WORK_TASK').length,
    issue: checkedItems.filter(i => i.type === 'SITE_ISSUE').length,
  }

  const filterButtonRef = useRef<HTMLButtonElement>(null)
  const filterChipsRef = useRef<HTMLDivElement>(null)
  const openFilter = (e: React.MouseEvent<HTMLButtonElement>) =>
    setFilterAnchor(e.currentTarget)

  /* v4 S2：页头按钮统一 `.tbb tool`（图标 + 字）；`tool` 类名保留（现有逻辑按它找按钮） */
  const multiBtn = (
    <button type="button" className="tbb tool" aria-pressed={selecting}
      onClick={onToggleSelecting}>
      <Icon name="multi" size="s" />{selecting ? '退出多选' : '多选'}
    </button>
  )

  /* 筛选条件的人话 + 清除。我的一天放在小节下面；全部事项并进筛选行 */
  const clearBtn = <button type="button" className="linkish" onClick={() => onFilter({})}>清除</button>
  const entries = chipEntries(filter)
  const removable = !isEmptyFilter(editorFilter)
  const removeCondition = (key: ChipKey) => {
    const index = entries.findIndex(entry => entry.key === key)
    onFilter(withoutChip(editorFilter, key))
    requestAnimationFrame(() => {
      const buttons = filterChipsRef.current?.querySelectorAll<HTMLButtonElement>('.fb .x')
      if (buttons?.length) buttons[Math.min(index, buttons.length - 1)]?.focus()
      else filterButtonRef.current?.focus()
    })
  }
  const filterChips = entries.map(c => <span key={c.key} className="fb">{c.label}
    {removable && <button type="button" className="x" aria-label={`去掉条件：${c.label}`}
      title="去掉这一条" onClick={() => removeCondition(c.key)}><Icon name="x" size="xs" /></button>}
  </span>)

  const selectAll = selecting && (
    <div className="select-all">
      <button type="button" className="linkish" onClick={() => onCheckAll(mydayRows.map(i => i.id))}>
        全选本页 {mydayRows.length} 条
      </button>
    </div>
  )

  let head: React.ReactNode
  if (variant === 'myday' && myday) {
    head = <>
      {/* 内容区只剩日期标题（24/600 无衬线）和导语——眉题挪进标题栏带，.eye 不再渲染 */}
      <header className="page-head">
        <h1 className="greet">{dayTitle(myday.day)}</h1>
        {myday.lede && <p className="lede">{myday.lede}
          {!!myday.aiOrderCount && myday.onClearAiOrder && (
            <button type="button" className="lk sm" onClick={myday.onClearAiOrder}>取消 1 2 3 标记</button>
          )}
        </p>}
        {myday.aiNote}
      </header>
      {/* 非到期旧安排收成一行组头（.carry-grp，默认收起）；到期条目直接在要做。「今天新记」去掉外框、挪到要做后面（见下方 .new-grp）。 */}
      {myday.carried.length > 0 && (
        <section className="carry-grp">
          {/* 组头和「要做」「今天新记」同一种写法——名字 + 数字，右侧动作同一种按钮；默认收起 */}
          <h2 className="h2row">
            <button type="button" className="carry-tog" aria-expanded={carryOpen} onClick={() => setCarryOpen(v => !v)}>
              <Icon name="chev" size="xs" />之前安排、还没做完的<small className="num">{myday.carried.length}</small>
            </button>
            <span className="r"><button type="button" className="tbb tool carry-all" onClick={myday.onCarryAll}>都挪到今天</button></span>
          </h2>
          {carryOpen && myday.carried.map(it => (
            <div className="si" key={it.id} data-item-id={it.id}>
              <span className="bx" aria-hidden="true" />
              <button type="button" className="si-t si-open" onClick={() => onSelect(it.id)}>{it.text}</button>
              <button type="button" className="tbb si-move" disabled={pendingIds.has(it.id)}
                onClick={() => myday.onCarry?.(it.id)}>挪到今天</button>
            </div>
          ))}
        </section>
      )}
      {/* 空态下去掉「要做」小节标题（含首次使用）。筛选结果为零时标题也藏掉，
          但筛选按钮要留着——条件行只有「清除」，改条件得靠它再开面板。 */}
      {items.length > 0 || filtering ? (
        <h2 className="h2row">{items.length > 0 && <>要做<small className="num">{items.length}</small></>}
          <span className="r">
            <button ref={filterButtonRef} type="button" className="tbb tool" aria-pressed={filtering} onClick={openFilter}>
              <Icon name="filter" size="s" />筛选{filtering && <span className="dot-badge" />}
            </button>
            {items.length > 0 && multiBtn}
          </span>
        </h2>
      ) : null}
      {filtering && (
        <div className="frow" ref={filterChipsRef}>
          <span className="fl-lab">筛选</span>
          {filterChips}
          {clearBtn}
        </div>
      )}
      {selectAll}
    </>
  } else if (variant === 'all') {
    head = <>
      {/* 页头搬进标题栏带（v4 S2）：标题是视图名，副标题「条数 · 分组说明」；
          筛选/多选按钮挪进 .tb-tools，内容区只在筛选生效时留一行条件小标 */}
      <TbSlot>
        <h1 className="tb-title">{title}</h1>
        <span className="tb-sub">{countText} · {subBase}</span>
        <span className="tb-tools">
          {/* 空列表不摆筛选/多选；筛选生效时保留入口，不然看不到条件在哪改 */}
          {items.length > 0 || filtering ? (
            <button ref={filterButtonRef} type="button" className="tbb tool" aria-pressed={filtering} onClick={openFilter}>
              <Icon name="filter" size="s" />筛选{filtering && <span className="dot-badge" />}
            </button>
          ) : null}
          {items.length > 0 && multiBtn}
        </span>
      </TbSlot>
      {filtering && (
        <div className="frow" ref={filterChipsRef}>
          <span className="fl-lab">筛选</span>
          {filterChips}
          {clearBtn}
        </div>
      )}
      {selectAll}
    </>
  } else {
    head = <>
      <div className="rsum">
        <span>搜索「{query.trim()}」 · 命中 <b className="num">{items.length}</b> 条</span>
        <span className="grow" />
        {items.length > 0 && multiBtn}
      </div>
      {selectAll}
    </>
  }

  return (
    <section className={`listpane listpane-${variant}`}
      ref={variant === 'myday' ? setRowsRef : undefined}
      onKeyDown={variant === 'myday' ? onRowsKeyDown : undefined}>
      {head}

      {/* tabIndex=-1：详情关掉/通知定位落空时焦点能落到这里，
          又不至于成为 tab 环里的幽灵停靠点 */}
      <div ref={variant !== 'myday' ? setRowsRef : undefined} className="listpane-rows" role="listbox" aria-label={title}
        tabIndex={-1} onKeyDown={variant !== 'myday' ? onRowsKeyDown : undefined}>
        {body}
      </div>

      {/* 「今天新记」（1.4.4 B3）：无外框，排在「要做」后面；默认露 NEW_PEEK 条，下面一行「展开其余」 */}
      {variant === 'myday' && myday && !loading && !loadError && myday.newItems.length > 0 && (
        <section className="new-grp">
          <h2 className="h2row">今天新记<small className="num">{myday.newItems.length}</small>
            <span className="r"><button type="button" className="tbb tool"
              disabled={myday.newItems.some(it => pendingIds.has(it.id))}
              onClick={() => myday.onAddNew(myday.newItems.map(it => it.id))}>都加到今天</button></span>
          </h2>
          <div className="listpane-rows" role="listbox" aria-label={myday.isToday ? '今天新记' : '这天新记'} tabIndex={-1}>
            {shownNew.map(it => rowOf(it, undefined, true))}
          </div>
          {myday.newItems.length > NEW_PEEK && !(newShowAll && !newOpen) && (
            <button type="button" className="more-link" aria-expanded={newShowAll}
              onClick={() => setNewOpen(v => !v)}>
              {newShowAll ? '收起' : `展开其余 ${myday.newItems.length - NEW_PEEK} 条`}
            </button>
          )}
        </section>
      )}

      {/* 「开始使用」卡片：首次使用时放在添加框上方（评审定稿） */}
      {variant === 'myday' && myday?.onboard}

      {/* 返工 r1：载入出错时不给添加行（数据都没拉到，先重试）；恢复后再出现 */}
      {variant !== 'find' && !searching && !selecting && !loadError && (
        <div className="composer newl">
          <Icon name="plus" size="s" />
          <input
            ref={addRef}
            value={draft}
            onChange={e => setDraft(e.target.value)}
            onKeyDown={e => {
              /* 组词中的 Enter 是选字，不是新建（B3）；草稿原样留着 */
              if (e.key === 'Enter' && !isComposing(e)) submit()
              /* Esc 在这里只负责松开焦点——详情开着时不许顺手把它关了 */
              if (e.key === 'Escape') { e.stopPropagation(); e.currentTarget.blur() }
            }}
            placeholder={placeholder}
            aria-label={placeholder}
          />
          <kbd>Enter</kbd>
        </div>
      )}

      {/* 我的一天·尾部小节：「做完了」一行删除线；「记录」是当天的流水 */}
      {variant === 'myday' && myday && myday.doneList.length > 0 && (
        <p className="dn">
          <IconCheck />
          做完了：<s>{myday.doneList.map(it => it.text).join('、')}</s>
        </p>
      )}
      {variant === 'myday' && myday && myday.logs.length > 0 && (
        <>
          <h2>记录<small className="num">{myday.logs.length} · 随手记</small></h2>
          <div className="logs">
            {myday.logs.map(it => {
              const at = businessDateTimeParts(it.createdAtMs)
              return (
                <button type="button" key={it.id} className="log" onClick={() => onSelect(it.id)}>
                  <span className="at num">{String(at.hour).padStart(2, '0')}:{String(at.minute).padStart(2, '0')}</span>
                  <span className="lg-text">
                    {it.text}
                    {it.tags.map(tg => <span key={tg} className="tag">#{tg}</span>)}
                    {it.photos.length > 0 && (
                      <span className="ph-n"><Icon name="photo" size="xs" />{it.photos.length}</span>
                    )}
                  </span>
                </button>
              )
            })}
          </div>
        </>
      )}

      {/* 批量栏浮在主区底部（v3 .bbar），不随列表滚走 */}
      {selecting && checkedCount > 0 && (
        <BatchBar
          count={checkedCount}
          allDone={allDone}
          kinds={checkedKinds}
          onStatus={onBatchStatus}
          onPriority={onBatchPriority}
          onMyDay={onBatchMyDay}
          onDelete={onBatchDelete}
          onSaveTemplate={onBatchSaveTemplate}
          onClear={() => onCheckAll([])}
        />
      )}

      {filterAnchor && (
        <Popover anchor={filterAnchor} onClose={() => setFilterAnchor(null)} width={300}>
          <FilterPopover
            filter={editorFilter}
            tags={tags}
            hideIssue={hideIssue}
            onChange={onFilter}
            onSave={name => { onSaveFilter(name); setFilterAnchor(null) }}
            onClear={() => onFilter({})}
          />
        </Popover>
      )}
    </section>
  )
}
