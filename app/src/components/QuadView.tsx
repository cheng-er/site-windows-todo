/* 四象限页（P1 批次 5）：没做完的待办+问题按「重要 × 紧急」分四格。
 *
 * 定死的两条规矩：
 *   · 格子只能**上下**换——改的是优先级。左右是截止日定的，拖不动，
 *     落了也只弹一句提示，不动数据。
 *   · 分格与格内排序和「我的一天」是**同一个函数**（lib/item 的
 *     quadrant / myDaySort），两边不可能漂成两套口径。
 *
 * 体检只有规则（逾期没排进今天、重要不紧急快到期还没排日子、
 * 重要且紧急超 5 件），没有 AI——这是任务单的明确排除项。
 * 「不用」/「今天不再显示」记内存，按天过期，不落盘。 */

import { useLayoutEffect, useRef, useState } from 'react'
import type { Item, Priority } from '../types'
import { dueText, today } from '../lib/date'
import { DOMAIN_LABEL, isInMyDay, myDaySort, quadrant, remindChip, type DomainSel } from '../lib/item'
import {
  checkupDismissed, checkupHiddenToday, dismissCheckup, hideCheckupToday,
  fitCount, quadCheckup, QUAD_WARN_LIMIT, type CheckupItem,
} from '../lib/quad'
import { CompletionButton } from './CompletionButton'
import { Icon } from './icons'
import { Popover } from './Popover'
import { PlanPicker } from './pickers'
import type { MenuAt } from './ItemRow'

const CELL_META = {
  1: { name: '重要且紧急', hint: '先做' },
  2: { name: '重要，不紧急', hint: '排上日子' },
  3: { name: '紧急，不重要', hint: '集中处理' },
  4: { name: '不重要，不紧急', hint: '有空再做' },
} as const

type QN = keyof typeof CELL_META
/** 左列（1/3）是「紧急」，右列（2/4）是「不紧急」——列号相同才能上下拖 */
const colOf = (q: QN): 'urgent' | 'calm' => (q === 1 || q === 3 ? 'urgent' : 'calm')

/* ── 行小标（返工 r1＋终验 D4）：顺序钉死——截止日、提醒、其余。
 * 放不下的从后往前收成一枚「+N」：先消失的永远不能是截止/提醒。
 * 标题保 min-width:45%，小标按行宽预算折叠，徽标自身不参与收缩。
 * 首渲量每枚小标的 offsetWidth 累加（offsetWidth 不依赖 offsetParent），
 * 之后按容器实际宽度决定露出几个；折叠内容进 +N 的 title，不丢信息。 */
interface MetaChip { key: string; cls?: string; label: string; icon?: 'bell' }

function QRowMeta({ chips, rowContent }: { chips: MetaChip[]; rowContent: string }) {
  const ref = useRef<HTMLSpanElement>(null)
  const widths = useRef<number[]>([])
  /* 行内容变了就作废旧 fit，先全放再量；只改标题时行宽可能完全不变，
     不能指望 ResizeObserver 代替内容依赖（终验 8.3）。 */
  const [fit, setFit] = useState<{ sig: string; n: number } | null>(null)
  const sig = JSON.stringify([rowContent, chips])
  const shown = fit?.sig === sig ? Math.min(fit.n, chips.length) : chips.length

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const measure = () => {
      const row = el.parentElement
      if (!row) return
      const cs = [...el.querySelectorAll<HTMLElement>('.c:not(.more)')]
      if (cs.length === chips.length) widths.current = cs.map(c => c.offsetWidth)
      /* 宽度全 0 = 没有真布局（jsdom/隐藏）→ 全放不折叠 */
      if (!widths.current.length || widths.current.every(w => w === 0)) return
      /* 不能把当前已折叠的 qmeta 宽度作为预算，否则无法再展开。
       * 正确预算 = 行宽 − 标题占位（保底 45%，内容更长按实际）− 其余
       * 在流兄弟 − 行 gap。 */
      const rowW = row.clientWidth
      const rowStyle = getComputedStyle(row)
      const rowGap = parseFloat(rowStyle.columnGap || rowStyle.gap) || 12
      const inFlow = ([...row.children] as HTMLElement[])
        .filter(c => c !== el && getComputedStyle(c).position !== 'absolute')
      /* 标题占多少：flex 撑满的盒宽不是内容宽（scrollWidth 跟着盒走），
       * 临时摘掉 flex 量自然宽——min-width:45% 仍在，量到的就是
       * max(内容宽, 45%)，正是小标要绕开的占位。同步读写不闪屏。 */
      const titleEl = inFlow.find(c => c.classList.contains('row-title'))
      let titleHold = rowW * 0.45
      if (titleEl) {
        const prev = titleEl.style.flex
        titleEl.style.flex = 'none'
        titleHold = Math.max(titleEl.offsetWidth, titleHold)
        titleEl.style.flex = prev
      }
      const others = inFlow
        .filter(c => !c.classList.contains('row-title'))
        .reduce((s, c) => s + c.offsetWidth, 0)
      /* 同步量徽标真宽，不用估值；尚未折叠时也要预留完整「+N」。
         临时探针不进布局，量完立即移除，不影响 React 管理的子节点。 */
      const probe = document.createElement('span')
      probe.className = 'c more'
      probe.textContent = `+${chips.length}`
      probe.style.position = 'absolute'
      probe.style.visibility = 'hidden'
      el.appendChild(probe)
      const moreW = probe.offsetWidth
      probe.remove()
      const fixed = others + rowGap * inFlow.length
      /* 长标题可以省略，但不能把徽标挤裁；标题的 45% 保底仍优先。 */
      titleHold = Math.min(titleHold, Math.max(rowW * 0.45, rowW - fixed - moreW))
      const metaStyle = getComputedStyle(el)
      const metaGap = parseFloat(metaStyle.columnGap || metaStyle.gap) || 6
      const n = fitCount(widths.current, rowW - titleHold - fixed, metaGap, moreW)
      setFit(prev => prev?.sig === sig && prev.n === n ? prev : { sig, n })
    }
    measure()
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null
    if (ro && el.parentElement) ro.observe(el.parentElement)
    window.addEventListener('resize', measure)
    return () => { ro?.disconnect(); window.removeEventListener('resize', measure) }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 行内容及 chips 的语义变更由 sig 表达
  }, [sig])

  if (!chips.length) return null
  return (
    <span className="row-meta qmeta" ref={ref}>
      {chips.slice(0, shown).map(c => (
        <span key={c.key} className={c.cls ? `c ${c.cls}` : 'c'}>
          {c.icon === 'bell' && <Icon name="bell" size="xs" />}{c.label}
        </span>
      ))}
      {shown < chips.length && (
        <span className="c more" title={chips.slice(shown).map(c => c.label).join('、')}>+{chips.length - shown}</span>
      )}
    </span>
  )
}

const menuAt = (e: React.MouseEvent | React.KeyboardEvent): MenuAt => {
  if ('clientX' in e && (e.clientX || e.clientY)) return { x: e.clientX, y: e.clientY }
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
  return { x: Math.min(r.right - 12, window.innerWidth - 200), y: r.top + r.height / 2 }
}

export function QuadView({
  items, domain, selectedId, pendingIds,
  onSelect, onNavigate, onToggle, onMenu, onPriority, onPlan, toast,
}: {
  /** 当前归属下、没做完的待办与问题（App 已经过滤好） */
  items: Item[]
  domain: DomainSel
  selectedId: string | null
  pendingIds: Set<string>
  onSelect: (id: string) => void
  /** 键盘路径的幂等选中 */
  onNavigate: (id: string) => void
  onToggle: (id: string) => void
  onMenu: (id: string, at: MenuAt) => void
  /** 上下换格 = 改优先级；↑重要 / ↓不重要 按钮走同一条路 */
  onPriority: (id: string, p: Priority) => void
  /** 安排日入口：「☀ 今天」和体检的「排个日子」共用。
   *  逾期的安排进今天由 App 的延期队列接住，这里不感知。 */
  onPlan: (id: string, date: string | null) => void
  toast: (text: string) => void
}) {
  const t = today()
  const [dragId, setDragId] = useState<string | null>(null)
  const [chkOpen, setChkOpen] = useState(false)
  const [planPick, setPlanPick] = useState<{ id: string; at: DOMRect } | null>(null)
  /* 「不用」/「今天不再显示」记的是模块内存——本地 bump 一下让它重渲 */
  const [, setChkVer] = useState(0)

  const cells: [QN, Item[]][] = ([1, 2, 3, 4] as QN[]).map(q => [
    q, myDaySort(items.filter(it => quadrant(it, t) === q), t),
  ])
  const dragIt = dragId ? items.find(i => i.id === dragId) ?? null : null
  const dragFrom = dragIt ? quadrant(dragIt, t) : null

  const findings = quadCheckup(items, t).filter(c => !checkupDismissed(c.key, t))
  const hidden = checkupHiddenToday(t)
  /* 琥珀点只在体检展开时挂到行上——收起来的时候格子里不该有来历不明的记号 */
  const marked = new Set(chkOpen ? findings.map(f => f.itemId).filter((x): x is string => !!x) : [])
  const planPickItem = planPick ? items.find(i => i.id === planPick.id) ?? null : null

  const drop = (q: QN) => (e: React.DragEvent) => {
    e.preventDefault()
    const id = e.dataTransfer.getData('text/plain') || dragId
    setDragId(null)
    if (!id) return
    const it = items.find(i => i.id === id)
    if (!it) return
    const from = quadrant(it, t)
    if (from === q) return
    if (colOf(from) === colOf(q)) {
      onPriority(id, q <= 2 ? 'high' : 'normal')
    } else {
      toast('左右拖不动：紧急只看截止日，要改请改截止日')
    }
  }

  const row = (it: Item) => {
    const due = dueText(it.dueAt)
    const hot = it.dueAt ? (due?.overdue || it.dueAt === t) : false
    return (
      <div
        key={it.id}
        className={`row qrow${pendingIds.has(it.id) ? ' pending' : ''}`}
        data-item-id={it.id}
        role="option"
        aria-selected={selectedId === it.id}
        tabIndex={0}
        draggable
        onDragStart={e => {
          e.dataTransfer.setData('text/plain', it.id)
          e.dataTransfer.effectAllowed = 'move'
          setDragId(it.id)
        }}
        onDragEnd={() => setDragId(null)}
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
          {marked.has(it.id) && <i className="mk2" aria-hidden="true" title="体检提到了这条" />}
          <CompletionButton
            done={false}
            follow={it.status === 'FOLLOW_UP'}
            onToggle={() => onToggle(it.id)}
            tabIndex={-1}
            title={it.status === 'FOLLOW_UP' ? '跟进中 · 点击闭环' : '标记完成'}
          />
          {it.type === 'SITE_ISSUE' && (
            <span className="ty p" title="问题" role="img" aria-label="问题"><Icon name="warn" size="s" /></span>
          )}
          <div className="row-title" title={it.text}>{it.text}</div>
          <QRowMeta rowContent={JSON.stringify([
            it.text, it.type, it.status, it.domain, it.dueAt, it.remindAt, it.myDayDate, marked.has(it.id),
          ])} chips={(() => {
            /* 顺序钉死：截止日 → 提醒 → 其余（今天做、归属）。
               「从后往前收」意味着排最前的截止/提醒只要放得下就必须在 */
            const chips: MetaChip[] = []
            if (due) chips.push({ key: 'due', cls: ` num${hot ? ' red' : ''}`, label: due.text })
            const rm = remindChip(it)
            if (rm) chips.push({ key: 'rm', cls: ' num', label: rm, icon: 'bell' })
            if (isInMyDay(it, t)) chips.push({ key: 'day', label: '☀ 今天做' })
            if (domain === 'all') chips.push({ key: 'dom', label: DOMAIN_LABEL[it.domain] })
            return chips
          })()} key={it.id} />
          <span className="qops">
            {it.priority === 'high'
              ? <button type="button" className="b sm" onClick={e => { e.stopPropagation(); onPriority(it.id, 'normal') }} title="移到下面一格">↓ 不重要</button>
              : <button type="button" className="b sm" onClick={e => { e.stopPropagation(); onPriority(it.id, 'high') }} title="移到上面一格">↑ 重要</button>}
            {!isInMyDay(it, t) && (
              <button type="button" className="b sm" onClick={e => { e.stopPropagation(); onPlan(it.id, t) }} title="加进我的一天">☀ 今天</button>
            )}
          </span>
          <button type="button" className="row-menu" tabIndex={-1}
            aria-label={`${it.text} 的更多操作`} title="更多操作"
            onClick={e => { e.stopPropagation(); onMenu(it.id, menuAt(e)) }}>
            <Icon name="more" size="s" />
          </button>
        </div>
      </div>
    )
  }

  const cell = (q: QN, list: Item[]) => {
    const dropCls = dragFrom === null ? '' : q === dragFrom ? '' : colOf(q) === colOf(dragFrom) ? ' drop-ok' : ' drop-no'
    return (
      <section
        className={`qc4 q${q}${dropCls}`}
        data-quad={q}
        aria-label={CELL_META[q].name}
        onDragOver={e => e.preventDefault()}
        onDrop={drop(q)}
      >
        <h3>{CELL_META[q].name}<small>{CELL_META[q].hint}</small><span className="r num">{list.length} 件</span></h3>
        {q === 1 && list.length > QUAD_WARN_LIMIT && (
          <div className="qw">同时盯 {list.length} 件太多了。挑一两件往下拖成不重要，或者跟相关的人商量往后排。</div>
        )}
        <div className="qc-list">
          {list.length ? list.map(row) : <div className="qc-empty">没有</div>}
        </div>
      </section>
    )
  }

  const chkRow = (c: CheckupItem) => (
    <div className="chk-row" key={c.key}>
      <span className={`dot${c.kind !== 'over5' ? ' warn' : ''}`} aria-hidden="true" />
      <span className="t">{c.text}<small>{c.sub}</small></span>
      {c.kind === 'overdue' && c.itemId && (
        <button type="button" className="b sm" onClick={() => onPlan(c.itemId!, t)}>加进今天</button>
      )}
      {c.kind === 'unplanned' && c.itemId && (
        <button type="button" className="b sm"
          onClick={e => setPlanPick({ id: c.itemId!, at: e.currentTarget.getBoundingClientRect() })}>
          排个日子
        </button>
      )}
      {c.itemId && (
        <button type="button" className="b sm ghost"
          onClick={() => { dismissCheckup(c.key, t); setChkVer(v => v + 1) }}>不用</button>
      )}
    </div>
  )

  return (
    <article className="quad-view" tabIndex={-1}>
      <header className="page-head">
        <div className="eye">{DOMAIN_LABEL[domain]} · 没做完的都在这里</div>
        <h1>四象限</h1>
        <p className="lede">紧急看截止日（今明两天或已逾期），重要看优先级。格子之间只能上下拖——改的是重要不重要，不动日期。</p>
      </header>

      {!hidden && (findings.length === 0 ? (
        <p className="chk-line chk-zero">体检：没发现要调整的</p>
      ) : !chkOpen ? (
        <button type="button" className="chk-line" onClick={() => setChkOpen(true)}>
          <span>体检：有 {findings.length} 处可以调整</span><span className="sp">看体检 ▾</span>
        </button>
      ) : (
        <div className="chk-box">
          <div className="chk-top">
            <b>体检</b><span>只是建议，做了才生效</span>
            <span className="sp">
              <button type="button" className="fb" onClick={() => { hideCheckupToday(t); setChkVer(v => v + 1); setChkOpen(false) }}>今天不再显示体检</button>
              <button type="button" className="fb" onClick={() => setChkOpen(false)}>收起 ▴</button>
            </span>
          </div>
          {findings.map(chkRow)}
        </div>
      ))}

      <div className="qd">
        <span />
        <div className="qax">紧急<small>今明两天截止或已逾期</small></div>
        <div className="qax">不紧急<small>没截止日，或在后天以后</small></div>
        <div className="qay">重要</div>
        {cell(1, cells[0]![1])}{cell(2, cells[1]![1])}
        <div className="qay">不重要</div>
        {cell(3, cells[2]![1])}{cell(4, cells[3]![1])}
      </div>

      {planPick && planPickItem && (
        <Popover anchor={planPick.at} onClose={() => setPlanPick(null)}>
          <PlanPicker
            value={planPickItem.myDayDate}
            dueAt={planPickItem.dueAt}
            onPick={d => { onPlan(planPick.id, d); setPlanPick(null) }}
          />
        </Popover>
      )}
    </article>
  )
}
