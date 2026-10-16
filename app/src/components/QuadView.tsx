/* 四象限页（P1 批次 5）：没做完的待办+问题按「重要 × 紧急」分四格。
 *
 * 定死的两条规矩：
 *   · 格子之间上下左右都能拖（四象限 v4）：上下改优先级，左右改手动紧急标记，
 *     一次落下只发一次 patch，截止日不动。截止在后天及以前的是自动紧急，
 *     移不出紧急列，落了只弹一句提示（lib/quad 的 quadDrop）。
 *   · 分格与格内排序和「我的一天」是**同一个函数**（lib/item 的
 *     quadrant / myDaySort），两边不可能漂成两套口径。
 *
 * 体检分两块（P2 线 D1，返工 r1）：**规则查出来的**（琥珀点，本文件算）
 * 与 **AI 建议**（紫点，`assist.quadCheckup` + `lib/assist.ts` 缓存）。
 * 两个分节标题只在 `assist.available` 确认 AI 配好之后出现（D-2）；
 * 没配好/还没问回来时，体检盒和基线逐字一致。
 * AI 建议点了才写——信封、toast、撤销全走 `aiWrite`，
 * 对不上现状的建议在渲染前就丢掉（`liveSug`）。
 * 事项集合变了**不自动重发**（D-4），出「重新检查」等用户点。
 * 「不用」/「今天不再显示」记内存，按天过期，不落盘。 */

import { memo, useEffect, useMemo, useState } from 'react'
import type { AppClient } from '@core/client.ts'
import type { AssistSug } from '@core/domain/assist-prefs.ts'
import type { Item, Priority } from '../types'
import { today } from '../lib/date'
import { autoUrgent, doneWord, isInMyDay, md, myDaySort, quadrant, type DomainSel } from '../lib/item'
import { issueDotLabel, rowTail } from '../lib/row-tail'
import { humanizeProbeError } from '../lib/ai-fail'
import {
  aiWrite, assistPending, liveSug, quadAssistState, requestQuadCheckup, useAiAvail, useAssistVersion, type ToastFn,
} from '../lib/assist'
import {
  checkupDismissed, checkupHiddenToday, dismissCheckup, hideCheckupToday,
  quadCheckup, quadDrop, QUAD_WARN_LIMIT, URGENT_LOCKED_TEXT, urgentToggle, type CheckupItem, type QuadPatch,
} from '../lib/quad'
import { CompletionButton } from './CompletionButton'
import { Icon } from './icons'
import { RowMeta } from './RowMeta'
import { Popover } from './Popover'
import { DatePanel } from './pickers'
import type { DateDraft, DateEditContext } from '../lib/date-model'
import type { MenuAt } from './ItemRow'

const CELL_META = {
  1: { name: '重要且紧急', hint: '先做' },
  2: { name: '重要不紧急', hint: '设哪天做' },
  3: { name: '紧急不重要', hint: '集中处理' },
  4: { name: '不重要不紧急', hint: '有空再做' },
} as const

type QN = keyof typeof CELL_META

/* ── 行尾文字（1.4.4 B3）：与列表行同一个 lib/row-tail + RowMeta——
 * 步骤 → 时间词 → 「问题」→ 分类 → 状态 →（「全部」归属下）归属；放不下从后往前丢，被丢的进 title。 */

const menuAt = (e: React.MouseEvent | React.KeyboardEvent): MenuAt => {
  if ('clientX' in e && (e.clientX || e.clientY)) return { x: e.clientX, y: e.clientY }
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
  return { x: Math.min(r.right - 12, window.innerWidth - 200), y: r.top + r.height / 2 }
}

const QuadRow = memo(function QuadRow({
  item: it, day: t, viewDay, domain, selected, pending, marked, aiMarked, current,
  onSelect, onNavigate, onToggle, onMenu, onPriority, onPatch, onPlan, onDrag, onFocusRow,
}: {
  item: Item; day: string; viewDay: string; domain: DomainSel; selected: boolean; pending: boolean
  /** 返工 r2 · R3：游走焦点——整页只有当前行（及它的操作按钮）在 Tab 顺序里 */
  current: boolean
  onFocusRow: (id: string) => void
  /** 规则体检点到：行首琥珀点。AI 建议点到：标题前紫点。 */
  marked: boolean; aiMarked: boolean
  onSelect: (id: string) => void; onNavigate: (id: string) => void; onToggle: (id: string) => void
  onMenu: (id: string, at: MenuAt) => void; onPriority: (id: string, priority: Priority) => void
  onPatch: (id: string, patch: QuadPatch) => void
  onPlan: (id: string, date: string | null) => void; onDrag: (id: string | null) => void
}) {
  const segs = rowTail(it, { typeTag: true, viewDay, myday: true, domainTag: domain === 'all' })
  /* 紧急切换：手动标了 →「取消紧急」；没标且截止不临近 →「标紧急」；自动紧急且没手动标 → 不给按钮 */
  const urgentNext = urgentToggle(it, t)
  return (
    <div
      key={it.id}
      className={`row qrow${pending ? ' pending' : ''}`}
      data-item-id={it.id}
      role="option"
      aria-selected={selected}
      tabIndex={current ? 0 : -1}
      onFocus={() => onFocusRow(it.id)}
      draggable
      onDragStart={e => {
        e.dataTransfer.setData('text/plain', it.id)
        e.dataTransfer.effectAllowed = 'move'
        onDrag(it.id)
      }}
      onDragEnd={() => onDrag(null)}
      onClick={() => onSelect(it.id)}
      onContextMenu={e => { e.preventDefault(); onMenu(it.id, menuAt(e)) }}
      onKeyDown={e => {
        if (e.target !== e.currentTarget) return
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onNavigate(it.id) }
        if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
          e.preventDefault(); onMenu(it.id, menuAt(e))
        }
      }}
    >
      <div className="row-line">
        {marked && <i className="mk2" aria-hidden="true" title="体检提到了这条" />}
        <CompletionButton
          done={false}
          follow={it.status === 'FOLLOW_UP'}
          onToggle={() => onToggle(it.id)}
          tabIndex={-1}
          word={doneWord(it.type)}
        />
        {it.type === 'SITE_ISSUE' && it.severity === 'high' && (
          <span className="idot hi" role="img"
            aria-label={issueDotLabel(it)} title={issueDotLabel(it)} />
        )}
        {aiMarked && <i className="mk2 ai" aria-hidden="true" title="AI 建议提到了这条" />}
        <div className="row-title" title={it.text}>{it.text}</div>
        <RowMeta className="row-meta qmeta" rowContent={JSON.stringify([
          /* priority：「↑ 重要 / ↓ 不重要」换字会改操作区宽度，行尾让位要重算（返工 r1）；
             manualUrgent：「标紧急 / 取消紧急」出不出、换不换字同理（四象限 v4） */
          it.text, it.type, it.status, it.domain, it.dueAt, it.remindAt, it.myDayDate, marked, it.priority,
          it.manualUrgent,
          /* 返工 r2：紫点（在流）和「☀ 今天」在不在（按 day 判）也改宽度 */
          aiMarked, t,
        ])} segs={segs} key={it.id} />
        <span className="qops">
          {it.priority === 'high'
            ? <button type="button" className="b sm" tabIndex={current ? 0 : -1} onClick={e => { e.stopPropagation(); onPriority(it.id, 'normal') }} title="移到下面一格">↓ 不重要</button>
            : <button type="button" className="b sm" tabIndex={current ? 0 : -1} onClick={e => { e.stopPropagation(); onPriority(it.id, 'high') }} title="移到上面一格">↑ 重要</button>}
          {urgentNext === true && (
            <button type="button" className="b sm" tabIndex={current ? 0 : -1} onClick={e => { e.stopPropagation(); onPatch(it.id, { manualUrgent: true }) }} title="移到左边一格，不改截止日">标紧急</button>
          )}
          {urgentNext === false && (
            <button type="button" className="b sm" tabIndex={current ? 0 : -1} onClick={e => { e.stopPropagation(); onPatch(it.id, { manualUrgent: false }) }}
              title={autoUrgent(it, t) ? '去掉手动标记；截止在后天及以前，仍算紧急' : '移到右边一格'}>取消紧急</button>
          )}
          {!isInMyDay(it, t) && (
            <button type="button" className="b sm" tabIndex={current ? 0 : -1} onClick={e => { e.stopPropagation(); onPlan(it.id, t) }} title="加到今天">☀ 今天</button>
          )}
        </span>
        {/* 返工 r2 · R3：和普通列表同一套游走焦点——当前行的 ⋯ 和主按钮 tabIndex 0，其余行 -1；
            Tab 到按钮时 :focus-within 让它们显出来；方向键在行间移动（见 QuadView 的 onKeyDown） */}
        <button type="button" className="row-menu" tabIndex={current ? 0 : -1}
          aria-label={`${it.text} 的更多操作`} title="更多操作"
          onClick={e => { e.stopPropagation(); onMenu(it.id, menuAt(e)) }}>
          <Icon name="more" size="s" />
        </button>
      </div>
    </div>
  )
})

export function QuadView({
  items, domain, selectedId, pendingIds, viewDay = today(), client,
  onSelect, onNavigate, onToggle, onMenu, onPriority, onPatch, onPlan, onDates, toast,
}: {
  /** 当前归属下、没做完的待办与问题（App 已经过滤好） */
  items: Item[]
  domain: DomainSel
  viewDay?: string
  selectedId: string | null
  pendingIds: Set<string>
  /** null = 没有本机壳（远程页/假后端）：AI 体检不出现、也不发请求 */
  client: AppClient | null
  onSelect: (id: string) => void
  /** 键盘路径的幂等选中 */
  onNavigate: (id: string) => void
  onToggle: (id: string) => void
  onMenu: (id: string, at: MenuAt) => void
  /** ↑重要 / ↓不重要 按钮 = 改优先级 */
  onPriority: (id: string, p: Priority) => void
  /** 换格与紧急切换：一次 patch，priority 与 manualUrgent 可一起带 */
  onPatch: (id: string, patch: QuadPatch) => void
  /** 哪天做入口直接改计划；截止仍由单独的延期动作处理。 */
  onPlan: (id: string, date: string | null) => void
  onDates?: (item: Item, draft: DateDraft, original: DateEditContext) => Promise<boolean>
  toast: ToastFn
}) {
  const t = today()
  const [dragId, setDragId] = useState<string | null>(null)
  const [chkOpen, setChkOpen] = useState(false)
  const [planPick, setPlanPick] = useState<{ id: string; at: HTMLButtonElement } | null>(null)
  /* 「不用」/「今天不再显示」记的是模块内存——本地 bump 一下让它重渲。
   * chkVer 也进 aiSugs 的 memo 依赖：缓存对象引用稳定，忽略键的变化只有 bump 能带进重算 */
  const [chkVer, setChkVer] = useState(0)
  /* 体检「不用」/「今天不再显示」只在偏好没写进去时回调：报错语气 */
  const failToast = (text: string) => toast(text, { tone: 'error' })

  const cells = useMemo(() => ([1, 2, 3, 4] as QN[]).map(q => [
    q, myDaySort(items.filter(it => quadrant(it, t) === q), t),
  ] as const), [items, t])
  const dragIt = dragId ? items.find(i => i.id === dragId) ?? null : null

  /* ── 游走焦点（返工 r2 · R3，同普通列表）：整页只有一个行停靠点——上次聚焦的行 → 选中行 → 第一行。
   * ↑/↓ 按四格的阅读顺序（重要且紧急 → 重要不紧急 → 紧急不重要 → 不重要不紧急）在行间移动焦点；
   * Home / End 到头尾。只移焦点、不改选中（Enter 仍是打开详情）。 */
  const flatIds = useMemo(() => cells.flatMap(([, list]) => list.map(it => it.id)), [cells])
  const [focusId, setFocusId] = useState<string | null>(null)
  const currentId = (focusId && flatIds.includes(focusId) ? focusId : null)
    ?? (selectedId && flatIds.includes(selectedId) ? selectedId : null)
    ?? flatIds[0] ?? null
  const onQuadKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return
    const row = (e.target as HTMLElement).closest<HTMLElement>('.qrow[data-item-id]')
    if (!row) return
    const cur = flatIds.indexOf(row.dataset['itemId'] ?? '')
    const to = e.key === 'ArrowDown' ? cur + 1 : e.key === 'ArrowUp' ? cur - 1
      : e.key === 'Home' ? 0 : e.key === 'End' ? flatIds.length - 1 : null
    if (to === null) return
    e.preventDefault()
    const id = flatIds[Math.max(0, Math.min(flatIds.length - 1, to))]
    if (!id) return
    setFocusId(id)
    const target = [...e.currentTarget.querySelectorAll<HTMLElement>('.qrow[data-item-id]')].find(r => r.dataset['itemId'] === id)
    target?.focus()
  }

  const checkup = useMemo(() => quadCheckup(items, t), [items, t])
  const findings = checkup.filter(c => !checkupDismissed(c.key, t))
  const hidden = checkupHiddenToday(t)
  /* 琥珀点只在体检展开时挂到行上——收起来的时候格子里不该有来历不明的记号 */
  const marked = new Set(chkOpen ? findings.map(f => f.itemId).filter((x): x is string => !!x) : [])
  const planPickItem = planPick ? items.find(i => i.id === planPick.id) ?? null : null

  /* ── AI 体检（P2 线 D1，返工 r1）
   * 先问 `assist.available`：没回包/没配好 → `aiOn` false，AI 区一个像素都不画（D-2）。
   * 点开体检盒才发；同一天同一归属只发一次，集合变了出「重新检查」（D-4）。
   * 渲染前的现状校验在 `liveSug`——缓存落盘之后事项可能已变。 */
  const avail = useAiAvail(client)
  useAssistVersion()
  const aiOn = avail?.fast === true
  const quadIds = useMemo(() => items.map(it => it.id).sort(), [items])
  const quadIdsKey = quadIds.join(' ')
  const aiState = aiOn && client ? quadAssistState(t, domain, quadIds) : { kind: 'off' } as const
  const aiPending = assistPending('quad', t, domain)
  useEffect(() => {
    if (!chkOpen || !client || !aiOn) return
    /* t 是 render 时的 today()：effect 跑时可能已过零点，旧 t 发了也是白发（1.4.5 C） */
    if (t !== today()) return
    if (quadAssistState(t, domain, quadIds).kind !== 'none') return
    void requestQuadCheckup(client, t, domain, quadIds)
    /* quadIdsKey 涵盖 quadIds 内容；数组本体引用不稳定不进依赖 */
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chkOpen, client, aiOn, t, domain, quadIdsKey, aiState.kind])

  const aiCache = aiState.kind === 'ready' ? aiState.cache : null
  const aiSugs = useMemo(() => {
    if (!aiCache) return []
    const byId = new Map(items.map(it => [it.id, it] as const))
    return aiCache.suggestions.filter(s =>
      !checkupDismissed(`ai:${s.kind}:${s.id}`, t) && liveSug(s, byId.get(s.id), t))
    // eslint-disable-next-line react-hooks/exhaustive-deps -- chkVer 是有意的失效信号：忽略键存模块内存，不进 deps
  }, [aiCache, items, t, chkVer])
  /* 紫点同理：只在 AI 确认可用 + 盒子开着时挂（D-2） */
  const aiMarked = new Set(chkOpen && aiOn ? aiSugs.map(s => s.id) : [])
  const aiAttr = aiState.kind === 'ready' ? aiState.cache : null

  const runAi = (sug: AssistSug) => {
    if (!client || !aiAttr) return
    const it = items.find(i => i.id === sug.id)
    if (!it) return
    const title = it.text
    const attr = { provider: aiAttr.provider, model: aiAttr.model }
    if (sug.kind === 'up')
      void aiWrite(client, attr, 'items.patch', { id: sug.id, priority: 'high' }, '标为重要', title, toast)
    else if (sug.kind === 'down')
      void aiWrite(client, attr, 'items.patch', { id: sug.id, priority: 'normal' }, '改成不重要', title, toast)
    else if (sug.date)
      void aiWrite(client, attr, 'items.setPlanDate', { id: sug.id, date: sug.date },
        `安排到 ${md(sug.date)}`, title, toast)
  }

  const drop = (q: QN) => (e: React.DragEvent) => {
    e.preventDefault()
    const id = e.dataTransfer.getData('text/plain') || dragId
    setDragId(null)
    if (!id) return
    const it = items.find(i => i.id === id)
    if (!it) return
    const r = quadDrop(it, q, t)
    if (r.kind === 'move') onPatch(id, r.patch)
    if (r.kind === 'locked') {
      // 手动标记也在的，顺带清掉（格子不变）；只是自动紧急的，一个字段都不改
      if (r.patch) onPatch(id, r.patch)
      toast(URGENT_LOCKED_TEXT)
    }
  }

  const cell = (q: QN, list: Item[]) => {
    const target = dragIt ? quadDrop(dragIt, q, t).kind : 'stay'
    const dropCls = target === 'move' ? ' drop-ok' : target === 'locked' ? ' drop-no' : ''
    return (
      <section
        className={`qc4 q${q}${dropCls}`}
        data-quad={q}
        aria-label={CELL_META[q].name}
        onDragOver={e => e.preventDefault()}
        onDrop={drop(q)}
      >
        <h3>{CELL_META[q].name}<small>{CELL_META[q].hint}</small><span className="r num">{list.length}</span></h3>
        {q === 1 && list.length > QUAD_WARN_LIMIT && (
          <div className="qw">重要且紧急的事项超过 {QUAD_WARN_LIMIT} 条。可以把一两件拖到「不重要」，或与相关人员商量延后。</div>
        )}
        <div className="qc-list">
          {list.length ? list.map(it => <QuadRow key={it.id} item={it} day={t} viewDay={viewDay} domain={domain}
            selected={selectedId === it.id} pending={pendingIds.has(it.id)}
            marked={marked.has(it.id)} aiMarked={aiMarked.has(it.id)} current={currentId === it.id}
            onFocusRow={setFocusId} onSelect={onSelect} onNavigate={onNavigate} onToggle={onToggle} onMenu={onMenu}
            onPriority={onPriority} onPatch={onPatch} onPlan={onPlan} onDrag={setDragId} />) : <div className="qc-empty" /> }
        </div>
      </section>
    )
  }

  /* ── 体检建议区的游走焦点（1.4.4 B4，B3 复验 r2 · R3）：和事项行同一套——
   * 整个建议区只有一个入口（当前建议行）加它自己的操作按钮在 Tab 顺序里，其余建议行和按钮都是 -1；
   * ↑/↓ 在建议间移动（规则和 AI 两节连成一串），Home / End 到头尾。展开后整页 Tab 停靠数不随建议条数增长。 */
  const chkKeyOf = (s: AssistSug) => `ai:${s.kind}:${s.id}`
  const chkKeys = chkOpen
    ? [...findings.map(c => c.key), ...(aiOn && aiState.kind === 'ready' ? aiSugs.map(chkKeyOf) : [])]
    : []
  const [chkFocus, setChkFocus] = useState<string | null>(null)
  const chkCurrent = (chkFocus && chkKeys.includes(chkFocus) ? chkFocus : null) ?? chkKeys[0] ?? null
  const onChkKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return
    const row = (e.target as HTMLElement).closest<HTMLElement>('.chk-row[data-chk-key]')
    if (!row) return
    const cur = chkKeys.indexOf(row.dataset['chkKey'] ?? '')
    const to = e.key === 'ArrowDown' ? cur + 1 : e.key === 'ArrowUp' ? cur - 1
      : e.key === 'Home' ? 0 : e.key === 'End' ? chkKeys.length - 1 : null
    if (to === null) return
    e.preventDefault()
    const key = chkKeys[Math.max(0, Math.min(chkKeys.length - 1, to))]
    if (!key) return
    setChkFocus(key)
    const target = [...e.currentTarget.querySelectorAll<HTMLElement>('.chk-row[data-chk-key]')].find(r => r.dataset['chkKey'] === key)
    target?.focus()
  }
  /** 建议行自身是入口：带名字、可聚焦；聚焦（Tab 进来或点了里面的按钮）就成为当前建议 */
  const chkRowProps = (key: string, name: string) => ({
    'data-chk-key': key,
    role: 'group' as const,
    'aria-label': name,
    tabIndex: chkCurrent === key ? 0 : -1,
    onFocus: () => setChkFocus(key),
  })
  const chkTab = (key: string) => chkCurrent === key ? 0 : -1

  const chkRow = (c: CheckupItem) => (
    <div className="chk-row" key={c.key} {...chkRowProps(c.key, c.text)} title={c.sub || undefined}>
      <span className={`dot${c.kind !== 'over5' ? ' warn' : ''}`} aria-hidden="true" />
      {/* 每条只留结论；附注挪进悬停提示 */}
      <span className="t">{c.text}</span>
      {c.kind === 'overdue' && c.itemId && (
        <button type="button" className="b sm" tabIndex={chkTab(c.key)} onClick={() => onPlan(c.itemId!, t)}>加到今天</button>
      )}
      {c.kind === 'unplanned' && c.itemId && (
        <button type="button" className="b sm" tabIndex={chkTab(c.key)}
          onClick={e => setPlanPick({ id: c.itemId!, at: e.currentTarget })}>
          设哪天做
        </button>
      )}
      {c.itemId && (
        <button type="button" className="b sm ghost" tabIndex={chkTab(c.key)}
          onClick={() => { dismissCheckup(c.key, t, failToast); setChkVer(v => v + 1) }}>不用</button>
      )}
    </div>
  )

  /* AI 建议行：紫点、「{标题}」{理由}、一个动作按钮 + 「不用」。
   * 写动作全走 runAi（信封 + toast + 撤销），不走 onPlan/onPriority——
   * 那两个是人工路径，没带 __ai 信封，撤回系统认不出来。 */
  const aiRow = (s: AssistSug) => {
    const it = items.find(i => i.id === s.id)
    const label = s.kind === 'up' ? '标为重要'
      : s.kind === 'down' ? '改成不重要'
      : `安排到 ${s.date ? md(s.date) : ''}`
    const key = chkKeyOf(s)
    return (
      <div className="chk-row" key={key} {...chkRowProps(key, `「${it?.text ?? s.id}」${s.reason}`)}>
        <span className="dot ai" aria-hidden="true" />
        <span className="t">「{it?.text ?? s.id}」{s.reason}</span>
        <button type="button" className="b sm" tabIndex={chkTab(key)} onClick={() => runAi(s)}>{label}</button>
        <button type="button" className="b sm ghost" tabIndex={chkTab(key)}
          onClick={() => { dismissCheckup(key, t, failToast); setChkVer(v => v + 1) }}>不用</button>
      </div>
    )
  }

  /* 「重新检查」（D-4）/失败重试：force 绕过「已尝试」锁，用户点了才算。 */
  const rerun = () => {
    if (!client) return
    void requestQuadCheckup(client, t, domain, quadIds, true)
  }

  /* 收起行的计数：AI 只在确认可用后参与（D-2）；规则 0 条时 AI 可用 → 「让 AI 看看」（D-3） */
  const collapsedText = findings.length > 0
    ? `体检：有 ${findings.length} 处可以调整${aiOn && aiSugs.length ? `；AI 有 ${aiSugs.length} 条建议` : ''}`
    : aiOn && aiSugs.length > 0 ? `体检：AI 有 ${aiSugs.length} 条建议`
    : aiOn ? '体检：没有需要调整的 · 让 AI 看看'
    : null

  /* 无未完成（含首次使用）：不画四格、不显示体检行，只留一句说明（E04） */
  if (items.length === 0) {
    return (
      <article className="quad-view" tabIndex={-1}>
        <div className="empty-state">
          <strong>没有未完成的事项</strong>添加待办后，会按截止日和优先级分到四个格子里。
        </div>
      </article>
    )
  }

  return (
    <article className="quad-view" tabIndex={-1} onKeyDown={onQuadKeyDown}>
      {/* 说明句不常驻（紧急的定义两根轴上已经写了），剩下的规则收进「?」，要看再看 */}

      {!hidden && (collapsedText === null ? (
        <p className="chk-line chk-zero">体检：没有需要调整的</p>
      ) : !chkOpen ? (
        <button type="button" className="chk-line" onClick={() => setChkOpen(true)}>
          <span>{collapsedText}</span><span className="sp">看体检 ▾</span>
        </button>
      ) : (
        <div className="chk-box" onKeyDown={onChkKeyDown}>
          <div className="chk-top">
            <b>体检</b><span>只是建议，做了才生效</span>
            <span className="sp">
              <button type="button" className="fb" onClick={() => { hideCheckupToday(t, failToast); setChkVer(v => v + 1); setChkOpen(false) }}>今天不再显示体检</button>
              <button type="button" className="fb" onClick={() => setChkOpen(false)}>收起 ▴</button>
            </span>
          </div>
          {aiOn ? (
            <>
              <div className="chk-sec">
                <h4 className="chk-h">规则查出来的 · {findings.length}</h4>
                {findings.length === 0
                  ? <p className="chk-off">规则没发现要调整的</p>
                  : findings.map(chkRow)}
              </div>
              <div className="chk-sec ai">
                <h4 className="chk-h"><Icon name="spark" size="xs" />AI 建议{aiSugs.length > 0 ? ` · ${aiSugs.length}` : ''}</h4>
                {aiState.kind === 'failed' ? (
                  <p className="chk-off">AI 暂不可用：{humanizeProbeError(aiState.error).text}
                    {'　'}<button type="button" className="lk" onClick={rerun}>重试</button></p>
                ) : aiState.kind === 'ready' ? (
                  <>
                    {/* 集合变了不自动重发（D-4）：挂一条「重新检查」，点了才再发 */}
                    {aiState.stale && (
                      <p className="chk-off">这一组事项变了。
                        <button type="button" className="lk" onClick={rerun}>重新检查</button></p>
                    )}
                    {aiSugs.length === 0
                      ? <p className="chk-off">AI 没发现要调整的</p>
                      : aiSugs.map(aiRow)}
                    <p className="chk-by">{aiState.cache.provider} · {aiState.cache.model}</p>
                  </>
                ) : aiPending ? (
                  <p className="chk-off">AI 正在看这一页…</p>
                ) : null}
              </div>
            </>
          ) : (
            /* AI 没配好/还没回包：体检盒和基线逐字一致——规则行直接列，没有分节标题（D-2） */
            findings.map(chkRow)
          )}
        </div>
      ))}

      <div className="qd">
        <button type="button" className="quad-help" aria-label="四象限怎么分：截止在后天及以前或已逾期、或手动标了紧急的算紧急，重要看优先级。格子之间上下左右都能拖：上下改重要不重要，左右改手动紧急标记，都不动日期；截止临近的移不出紧急列。"
          title="紧急：截止在后天及以前或已逾期，或手动标了紧急；重要看优先级。&#10;格子之间上下左右都能拖：上下改重要不重要，左右改手动紧急标记，都不动日期。&#10;截止临近的移不出紧急列，要移出请改截止日。">?</button>
        <div className="qax">紧急<small>后天及以前截止、已逾期或手动标紧急</small></div>
        <div className="qax">不紧急<small>没截止日或在大后天以后，且没标紧急</small></div>
        <div className="qay">重要</div>
        {cell(1, cells[0]![1])}{cell(2, cells[1]![1])}
        <div className="qay">不重要</div>
        {cell(3, cells[2]![1])}{cell(4, cells[3]![1])}
      </div>

      {planPick && planPickItem && (
        <Popover anchor={planPick.at} width={288} className="dp-pop" onOutside={false} onClose={() => setPlanPick(null)}>
          <DatePanel item={planPickItem} onCancel={() => setPlanPick(null)} onCommit={async (draft, original) => {
            if (!onDates) throw new Error('日期提交未接入')
            const ok = await onDates(planPickItem, draft, original)
            if (ok) setPlanPick(null)
            return ok
          }} />
        </Popover>
      )}
    </article>
  )
}
