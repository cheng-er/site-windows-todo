/* 待办表格（1.6 · 段 1 / 段 2）——Notion 数据库式的格线表格，由列配置驱动。
 *
 * 段 1 只接「全部事项 → 待办」；段 2 复用同一组件接「今天」：
 *   · 「今天」的四个池子、组头动作、快捷筛选和进度条由 dayView 打开；
 *   · 组件本身不认页面，外部给 items、列序、viewKey 和一组 App 动作回调。
 *
 * 几条边界写死在这里：
 *   · 数据写入只调传入的现有 App 动作，不自己发 RPC；
 *   · 截止 / 哪天做 / 提醒一律走 DatePanel → onDates（App 的 commitDates），
 *     延期弹窗和「别处改过」的提示因此不丢；
 *   · 组头「全部挪到今天 / 全部加到今天」走 onPlanAll（App 的 requestPlanDate）；
 *   · 排序、分组、列宽、隐藏列只改本机偏好，由调用方落 ui-state.json。
 */

import {
  useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode,
} from 'react'
import type { CanonicalStatus, Item, Severity } from '../../types'
import { SEVERITY_LABEL } from '../../types'
import type { ItemPatch } from '@core/domain/item.ts'
import type { DateDraft, DateEditContext } from '../../lib/date-model'
import { today } from '../../lib/date'
import { DOMAIN_LABEL, doneWord } from '../../lib/item'
import type { Filter } from '../../lib/filter'
import { chipEntries, isEmptyFilter, withoutChip, type ChipKey } from '../../lib/filter'
import { isComposing } from '../../lib/ime'
import type { TableColumnKey, TableGroup, TableSort, TableViewPrefs } from '../../lib/table-prefs'
import {
  clampTableWidth, TABLE_HIDABLE_COLUMNS, tableViewPrefsOrDefault,
} from '../../lib/table-prefs'
import type { TableBodyEntry, TableWidthColumn } from '../../lib/table-model'
import {
  DEFAULT_CLOSED_GROUPS, groupTableItems, groupTodayItems, resolveTableWidths,
  tableBodyEntries, tableEntryOffsets, tableSortLabel, tableWindow,
  todayPools, todayProgress, todayQuickCounts, todayLive,
  filterTodayPools, TABLE_ROW_HEIGHT, TODAY_QUICK_LABEL, TODAY_QUICK_ORDER,
  type TodayPools, type TodayQuick,
} from '../../lib/table-model'
import {
  TABLE_COLUMNS, TODAY_TABLE_COLUMNS, TODO_TABLE_COLUMNS,
  cellAriaLabel, isCellEditable, isCellEmpty, renderTableCell, sortArrow,
} from './columns'
import { TbSlot } from '../TbSlot'
import { Popover } from '../Popover'
import { DatePanel } from '../DatePanel'
import { FilterPopover } from '../FilterPopover'
import { projectLabel, useProjectsData } from '../../projects/queries'
import { BatchBar } from '../BatchBar'
import { EmptyState } from '../EmptyState'
import { Icon, IconCheck } from '../icons'
import '../../styles/table.css'

/** 与 ListPane 的载入失败形状一致（App 传同一个对象）。 */
export interface TableLoadError {
  reason: string
  onRetry: () => void
  retrying: boolean
}

export interface ItemTableProps {
  /** 当前视图的偏好桶名：WORK_TASK（段 1）/ today（段 2）。 */
  viewKey: string
  /** 「今天」视图：四个固定池子 + 快捷筛选 + 进度条。 */
  dayView?: boolean
  /** 列序；默认按视图取「待办」或「今天」的列序。 */
  columns?: readonly TableColumnKey[]
  items: Item[]
  title: string
  titleSummary?: string
  titleActions?: ReactNode
  domain: 'work' | 'daily' | 'all'
  tags: string[]
  filter: Filter
  /** 编辑保留原条件（与 ListPane 同一个理由：改别的字段别丢掉当前归属隐藏的类型）。 */
  editorFilter?: Filter
  hideIssue?: boolean
  selectedId: string | null
  pendingIds: Set<string>
  loading: boolean
  loadError?: TableLoadError | null
  selecting: boolean
  checkedIds: Set<string>
  flashId?: string | null
  unansweredIds?: Set<string>
  quickAddNonce: number
  /** 初始偏好（App 从 ui-state.json 读出来）。 */
  prefs?: unknown
  domainEmpty?: { text: string; action: string; onSwitch: () => void } | null
  onSavePrefs: (viewKey: string, prefs: TableViewPrefs) => void
  onNavigate: (id: string) => void
  onToggle: (id: string) => void
  onCreate: (text: string) => void
  onFilter: (f: Filter) => void
  onToggleSelecting: () => void
  onSetSelecting: (v: boolean) => void
  onCheck: (id: string) => void
  onCheckAll: (ids: string[]) => void
  onMenu: (id: string, at: { x: number; y: number }) => void
  onOpenPhoto: (item: Item, index: number) => void
  onPatch: (id: string, patch: ItemPatch, label: string) => Promise<boolean> | void
  onStatus: (id: string, s: CanonicalStatus) => void
  onDomain: (id: string, d: 'work' | 'daily') => void
  /** App 的 commitDates：日期提交的唯一入口（延期弹窗、冲突提示都在里面）。 */
  onDates: (item: Item, draft: DateDraft, edit: DateEditContext) => Promise<boolean>
  /** 组头动作「全部挪到今天 / 全部加到今天」：走 App 的 requestPlanDate。 */
  onPlanAll?: (ids: string[], date: string) => Promise<boolean> | void
  onBatchStatus: (s: CanonicalStatus) => void
  onBatchPriority: (p: 'high' | undefined) => void
  onBatchMyDay: () => void
  onBatchDelete: () => void
}

type CellPos = { id: string; key: TableColumnKey }
type EditorKey = 'status' | 'due' | 'plan' | 'remind' | 'steps' | 'tags' | 'domain' | 'note' | 'level'
type EditorState = { id: string; key: EditorKey; anchor: HTMLElement }
type MenuState = { kind: 'sort' | 'group' | 'cols'; anchor: HTMLElement }

export function ItemTable({
  viewKey, dayView = false, columns: columnOrder, items, title, titleSummary, titleActions, domain, tags, filter,
  editorFilter = filter, hideIssue = false, selectedId, pendingIds, loading, loadError = null,
  selecting, checkedIds, flashId, unansweredIds, quickAddNonce, prefs, domainEmpty = null,
  onSavePrefs, onNavigate, onToggle, onCreate, onFilter,
  onToggleSelecting, onSetSelecting, onCheck, onCheckAll, onMenu, onOpenPhoto,
  onPatch, onStatus, onDomain, onDates, onPlanAll, onBatchStatus, onBatchPriority, onBatchMyDay,
  onBatchDelete,
}: ItemTableProps) {
  const projects = useProjectsData()
  const labelForProject = (id: string) => projectLabel(projects?.projects ?? [], projects?.bindings[id])
  const columns = columnOrder ?? (dayView ? TODAY_TABLE_COLUMNS : TODO_TABLE_COLUMNS)
  const [initial] = useState(() => tableViewPrefsOrDefault(prefs))
  const [hidden, setHidden] = useState<Set<TableColumnKey>>(() => new Set(initial.hidden))
  const [widthOverrides, setWidthOverrides] = useState<Partial<Record<TableColumnKey, number>>>(initial.widths)
  const [sort, setSort] = useState<TableSort | null>(initial.sort)
  const [group, setGroup] = useState<TableGroup>(initial.group)
  const [closed, setClosed] = useState<Set<string>>(() => new Set(DEFAULT_CLOSED_GROUPS))
  const [quick, setQuick] = useState<TodayQuick>('all')
  const [focus, setFocus] = useState<CellPos | null>(null)
  const [editor, setEditor] = useState<EditorState | null>(null)
  const [menu, setMenu] = useState<MenuState | null>(null)
  const [editingTitle, setEditingTitle] = useState<{ id: string; text: string } | null>(null)
  /* 标题输入的当前值放一份 ref：Enter 提交后输入框会卸载，紧接着的 blur
   * 若再提交一次就会打出第二笔「没有变化」。ref 为 null 即已提交/已取消。 */
  const titleEditRef = useRef<{ id: string; text: string } | null>(null)
  const [newOpen, setNewOpen] = useState(false)
  const [newText, setNewText] = useState('')
  const [filterAnchor, setFilterAnchor] = useState<HTMLElement | null>(null)
  const [dragWidth, setDragWidth] = useState<{ key: TableColumnKey; width: number } | null>(null)
  const [avail, setAvail] = useState(0)

  /* 行虚拟化（1.6 · 段 3）：1500 条时整表渲染要 800ms 上下、DOM 里同时躺着 1500 行，
   * 超过任务单的 300ms / 300 行两条线。改成只渲染「可视区 + 上下各 8 行」，
   * 上方和下方用一行占位 <tr> 把总高度撑住——表头 sticky、前两列 sticky、
   * 组头和合计行都还是原生表格布局，不额外套滚动容器（会和 sticky 打架）。 */
  const [scrollTop, setScrollTop] = useState(0)
  const [viewportHeight, setViewportHeight] = useState(0)
  const scrollElRef = useRef<HTMLElement | null>(null)

  const tableRef = useRef<HTMLTableElement>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const newInputRef = useRef<HTMLInputElement>(null)
  const anchorRef = useRef<string | null>(null)
  const resizeRef = useRef<{ key: TableColumnKey; startX: number; startW: number; currentW: number } | null>(null)

  const t = today()

  /* 宽度：量表格容器。jsdom 里 clientWidth 恒为 0，退到 window.innerWidth 保证铺得开。 */
  useLayoutEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const measure = () => setAvail(el.clientWidth || window.innerWidth || 900)
    measure()
    window.addEventListener('resize', measure)
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    ro?.observe(el)
    return () => { ro?.disconnect(); window.removeEventListener('resize', measure) }
  }, [])

  /* 偏好变更立即写本机——排序/分组/列都是低频离散操作，值得当场落盘。
   * 首次渲染不写：savedRef 就是初始值，比较相等直接跳过。 */
  const savedRef = useRef(initial)
  useEffect(() => {
    const next: TableViewPrefs = { hidden: [...hidden], widths: widthOverrides, sort, group }
    const prev = savedRef.current
    if (prev.hidden.length === next.hidden.length && next.hidden.every(k => prev.hidden.includes(k))
      && JSON.stringify(prev.widths) === JSON.stringify(next.widths)
      && prev.sort === next.sort && prev.group === next.group) return
    savedRef.current = next
    onSavePrefs(viewKey, next)
  }, [hidden, widthOverrides, sort, group, onSavePrefs, viewKey])

  const visibleColumns = useMemo<TableColumnKey[]>(() => columns.filter(k => {
    if (k === 'project' && !projects?.enabled) return false
    // 归属列只在顶部归属为「全部」时出现，且不进列菜单。
    if (k === 'domain') return domain === 'all'
    if (k === 'check' || k === 'title') return true
    return !hidden.has(k)
  }), [columns, hidden, domain, projects?.enabled])

  const widthColumns = useMemo<TableWidthColumn[]>(
    () => visibleColumns.map(k => TABLE_COLUMNS[k]), [visibleColumns])
  const overrides = useMemo(() => {
    if (!dragWidth) return widthOverrides
    return { ...widthOverrides, [dragWidth.key]: dragWidth.width }
  }, [widthOverrides, dragWidth])
  const widths = useMemo(() => resolveTableWidths(widthColumns, overrides, avail), [widthColumns, overrides, avail])
  const totalWidth = visibleColumns.reduce((sum, k) => sum + (widths[k] ?? 0), 0)

  const pools = useMemo<TodayPools | null>(
    () => (dayView ? todayPools(items, t) : null), [dayView, items, t])
  const quickCounts = useMemo(
    () => (pools ? todayQuickCounts(pools, t) : null), [pools, t])
  const shownPools = useMemo(
    () => (pools ? filterTodayPools(pools, quick, t) : null), [pools, quick, t])
  const groups = useMemo(
    () => (shownPools
      ? groupTodayItems(shownPools, sort)
      : groupTableItems(items, group, sort, t)),
    [shownPools, items, group, sort, t])
  const rows = useMemo(
    () => groups.filter(g => !closed.has(g.key)).flatMap(g => g.rows),
    [groups, closed])

  const live = useMemo(
    () => (pools ? todayLive(pools) : items.filter(it => it.status !== 'DONE')),
    [pools, items])
  const doneCount = useMemo(
    () => (pools ? pools.done.length : items.filter(it => it.status === 'DONE').length),
    [pools, items])

  /* 合计行的数字一次算好：滚动时每帧都会重渲染表格，不能每帧再扫 1500 条。 */
  const summaryStats = useMemo(() => {
    let issue = 0, task = 0, follow = 0, over = 0, todayDue = 0
    let highFlag = 0, highPriority = 0, remind = 0, stepsDone = 0, stepsAll = 0
    for (const it of live) {
      if (it.type === 'SITE_ISSUE') issue++
      else if (it.type === 'WORK_TASK') task++
      if (it.status === 'FOLLOW_UP') follow++
      if (it.dueAt && it.dueAt < t) over++
      if (it.dueAt === t) todayDue++
      if (it.priority === 'high' || it.severity === 'high') highFlag++
      if (it.priority === 'high') highPriority++
      if (it.remindAt) remind++
      for (const step of it.steps ?? []) {
        stepsAll++
        if (step.done) stepsDone++
      }
    }
    return { issue, task, follow, over, todayDue, highFlag, highPriority, remind, stepsDone, stepsAll }
  }, [live, t])
  const progress = useMemo(() => (pools ? todayProgress(pools) : null), [pools])
  /** 「今天」视图里有没有东西，看池子而不是看全库（以后的事不进这一页）。 */
  const totalRows = progress ? progress.total : items.length
  const shownRows = shownPools ? todayLive(shownPools).length + shownPools.done.length : items.length

  /* 表体摊平 + 窗口裁剪。bodyEntries 的顺序就是屏幕顺序：提示行 → 组头 → 可见行。
   * 折叠状态变化、排序、筛选都会重建 bodyEntries，窗口跟着重新算。 */
  const notes = useMemo(() => {
    const out: string[] = []
    if (totalRows > 0 && shownRows === 0) out.push('quick-empty')
    if (totalRows > 0 && live.length === 0 && doneCount > 0) out.push('all-done')
    return out
  }, [totalRows, shownRows, live.length, doneCount])
  const bodyEntries = useMemo<TableBodyEntry[]>(
    () => tableBodyEntries(groups, closed, notes), [groups, closed, notes])
  const offsets = useMemo(() => tableEntryOffsets(bodyEntries), [bodyEntries])
  const rowEntry = useMemo(() => {
    const map = new Map<string, number>()
    bodyEntries.forEach((entry, i) => { if (entry.kind === 'row') map.set(entry.item.id, i) })
    return map
  }, [bodyEntries])
  const win = useMemo(
    () => tableWindow(bodyEntries, offsets, scrollTop, viewportHeight),
    [bodyEntries, offsets, scrollTop, viewportHeight])
  const visibleEntries = bodyEntries.slice(win.start, win.end)

  /* 表格自己的纵向滚动交给 App 的 .mainwrap（本视图没改它的 overflow）。
   * 直接挂 ItemTable 的测试没有这个容器，退回文档滚动；两种情况都只读位置，不接管滚动。 */
  const bodyShown = !loading && !(loadError && items.length === 0)
  useLayoutEffect(() => {
    if (!bodyShown) return
    const el = wrapRef.current?.closest<HTMLElement>('.mainwrap') ?? null
    scrollElRef.current = el
    const fallbackHeight = (): number =>
      typeof window === 'undefined' ? 900 : window.innerHeight || 900
    const sync = (): void => {
      setScrollTop(el ? el.scrollTop : (typeof window === 'undefined' ? 0 : window.scrollY))
      setViewportHeight(el ? el.clientHeight || fallbackHeight() : fallbackHeight())
    }
    sync()
    let frame = 0
    const onScroll = (): void => {
      if (frame) return
      frame = requestAnimationFrame(() => { frame = 0; sync() })
    }
    const target: HTMLElement | Window = el ?? window
    target.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', onScroll)
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(sync)
    if (el) ro?.observe(el)
    return () => {
      if (frame) cancelAnimationFrame(frame)
      target.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', onScroll)
      ro?.disconnect()
    }
  }, [bodyShown])

  /* 折叠 / 排序 / 筛选让表体变短时，浏览器会把 scrollTop 夹回来；
   * 把夹过的真实位置同步进 state，窗口才不会停在一个不存在的区间。 */
  useLayoutEffect(() => {
    const el = scrollElRef.current
    if (el) setScrollTop(el.scrollTop)
  }, [bodyEntries])

  /** 把某一行滚进可视区（上下留 3 行余量）。行没渲染也能算：位置来自纯几何 offsets。 */
  const ensureRowVisible = useCallback((id: string) => {
    const index = rowEntry.get(id)
    if (index === undefined) return
    const top = offsets[index]!
    const height = bodyEntries[index]!.height
    const el = scrollElRef.current
    const viewH = el ? el.clientHeight || window.innerHeight || 900 : window.innerHeight || 900
    const current = el ? el.scrollTop : window.scrollY || 0
    /* 表体顶端在滚动内容里的位置（上面还有表头、页头和今天视图的筛选条）。
     * jsdom 没有布局，拿不到高度时按 0 算——测试只关心窗口和 state。 */
    const body = tableRef.current?.tBodies[0]
    const bodyRect = body?.getBoundingClientRect()
    const hostRect = el?.getBoundingClientRect()
    const layoutKnown = !!bodyRect && (bodyRect.height > 0 || (hostRect?.height ?? 0) > 0)
    const bodyTop = bodyRect && layoutKnown
      ? (el && hostRect
          ? bodyRect.top - hostRect.top + el.scrollTop
          : bodyRect.top + (window.scrollY || 0))
      : 0
    const margin = TABLE_ROW_HEIGHT * 3
    let next = current
    if (top < current + margin - bodyTop) next = Math.max(0, bodyTop + top - margin)
    else if (top + height > current + viewH - margin - bodyTop) {
      next = bodyTop + top + height - viewH + margin
    }
    if (Math.abs(next - current) < 1) return
    if (el) el.scrollTop = next
    else {
      document.documentElement.scrollTop = next
      document.body.scrollTop = next
    }
    setScrollTop(next)
  }, [rowEntry, offsets, bodyEntries])

  /* 通知定位（flashId）：目标行可能因为虚拟化没渲染，也可能在默认收起的组里。
   * 先展开组，再把行滚进可视区——App 里的 scrollIntoView 只对已渲染的行有效。 */
  const flashScrolledRef = useRef<string | null>(null)
  useEffect(() => {
    if (!flashId) { flashScrolledRef.current = null; return }
    const owner = groups.find(g => g.rows.some(r => r.id === flashId))
    if (owner && closed.has(owner.key)) {
      const key = owner.key
      // 只有通知定位这一种外部事件会把收起的组撑开，没有更早的入口能接住它。
      // oxlint-disable-next-line react/set-state-in-effect
      setClosed(prev => new Set([...prev].filter(k => k !== key)))
      return
    }
    if (flashScrolledRef.current === flashId || !rowEntry.has(flashId)) return
    flashScrolledRef.current = flashId
    ensureRowVisible(flashId)
  }, [flashId, groups, closed, rowEntry, ensureRowVisible])

  /* 焦点/区间选择用的屏幕顺序（和 body 产出同一个顺序）。 */
  const latest = useRef({ rows, visibleColumns, checkedIds, selecting, selectedId })
  useLayoutEffect(() => {
    latest.current = { rows, visibleColumns, checkedIds, selecting, selectedId }
  })

  const focusCell = useCallback((id: string, key: TableColumnKey) => {
    setFocus({ id, key })
    if (document.activeElement !== tableRef.current) tableRef.current?.focus({ preventScroll: true })
  }, [])

  const cellElement = (id: string, key: TableColumnKey): HTMLElement | null =>
    tableRef.current?.querySelector<HTMLElement>(
      `td[data-id="${CSS.escape(id)}"][data-k="${key}"]`) ?? null

  /* ── 多选（与 ListPane 同一套语义） ─────────────────────── */
  const rangeSelect = useCallback((id: string, additive: boolean) => {
    const ids = latest.current.rows.map(r => r.id)
    const b = ids.indexOf(id)
    if (b < 0) return
    // 没有锚点不许凭空造一段：Shift 第一下只选目标行。
    const anchor = anchorRef.current ?? latest.current.selectedId
    const a = anchor ? ids.indexOf(anchor) : -1
    const lo = a >= 0 && a <= b ? a : b
    const hi = a > b ? a : b
    const kept = additive
      ? [...latest.current.checkedIds, ...(!latest.current.selecting && latest.current.selectedId ? [latest.current.selectedId] : [])]
      : []
    onSetSelecting(true)
    onCheckAll([...new Set([...kept, ...ids.slice(lo, hi + 1)])])
  }, [onSetSelecting, onCheckAll])

  const enterMulti = useCallback((id: string) => {
    onSetSelecting(true)
    const next = new Set(latest.current.checkedIds)
    const sel = latest.current.selectedId
    if (sel) next.add(sel)
    next.add(id)
    onCheckAll([...next])
    anchorRef.current = id
  }, [onSetSelecting, onCheckAll])

  /* ── 打开/关闭编辑器 ───────────────────────────────────── */
  const closeEditor = useCallback(() => setEditor(null), [])

  /** 备注：关弹层即保存。弹层里的 textarea 只维护本地文字，保存只有这一条路。 */
  const closeEditorSaving = useCallback(() => {
    const ed = editor
    if (ed?.key === 'note') {
      const ta = document.querySelector<HTMLTextAreaElement>('.it-note-pop textarea')
      const item = items.find(i => i.id === ed.id)
      if (ta && item) {
        const value = ta.value.trim()
        if (value !== (item.note ?? '').trim()) void onPatch(item.id, { note: value }, '修改备注')
      }
    }
    setEditor(null)
  }, [editor, items, onPatch])

  const openEditor = useCallback((item: Item, key: TableColumnKey, anchor: HTMLElement) => {
    if (!isCellEditable(item, key)) return
    setFocus({ id: item.id, key })
    if (key === 'title') {
      titleEditRef.current = { id: item.id, text: item.text }
      setEditingTitle(titleEditRef.current)
      return
    }
    if (key === 'priority') {
      // 优先级只有两档：点一下在高 / 普通之间切换，不弹层。
      void onPatch(item.id, { priority: item.priority === 'high' ? 'normal' : 'high' }, '修改优先级')
      return
    }
    if (key === 'level') {
      // 待办的级别就是优先级，点一下切换；问题弹严重度下拉。
      if (item.type !== 'SITE_ISSUE') {
        void onPatch(item.id, { priority: item.priority === 'high' ? 'normal' : 'high' }, '修改优先级')
        return
      }
      setEditor({ id: item.id, key, anchor })
      return
    }
    if (key === 'status' || key === 'due' || key === 'plan' || key === 'remind'
      || key === 'steps' || key === 'tags' || key === 'domain' || key === 'note') {
      setEditor({ id: item.id, key, anchor })
    }
  }, [onPatch])

  /* ── 行点击 / 右键 ─────────────────────────────────────── */
  const onRowClick = (e: React.MouseEvent<HTMLTableRowElement>, item: Item) => {
    const target = e.target as HTMLElement
    // 行内按钮/输入自己处理（标题的「打开」已 stopPropagation，这里再兜一层）。
    if (target.closest('button, input, textarea')) return
    const td = target.closest<HTMLElement>('td[data-k]')
    const key = td?.dataset['k'] as TableColumnKey | undefined
    // 多选语义不看点在哪一格：点在行空白（<tr>）上也成立。
    if (selecting) {
      if (e.shiftKey) rangeSelect(item.id, e.ctrlKey || e.metaKey)
      else onCheck(item.id)
      anchorRef.current = item.id
      return
    }
    if (e.shiftKey) { rangeSelect(item.id, e.ctrlKey || e.metaKey); return }
    if (e.ctrlKey || e.metaKey) { enterMulti(item.id); return }
    if (!key || !td) return
    focusCell(item.id, key)
    if (key === 'check') { onToggle(item.id); return }
    openEditor(item, key, td)
  }

  const openRowMenu = (item: Item, at: { x: number; y: number }) => {
    setFocus(f => f?.id === item.id ? f : { id: item.id, key: 'title' })
    onMenu(item.id, at)
  }
  const menuAt = (e: React.MouseEvent | React.KeyboardEvent, item: Item) => {
    if ('clientX' in e && (e.clientX || e.clientY)) {
      openRowMenu(item, { x: e.clientX, y: e.clientY })
      return
    }
    const td = cellElement(item.id, focus?.id === item.id ? focus.key : 'title')
    const r = (td ?? tableRef.current)?.getBoundingClientRect()
    openRowMenu(item, r
      ? { x: Math.min(r.right - 12, window.innerWidth - 200), y: r.top + r.height / 2 }
      : { x: 24, y: 24 })
  }

  /* ── 键盘 ─────────────────────────────────────────────── */
  const moveFocus = (dr: number, dc: number) => {
    const ids = latest.current.rows.map(r => r.id)
    const cols = latest.current.visibleColumns
    if (!ids.length || !cols.length) return
    const cur = focus ?? { id: ids[0]!, key: cols[0]! }
    const r = Math.max(0, ids.indexOf(cur.id))
    const c = Math.max(0, cols.indexOf(cur.key))
    const nr = Math.min(ids.length - 1, Math.max(0, r + dr))
    const nc = Math.min(cols.length - 1, Math.max(0, c + dc))
    const next = { id: ids[nr]!, key: cols[nc]! }
    setFocus(next)
    // 目标行可能还没渲染：先把滚动位置挪过去，下一帧再按格子精确定位。
    ensureRowVisible(next.id)
    requestAnimationFrame(() => {
      cellElement(next.id, next.key)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    })
  }

  const onTableKeyDown = (e: React.KeyboardEvent<HTMLTableElement>) => {
    const el = e.target as HTMLElement
    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.closest('.popover')) return
    if (e.ctrlKey || e.metaKey || e.altKey) return
    const item = focus ? items.find(i => i.id === focus.id) ?? null : null

    switch (e.key) {
      case 'ArrowDown': e.preventDefault(); moveFocus(1, 0); return
      case 'ArrowUp': e.preventDefault(); moveFocus(-1, 0); return
      case 'ArrowRight': e.preventDefault(); moveFocus(0, 1); return
      case 'ArrowLeft': e.preventDefault(); moveFocus(0, -1); return
      case 'Tab':
        // 表格整体只占一个 Tab 停靠点；Tab / Shift+Tab 在格子间横向走。
        e.preventDefault(); moveFocus(0, e.shiftKey ? -1 : 1); return
      case 'Home': e.preventDefault(); moveFocus(0, -999); return
      case 'End': e.preventDefault(); moveFocus(0, 999); return
      case 'Enter': {
        if (!focus || !item) return
        e.preventDefault()
        if (focus.key === 'check') { onToggle(item.id); return }
        const td = cellElement(item.id, focus.key)
        if (td) openEditor(item, focus.key, td)
        return
      }
      case ' ': {
        if (!focus || !item) return
        e.preventDefault()
        onNavigate(item.id)
        return
      }
      case 'ContextMenu':
      case 'F10': {
        if (e.key === 'F10' && !e.shiftKey) return
        if (!item) return
        e.preventDefault()
        menuAt(e, item)
        return
      }
      default:
    }
  }

  /* 表格拿到焦点时给一个初始格子，方向键从那里开始。 */
  const onTableFocus = () => {
    if (!focus && rows.length && visibleColumns.length) setFocus({ id: rows[0]!.id, key: visibleColumns[0]! })
  }

  /* ── 标题就地编辑 ─────────────────────────────────────── */
  const commitTitle = (cancel: boolean) => {
    const cur = titleEditRef.current
    if (!cur) return
    titleEditRef.current = null
    setEditingTitle(null)
    const item = items.find(i => i.id === cur.id)
    const value = cur.text.trim()
    if (cancel || !item || !value || value === item.text.trim()) return
    void onPatch(item.id, { text: value }, '修改标题')
  }

  /* ── 新建行 ───────────────────────────────────────────── */
  const activateNew = useCallback(() => {
    setNewOpen(true)
    setNewText('')
  }, [])
  useLayoutEffect(() => {
    if (newOpen) newInputRef.current?.focus()
  }, [newOpen])
  useEffect(() => {
    // 快捷键是组件外部事件（App 的计数器），没有更早的入口能接住它；
    // 这里只把「新建行」打开，不涉及业务数据。
    // oxlint-disable-next-line react/set-state-in-effect
    if (quickAddNonce > 0) activateNew()
  }, [quickAddNonce, activateNew])

  const submitNew = () => {
    const text = newText.trim()
    if (!text) return
    onCreate(text)
    setNewText('')
    setNewOpen(false)
  }

  /* ── 合计行 ───────────────────────────────────────────── */
  const summary = (key: TableColumnKey): React.ReactNode => {
    const s = summaryStats
    switch (key) {
      case 'title': return <><b className="num">{live.length}</b> 条未完成</>
      case 'type': return <>问题 <b className="num">{s.issue}</b> · 待办 <b className="num">{s.task}</b></>
      case 'status': return <>跟进中 <b className="num">{s.follow}</b></>
      case 'due': return <>逾期 <b className={`num${s.over ? ' over-r' : ''}`}>{s.over}</b> · 今天截止 <b className="num">{s.todayDue}</b></>
      case 'level': return <>高 <b className="num">{s.highFlag}</b></>
      case 'priority': return <>高优先 <b className="num">{s.highPriority}</b></>
      case 'steps': return s.stepsAll
        ? <><b className="num">{s.stepsDone}/{s.stepsAll}</b></>
        : null
      case 'remind': return <><b className="num">{s.remind}</b> 条有提醒</>
      default: return null
    }
  }

  /* ── 列宽拖拽 ─────────────────────────────────────────── */
  const startResize = (e: React.PointerEvent, key: TableColumnKey) => {
    e.preventDefault()
    e.stopPropagation()
    resizeRef.current = { key, startX: e.clientX, startW: widths[key] ?? TABLE_COLUMNS[key].width ?? 120, currentW: widths[key] ?? TABLE_COLUMNS[key].width ?? 120 }
    setDragWidth({ key, width: resizeRef.current.startW })
    const move = (ev: PointerEvent) => {
      const start = resizeRef.current
      if (!start) return
      start.currentW = clampTableWidth(start.startW + ev.clientX - start.startX)
      setDragWidth({ key: start.key, width: start.currentW })
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
      const start = resizeRef.current
      resizeRef.current = null
      if (start) setWidthOverrides(prev => ({ ...prev, [start.key]: start.currentW }))
      setDragWidth(null)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
  }

  /* ── 工具栏弹层内容 ───────────────────────────────────── */
  const sortLabel = tableSortLabel(sort, k => TABLE_COLUMNS[k].label)
  const groupLabel = group === 'none' ? '无' : group === 'due' ? '截止' : group === 'status' ? '状态' : '归属'
  const filtering = !isEmptyFilter(filter)
  const entries = chipEntries(filter, Object.fromEntries((projects?.projects ?? []).map(p => [p.id, p.name])))
  const removable = !isEmptyFilter(editorFilter)
  const filterChipsRef = useRef<HTMLDivElement>(null)
  const filterButtonRef = useRef<HTMLButtonElement>(null)
  const removeCondition = (key: ChipKey) => {
    const index = entries.findIndex(entry => entry.key === key)
    onFilter(withoutChip(editorFilter, key))
    requestAnimationFrame(() => {
      const buttons = filterChipsRef.current?.querySelectorAll<HTMLButtonElement>('.fb .x')
      if (buttons?.length) buttons[Math.min(index, buttons.length - 1)]?.focus()
      else filterButtonRef.current?.focus()
    })
  }

  const toggleColumn = (key: TableColumnKey) => {
    setHidden(prev => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const checkedCount = checkedIds.size
  const checkedItems = useMemo(
    () => items.filter(i => checkedIds.has(i.id)), [items, checkedIds])
  const checkedTasks = checkedItems.filter(i => i.type !== 'WORK_NOTE')
  const allDone = checkedTasks.length > 0 && checkedTasks.every(i => i.status === 'DONE')
  const checkedKinds = {
    task: checkedItems.filter(i => i.type === 'WORK_TASK').length,
    issue: checkedItems.filter(i => i.type === 'SITE_ISSUE').length,
  }

  const header = (
    <TbSlot>
      <h1 className="tb-title">{title}</h1>
      <span className="tb-sub num">{titleSummary ?? `${live.length} 条未完成`}</span>
      {titleActions}
      <span className="tb-tools">
        {(totalRows > 0 || filtering) && (
          <button ref={filterButtonRef} type="button" className="tbb tool" aria-pressed={filtering}
            onClick={e => setFilterAnchor(e.currentTarget)}>
            <Icon name="filter" size="s" />筛选{filtering && <span className="dot-badge" />}
          </button>
        )}
        {totalRows > 0 && (
          <button type="button" className="tbb tool" aria-pressed={selecting} onClick={onToggleSelecting}>
            <Icon name="multi" size="s" />{selecting ? '退出多选' : '多选'}
          </button>
        )}
        <button type="button" className="tbb" aria-haspopup="dialog" aria-expanded={menu?.kind === 'sort'}
          aria-pressed={sort !== null}
          onClick={e => setMenu({ kind: 'sort', anchor: e.currentTarget })}>
          <Icon name="sort" size="xs" />排序<span className="v">{sortLabel}</span>
        </button>
        {!dayView && (
          <button type="button" className="tbb" aria-haspopup="dialog" aria-expanded={menu?.kind === 'group'}
            aria-pressed={group !== 'none'}
            onClick={e => setMenu({ kind: 'group', anchor: e.currentTarget })}>
            <Icon name="group" size="xs" />分组<span className="v">{groupLabel}</span>
          </button>
        )}
        <button type="button" className="tbb" aria-haspopup="dialog" aria-expanded={menu?.kind === 'cols'}
          onClick={e => setMenu({ kind: 'cols', anchor: e.currentTarget })}>
          <Icon name="cols" size="xs" />列
        </button>
        <button type="button" className="tbb it-new" onClick={activateNew}>
          <Icon name="plus" size="xs" />新建待办
        </button>
      </span>
    </TbSlot>
  )

  let body: React.ReactNode
  if (loading) {
    body = <div className="skeleton" role="status" aria-label="正在载入">
      {Array.from({ length: 6 }, (_, i) => <i key={i} />)}
    </div>
  } else if (loadError && items.length === 0) {
    body = <EmptyState tone="error" title="没能载入事项" hint={loadError.reason}
      action={{ label: loadError.retrying ? '正在重试…' : '重试', onClick: loadError.onRetry, disabled: loadError.retrying }} />
  } else {
    body = (
      <div className="item-table-wrap" ref={wrapRef}>
        <table ref={tableRef} className="item-table" role="grid" aria-label={title}
          tabIndex={0} onKeyDown={onTableKeyDown} onFocus={onTableFocus}
          style={{ width: totalWidth }}>
          <colgroup>
            {visibleColumns.map(k => <col key={k} style={{ width: widths[k] }} />)}
          </colgroup>
          <thead>
            <tr role="row">
              {visibleColumns.map(k => {
                const spec = TABLE_COLUMNS[k]
                const sorted = sort?.key === k
                const sticky = k === 'check' || k === 'title'
                return (
                  <th key={k} role="columnheader" scope="col" data-k={k}
                    aria-label={k === 'check' ? '完成' : undefined}
                    aria-sort={sorted ? (sort!.dir > 0 ? 'ascending' : 'descending') : undefined}
                    className={`it-th${sticky ? ' it-sticky' : ''}${k === 'check' ? ' it-check-col' : ''}${k === 'title' ? ' it-title-col' : ''}${sorted ? ' sorted' : ''}${spec.sortable ? ' it-sortable' : ''}`}
                    style={sticky ? { left: k === 'check' ? 0 : widths['check'] } : undefined}
                    onClick={() => {
                      if (!spec.sortable) return
                      if (sort?.key !== k) setSort({ key: k, dir: 1 })
                      else if (sort.dir > 0) setSort({ key: k, dir: -1 })
                      else setSort(null)
                    }}>
                    <span className="it-h">
                      {k !== 'check' && <Icon name={spec.icon} size="xs" />}
                      {k !== 'check' && <span>{spec.label}</span>}
                      {sorted && <span className="it-arr">{sortArrow(sort!.dir)}</span>}
                    </span>
                    {spec.sortable && (
                      <span className="it-rs" aria-hidden="true"
                        onPointerDown={e => startResize(e, k)}
                        onClick={e => e.stopPropagation()} />
                    )}
                  </th>
                )
              })}
            </tr>
          </thead>
          <tbody>
            {totalRows === 0 && (
              <tr className="it-empty-row" role="row">
                <td colSpan={visibleColumns.length}>
                  <EmptyState
                    title={domainEmpty && !filtering ? domainEmpty.text
                      : filtering ? '没有符合条件的事项'
                      : dayView ? '今天没有要做的事' : '没有待办'}
                    hint={domainEmpty && !filtering ? ''
                      : filtering ? '可以放宽筛选条件。'
                      : dayView ? '新建一条，安排日会自动设为今天。' : '在下面输入一行，按回车添加。'}
                    action={domainEmpty && !filtering
                      ? { label: domainEmpty.action, onClick: domainEmpty.onSwitch }
                      : filtering ? { label: '清除条件', onClick: () => onFilter({}) } : null} />
                </td>
              </tr>
            )}
            {totalRows > 0 && win.before > 0 && (
              <tr className="it-spacer" aria-hidden="true">
                <td colSpan={visibleColumns.length} style={{ height: win.before }} />
              </tr>
            )}
            {totalRows > 0 && visibleEntries.map(entry => {
              if (entry.kind === 'note') {
                return (
                  <tr className="it-note-row" role="row" key={entry.key}>
                    <td colSpan={visibleColumns.length}>
                      {entry.key === 'quick-empty' ? (
                        <>
                          <strong>没有符合这个快捷筛选的事项</strong>
                          <button type="button" className="linkish" onClick={() => setQuick('all')}>看全部</button>
                        </>
                      ) : (
                        <>
                          <strong>没有未完成的事项</strong><span>已完成的在下方。</span>
                        </>
                      )}
                    </td>
                  </tr>
                )
              }
              if (entry.kind === 'group') {
                const g = entry.group
                const isClosed = closed.has(g.key)
                return (
                  <tr className={`it-grp${entry.first ? ' it-grp-first' : ''}${isClosed ? ' closed' : ''}`}
                    role="row" data-group={g.key} key={entry.key}
                    onClick={() => setClosed(prev => {
                      const next = new Set(prev)
                      if (next.has(g.key)) next.delete(g.key)
                      else next.add(g.key)
                      return next
                    })}>
                    <td colSpan={visibleColumns.length}>
                      <div className="it-gline">
                        <button type="button" className="it-gbtn" tabIndex={-1} aria-expanded={!isClosed}>
                          <span className="it-chev"><Icon name="chevD" size="xs" /></span>
                          {g.label}<small className="num">{g.rows.length}</small>
                        </button>
                        {g.action && g.rows.length > 0 && (
                          <button type="button" className="it-gact"
                            onClick={e => {
                              e.stopPropagation()
                              void onPlanAll?.(g.rows.map(r => r.id), t)
                            }}>{g.action}</button>
                        )}
                      </div>
                    </td>
                  </tr>
                )
              }
              const item = entry.item
              const isSelected = selectedId === item.id
              return (
                <tr key={entry.key} data-item-id={item.id} role="row"
                  className={`it-row${item.status === 'DONE' ? ' done' : ''}${isSelected ? ' sel' : ''}${flashId === item.id ? ' notice-flash' : ''}${checkedIds.has(item.id) ? ' checked' : ''}${pendingIds.has(item.id) ? ' pending' : ''}`}
                  aria-selected={selecting ? checkedIds.has(item.id) : isSelected}
                  onClick={e => onRowClick(e, item)}
                  onMouseDown={e => { if (e.shiftKey) e.preventDefault() }}
                  onContextMenu={e => { e.preventDefault(); menuAt(e, item) }}>
                  {visibleColumns.map(k => {
                    const editable = isCellEditable(item, k)
                    const fc = focus?.id === item.id && focus.key === k
                    const sticky = k === 'check' || k === 'title'
                    return (
                      <td key={k} role="gridcell" data-id={item.id} data-k={k}
                        aria-label={cellAriaLabel(item, k, labelForProject(item.id))}
                        className={`it-cell${sticky ? ' it-sticky' : ''}${k === 'check' ? ' it-check-col' : ''}${k === 'title' ? ' it-title-col' : ''}${editable ? ' it-ed' : ''}${isCellEmpty(item, k) && editable ? ' empty' : ''}${fc ? ' fc' : ''}`}
                        style={sticky ? { left: k === 'check' ? 0 : widths['check'] } : undefined}>
                        {k === 'check'
                          ? (selecting
                              ? <span className={`it-pk${checkedIds.has(item.id) ? ' on' : ''}`} aria-hidden="true"><IconCheck /></span>
                              : renderTableCell(item, k, { onOpen: () => onNavigate(item.id), onPhoto: i => onOpenPhoto(item, i), unanswered: unansweredIds?.has(item.id) }))
                          : k === 'title' && editingTitle?.id === item.id
                            ? <input className="it-title-input" value={editingTitle.text} autoFocus
                                aria-label="标题"
                                onChange={e => {
                                  const next = { id: item.id, text: e.target.value }
                                  titleEditRef.current = next
                                  setEditingTitle(next)
                                }}
                                onBlur={() => commitTitle(false)}
                                onKeyDown={e => {
                                  if (e.key === 'Enter' && !isComposing(e)) { e.preventDefault(); commitTitle(false) }
                                  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); commitTitle(true) }
                                }} />
                            : renderTableCell(item, k, {
                              projectLabel: labelForProject(item.id),
                              onOpen: () => onNavigate(item.id),
                              onPhoto: i => onOpenPhoto(item, i),
                              unanswered: unansweredIds?.has(item.id),
                            })}
                      </td>
                    )
                  })}
                </tr>
              )
            })}
            {totalRows > 0 && win.after > 0 && (
              <tr className="it-spacer" aria-hidden="true">
                <td colSpan={visibleColumns.length} style={{ height: win.after }} />
              </tr>
            )}
            <tr className="it-add" role="row">
              <td colSpan={visibleColumns.length}>
                {newOpen ? (
                  <div className="it-newin">
                    <Icon name="plus" size="xs" />
                    <input ref={newInputRef} value={newText} placeholder="输入待办，回车添加" aria-label="新建待办"
                      onChange={e => setNewText(e.target.value)}
                      onKeyDown={e => {
                        if (e.key === 'Enter' && !isComposing(e)) { e.preventDefault(); submitNew() }
                        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setNewOpen(false); setNewText('') }
                      }} />
                    <kbd>Enter</kbd>
                  </div>
                ) : (
                  <button type="button" className="it-newline" onClick={activateNew}>
                    <Icon name="plus" size="xs" />新建待办
                  </button>
                )}
              </td>
            </tr>
          </tbody>
          {totalRows > 0 && (
            <tfoot>
              <tr className="it-sum">
                {visibleColumns.map(k => (
                  <td key={k}
                    className={k === 'check' || k === 'title' ? 'it-sticky' : undefined}
                    style={k === 'check' || k === 'title' ? { left: k === 'check' ? 0 : widths['check'] } : undefined}>
                    {summary(k)}
                  </td>
                ))}
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    )
  }

  return (
    <section className="item-table-pane" aria-label={title}>
      {header}
      {dayView && quickCounts && progress && (
        <div className="it-daytop">
          <div className="it-qf" role="group" aria-label="快捷筛选">
            {TODAY_QUICK_ORDER.map(q => (
              <button type="button" key={q} className={quick === q ? 'on' : undefined}
                aria-pressed={quick === q} onClick={() => setQuick(q)}>
                {TODAY_QUICK_LABEL[q]}
                <b className={`num${q === 'over' ? ' over' : ''}`}>{quickCounts[q]}</b>
              </button>
            ))}
          </div>
          <div className="it-prog num">
            已完成 {progress.done}/{progress.total}
            <span className="it-bar" aria-hidden="true">
              <i style={{ width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%` }} />
            </span>
          </div>
        </div>
      )}
      {filtering && (
        <div className="frow it-frow" ref={filterChipsRef}>
          <span className="fl-lab">筛选</span>
          {entries.map(c => (
            <span key={c.key} className="fb">{c.label}
              {removable && (
                <button type="button" className="x" aria-label={`去掉条件：${c.label}`} title="去掉这一条"
                  onClick={() => removeCondition(c.key)}><Icon name="x" size="xs" /></button>
              )}
            </span>
          ))}
          <button type="button" className="linkish" onClick={() => onFilter({})}>清除</button>
        </div>
      )}

      {selecting && (
        <div className="select-all">
          <button type="button" className="linkish" onClick={() => onCheckAll(rows.map(i => i.id))}>
            全选本页 {rows.length} 条
          </button>
        </div>
      )}

      {body}

      {selecting && checkedCount > 0 && (
        <BatchBar
          count={checkedCount}
          allDone={allDone}
          kinds={checkedKinds}
          onStatus={onBatchStatus}
          onPriority={onBatchPriority}
          onMyDay={onBatchMyDay}
          onDelete={onBatchDelete}
          onClear={() => onCheckAll([])}
        />
      )}

      {filterAnchor && (
        <Popover anchor={filterAnchor} onClose={() => setFilterAnchor(null)} width={300}>
          <FilterPopover filter={editorFilter} tags={tags} hideIssue={hideIssue}
            onChange={onFilter}
            onClear={() => onFilter({})} />
        </Popover>
      )}

      {menu && (
        <Popover anchor={menu.anchor} onClose={() => setMenu(null)} width={228} className="it-menu">
          {menu.kind === 'sort' && (
            <div className="it-menu-in">
              <div className="it-menu-hd">排序依据</div>
              {columns.filter(k => k !== 'check' && TABLE_COLUMNS[k].sortable).map(k => (
                <button type="button" key={k} className="it-opt" data-autofocus={sort?.key === k ? true : undefined}
                  onClick={() => { setSort({ key: k, dir: sort?.key === k ? sort.dir : 1 }); setMenu(null) }}>
                  <Icon name={TABLE_COLUMNS[k].icon} size="xs" />{TABLE_COLUMNS[k].label}
                  {sort?.key === k && <span className="it-tick">{sortArrow(sort.dir)}</span>}
                </button>
              ))}
              <div className="it-menu-sp" />
              {sort && (
                <button type="button" className="it-opt"
                  onClick={() => { setSort({ ...sort, dir: sort.dir > 0 ? -1 : 1 }); setMenu(null) }}>
                  {sort.dir > 0 ? '改成降序' : '改成升序'}
                </button>
              )}
              <button type="button" className="it-opt" onClick={() => { setSort(null); setMenu(null) }}>
                不排序（按原有顺序）
              </button>
              <div className="it-menu-note">也可以直接点表头：升序 → 降序 → 取消</div>
            </div>
          )}
          {menu.kind === 'group' && (
            <div className="it-menu-in">
              <div className="it-menu-hd">分组</div>
              {([['none', '不分组'], ['due', '按截止'], ['status', '按状态'], ['domain', '按归属']] as const).map(([k, label]) => (
                <button type="button" key={k} className="it-opt" data-autofocus={group === k ? true : undefined}
                  onClick={() => { setGroup(k); setMenu(null) }}>
                  {label}{group === k && <span className="it-tick"><Icon name="check" size="xs" /></span>}
                </button>
              ))}
              <div className="it-menu-note">已完成的总在最后，默认收起</div>
            </div>
          )}
          {menu.kind === 'cols' && (
            <div className="it-menu-in">
              <div className="it-menu-hd">显示的列</div>
              {TABLE_HIDABLE_COLUMNS.filter(k => columns.includes(k)).map(k => (
                <button type="button" key={k} className="it-opt" data-autofocus={!hidden.has(k) ? true : undefined}
                  onClick={() => toggleColumn(k)} aria-pressed={!hidden.has(k)}>
                  <span className={`it-cbx${hidden.has(k) ? '' : ' on'}`}>{hidden.has(k) ? null : <IconCheck />}</span>
                  <Icon name={TABLE_COLUMNS[k].icon} size="xs" />{TABLE_COLUMNS[k].label}
                </button>
              ))}
              <div className="it-opt dis" aria-disabled="true">
                <span className={`it-cbx${domain === 'all' ? ' on' : ''}`}>{domain === 'all' ? <IconCheck /> : null}</span>
                归属<span className="it-sub">归属选「全部」时自动显示</span>
              </div>
              <div className="it-menu-note">列宽拖表头右缘调整；设置只存在这台电脑</div>
            </div>
          )}
        </Popover>
      )}

      {editor && (() => {
        const item = items.find(i => i.id === editor.id)
        if (!item) return null
        const key = editor.key
        const width = key === 'note' ? 320 : key === 'tags' ? 240 : key === 'steps' ? 300
          : key === 'status' || key === 'level' ? 180 : key === 'domain' ? 160 : 288
        return (
          <Popover anchor={editor.anchor} onClose={closeEditorSaving}
            onOutside={key === 'due' || key === 'plan' || key === 'remind' ? false : undefined}
            width={width} className="it-cell-pop">
            {key === 'status' && (
              <div className="it-menu-in">
                <div className="it-menu-hd">状态</div>
                {(['OPEN', 'FOLLOW_UP', 'DONE'] as CanonicalStatus[]).map(s => (
                  <button type="button" key={s} className="it-opt" data-autofocus={item.status === s ? true : undefined}
                    onClick={() => { closeEditor(); onStatus(item.id, s) }}>
                    {s === 'DONE' ? `已${doneWord(item.type)}` : s === 'FOLLOW_UP' ? '跟进中' : '未处理'}
                    {item.status === s && <span className="it-tick"><Icon name="check" size="xs" /></span>}
                  </button>
                ))}
              </div>
            )}
            {key === 'level' && item.type === 'SITE_ISSUE' && (
              <div className="it-menu-in">
                <div className="it-menu-hd">严重度</div>
                {(['high', 'mid', 'low'] as Severity[]).map(s => (
                  <button type="button" key={s} className="it-opt" data-autofocus={item.severity === s ? true : undefined}
                    onClick={() => { closeEditor(); void onPatch(item.id, { severity: s }, '修改严重度') }}>
                    严重度{SEVERITY_LABEL[s]}
                    {item.severity === s && <span className="it-tick"><Icon name="check" size="xs" /></span>}
                  </button>
                ))}
                <div className="it-menu-note">严重度只在本机，不同步手机</div>
              </div>
            )}
            {key === 'domain' && (
              <div className="it-menu-in">
                <div className="it-menu-hd">归属</div>
                {(['work', 'daily'] as const).map(d => (
                  <button type="button" key={d} className="it-opt" data-autofocus={(item.domain ?? 'work') === d ? true : undefined}
                    onClick={() => { closeEditor(); onDomain(item.id, d) }}>
                    {DOMAIN_LABEL[d]}{((item.domain ?? 'work') === d) && <span className="it-tick"><Icon name="check" size="xs" /></span>}
                  </button>
                ))}
                <div className="it-menu-note">归属只改本机，不同步手机</div>
              </div>
            )}
            {(key === 'due' || key === 'plan' || key === 'remind') && (
              <DatePanel key={`${item.id}:${key}`} item={item}
                initialMode={key === 'due' ? 'due' : 'plan'}
                onCancel={closeEditor}
                onCommit={async (draft, original) => {
                  const ok = await onDates(item, draft, original)
                  if (ok) closeEditor()
                  return ok
                }} />
            )}
            {key === 'steps' && <StepsEditor item={item} onPatch={onPatch} />}
            {key === 'tags' && <TagsEditor item={item} tags={tags} onPatch={onPatch} />}
            {key === 'note' && <NoteEditor item={item} onDone={closeEditorSaving} />}
          </Popover>
        )
      })()}
    </section>
  )
}

/* ── 单元格弹层里的小编辑器 ─────────────────────────────── */

function StepsEditor({ item, onPatch }: {
  item: Item
  onPatch: (id: string, patch: ItemPatch, label: string) => Promise<boolean> | void
}) {
  const [text, setText] = useState('')
  const steps = item.steps ?? []
  const save = (next: typeof steps) => { void onPatch(item.id, { steps: next }, '修改步骤') }
  return (
    <div className="it-menu-in it-steps-pop">
      <div className="it-menu-hd">步骤</div>
      {steps.map(s => (
        <label key={s.id} className={`it-step${s.done ? ' d' : ''}`}>
          <input type="checkbox" checked={s.done}
            onChange={() => save(steps.map(x => x.id === s.id ? { ...x, done: !x.done } : x))} />
          <span>{s.text}</span>
        </label>
      ))}
      <div className="it-newin it-newstep">
        <Icon name="plus" size="xs" />
        <input value={text} placeholder="添加步骤，回车" aria-label="添加步骤"
          onChange={e => setText(e.target.value)}
          onKeyDown={e => {
            if (e.key !== 'Enter' || isComposing(e)) return
            e.preventDefault()
            const v = text.trim()
            if (!v) return
            save([...steps, { id: `s${Date.now()}-${crypto.randomUUID()}`, text: v, done: false }])
            setText('')
          }} />
      </div>
    </div>
  )
}

function TagsEditor({ item, tags, onPatch }: {
  item: Item
  tags: string[]
  onPatch: (id: string, patch: ItemPatch, label: string) => Promise<boolean> | void
}) {
  const [text, setText] = useState('')
  const current = item.tags
  const save = (next: string[]) => { void onPatch(item.id, { tags: next }, '修改标签') }
  const toggle = (tag: string) => save(current.includes(tag) ? current.filter(x => x !== tag) : [...current, tag])
  const add = () => {
    const v = text.trim()
    if (!v || current.includes(v)) { setText(''); return }
    save([...current, v])
    setText('')
  }
  return (
    <div className="it-menu-in it-tags-pop">
      <div className="it-menu-hd">标签</div>
      {tags.length === 0 && <div className="it-menu-note">还没有标签，新建一个</div>}
      {tags.map(tag => (
        <label key={tag} className="it-tagrow">
          <input type="checkbox" checked={current.includes(tag)} onChange={() => toggle(tag)} />
          <span>{tag}</span>
        </label>
      ))}
      <div className="it-newin">
        <Icon name="plus" size="xs" />
        <input value={text} placeholder="新建标签，回车" aria-label="新建标签"
          onChange={e => setText(e.target.value)}
          onKeyDown={e => {
            if (e.key !== 'Enter' || isComposing(e)) return
            e.preventDefault(); add()
          }} />
      </div>
    </div>
  )
}

function NoteEditor({ item, onDone }: {
  item: Item
  onDone: () => void
}) {
  const [value, setValue] = useState(item.note ?? '')
  return (
    <div className="it-note-pop">
      <textarea autoFocus value={value} aria-label="备注" placeholder="备注…"
        onChange={e => setValue(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); onDone() }
        }} />
      <div className="it-menu-note">Ctrl+Enter 保存 · 关掉弹层也会保存</div>
    </div>
  )
}
