/* 桌面组件页（P4）——四象限 / 月历两种视图。
 *
 * 口径全部是主界面那一份：
 *   · 分格/排序 = quadrant + myDaySort（logic.ts 转用）；
 *   · 归日 = 截止/哪天做/提醒日/记录日（logic.ts）；
 *   · 截止文案 = dueText；
 *   · 主题 = 主窗偏好推下来（widget:theme），system 归 matchMedia。
 *
 * 组件里只有三件能做的事：看、勾完成（可撤销）、点开进主窗。
 * 改重要、拖格、改日期一律不做——那是主窗口的活。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Item } from '../types'
import { closable } from '../types'
import type { DoneToken, UndoDoneResult, WidgetPrefsPatch, WidgetSettingsView } from '@core/types.ts'
import { Icon } from '../components/icons'
import { applyTheme, resolveTheme, useSystemDark, type ThemePref } from '../lib/theme'
import { widgetBridge, type Envelope } from './bridge'
import {
  QUAD_NAME, QUAD_ORDER, businessToday, dayChips, dayList, dayListTitle,
  inDomain, markedDays, mdZh, monthCells, monthOf, monthTitle, msToNextBusinessDay,
  nextMonth, prevMonth, quadBuckets, quadChips, type DomainSel, type RowChip,
} from './logic'

/** 撤销窗口 ~5s；重复事项/状态冲突这类提示条 ~3s 自己消失。 */
const UNDO_MS = 5000
const INFO_MS = 3000
/* 恢复事件与紧随的广播通常相邻到达；200ms 兼顾 IPC 调度抖动与可见刷新延迟。
 * 从最后一条广播起算，窗口内只合并请求，不丢变化。 */
const REFRESH_MERGE_MS = 200

/* 令牌由 core 返回；渲染中的标记只控制留位和提示。 */
interface DoneMark {
  title: string
  token?: DoneToken
}

type Toast =
  | { kind: 'undo'; id: string; title: string }
  | { kind: 'info'; text: string }
  | { kind: 'pending'; id: string; title: string }

/* ── 桥调用 ───────────────────────────────────────────────── */

async function call<T>(method: string, params?: object): Promise<T | null> {
  const b = widgetBridge()
  if (!b) return null
  const env: Envelope = await b.call(method, params as Record<string, unknown>)
  if (!env.ok) return null
  return env.value as T
}

/* ── 小组件 ───────────────────────────────────────────────── */

function WCheckbox({ done, follow, label, busy, onToggle }: {
  done: boolean; follow: boolean; label: string; busy: boolean; onToggle: () => void
}) {
  return (
    <button type="button"
      className={`wcb${follow && !done ? ' fu' : ''}${done ? ' done' : ''}`}
      role="checkbox" aria-checked={done} aria-label={label}
      disabled={busy} title={busy ? '处理中' : done ? '撤销完成' : label}
      onClick={e => { e.stopPropagation(); onToggle() }}>
      <span className="cb" />
    </button>
  )
}

/** 格子内列表：内容超出来时底部渐隐（渲染稿 .ql.more），装得下就不遮。 */
function QuadCell({ q, list, t, justDone, busyIds, onToggle, onOpen }: {
  q: (typeof QUAD_ORDER)[number]
  list: Item[]
  t: string
  justDone: ReadonlySet<string>
  busyIds: ReadonlySet<string>
  onToggle: (it: Item) => void
  onOpen: (id: string) => void
}) {
  const listRef = useRef<HTMLDivElement>(null)
  const [more, setMore] = useState(false)
  useEffect(() => {
    const el = listRef.current
    if (!el) return
    const check = (): void => setMore(el.scrollHeight > el.clientHeight + 2)
    check()
    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(check)
      ro.observe(el)
      return () => ro.disconnect()
    }
  }, [list.length])
  return (
    <section className={`qc q${q}`} aria-label={QUAD_NAME[q]}>
      <div className="qh"><span className="qn">{QUAD_NAME[q]}</span><i className="num">{list.length}</i></div>
      <div className={`ql${more ? '' : ' no-fade'}`} ref={listRef}>
        {list.length === 0
          ? <div className="empty">没有</div>
          : list.map(it => (
              <WRow key={it.id} it={it} t={t} ctx="quad" day=""
                struck={justDone.has(it.id)} busy={busyIds.has(it.id)}
                onToggle={onToggle} onOpen={onOpen} />
            ))}
      </div>
    </section>
  )
}

function WRow({ it, t, ctx, day, struck, busy, onToggle, onOpen }: {
  it: Item
  t: string
  ctx: 'quad' | 'day'
  /** ctx='day' 时是哪天——小标写的是「为什么在那天」 */
  day: string
  /** 划线淡出（做完的，或刚勾掉还在撤销窗口里的） */
  struck: boolean
  busy: boolean
  onToggle: (it: Item) => void
  onOpen: (id: string) => void
}) {
  const done = it.status === 'DONE' || struck
  const chips: RowChip[] = ctx === 'day' ? dayChips(it, day, t) : quadChips(it, t)
  return (
    <div className="r" role="button" tabIndex={0}
      onClick={() => onOpen(it.id)}
      onKeyDown={e => {
        if (e.target !== e.currentTarget) return
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(it.id) }
      }}>
      {closable(it.type) ? (
        <WCheckbox done={done} follow={it.status === 'FOLLOW_UP'} busy={busy}
          label={it.status === 'DONE' || struck ? `撤销${it.type === 'SITE_ISSUE' ? '闭环' : '完成'}「${it.text}」` : `${it.type === 'SITE_ISSUE' ? '闭环' : '完成'}「${it.text}」`}
          onToggle={() => onToggle(it)} />
      ) : (
        <span className="rec" title="记录" role="img" aria-label="记录"><Icon name="rec" size="xs" /></span>
      )}
      {it.type === 'SITE_ISSUE' && (
        <span className="wn" title="问题" role="img" aria-label="问题"><Icon name="warn" size="xs" /></span>
      )}
      <span className={`t${done ? ' x' : ''}`} title={it.text}>{it.text}</span>
      {chips.map(c => c.kind === 'remind' ? (
        /* .rem：窄宽度下整条隐藏（widget.css）；.ct 是省略号的落点（I3） */
        <span key={c.kind} className="c rem" title={`提醒 ${c.text}`}>
          <Icon name="bell" size="xs" /><span className="ct">{c.text}</span>
        </span>
      ) : ctx === 'day' ? (
        <span key={c.kind} className={`tag${c.hot ? ' red' : ''}`}>
          {c.kind === 'due' ? '截止' : '安排'}
        </span>
      ) : (
        <span key={c.kind} className={`c${c.hot ? ' red' : ''}`} title={c.text}>
          <Icon name={c.icon} size="xs" /><span className="ct">{c.text}</span>
        </span>
      ))}
    </div>
  )
}

/* ── 主组件 ───────────────────────────────────────────────── */

export default function WidgetApp() {
  const [view, setView] = useState<WidgetSettingsView | null>(null)
  const [items, setItems] = useState<Item[]>([])
  const [t, setT] = useState(() => businessToday())
  const [themePref, setThemePref] = useState<ThemePref>('system')
  const systemDark = useSystemDark()
  /* 月历翻月与选日 */
  const [selDay, setSelDay] = useState(t)
  const [cursor, setCursor] = useState(monthOf(t))
  /* 勾完成后的撤销窗口：id → 标记（标题 + 权威版本戳）。期间行留在原位、打勾划线。 */
  const [doneMarks, setDoneMarks] = useState<ReadonlyMap<string, DoneMark>>(new Map())
  const inFlight = useRef(new Set<string>())
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(new Set())
  const [toast, setToast] = useState<Toast | null>(null)
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  const infoTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  /* 选中日还在「今天」就跟着业务日走；手动挑过别的日子就停住（r2-N1）。 */
  const followToday = useRef(true)
  const rootRef = useRef<HTMLDivElement>(null)
  const [narrow, setNarrow] = useState(false)

  /* ── 取数与订阅 ── */
  const reload = useCallback(async () => {
    const list = await call<Item[]>('items.list')
    if (list) setItems(list)
  }, [])

  /* 隐藏时只记录变化；恢复与广播共用串行刷新队列（r2）。 */
  const tRef = useRef(t)

  /* 把「今天」推进到 next：跟着今天的选中日与月历游标一起挪；
   * 手动挑过别的日子就停住（r2-N1）。 */
  const applyBusinessDay = useCallback((next: string): void => {
    tRef.current = next
    if (followToday.current) { setSelDay(next); setCursor(monthOf(next)) }
    setT(next)
  }, [])

  useEffect(() => {
    const b = widgetBridge()
    let offChange: (() => void) | undefined
    let offTheme: (() => void) | undefined
    let active = true
    let dirty = false
    let refreshing = false
    let refreshTimer: ReturnType<typeof setTimeout> | null = null
    const isHidden = (): boolean => document.visibilityState === 'hidden'
    const cancelScheduled = (): void => {
      if (refreshTimer !== null) clearTimeout(refreshTimer)
      refreshTimer = null
    }
    const scheduleRefresh = (): void => {
      if (!active || isHidden() || refreshing || !dirty) return
      cancelScheduled()
      refreshTimer = setTimeout(() => {
        refreshTimer = null
        void refresh()
      }, REFRESH_MERGE_MS)
    }
    /* 数据与偏好共用一个在途标记；两项都结束后才允许下一轮。
     * 查询前清 dirty，查询中到达的任何广播会重新置真，完成后再补一次。 */
    const refresh = async (initial = false): Promise<void> => {
      if (!active || refreshing || (!initial && (isHidden() || !dirty))) return
      dirty = false
      refreshing = true
      const [list, settings] = await Promise.allSettled([
        call<Item[]>('items.list'), call<WidgetSettingsView>('widget.settings'),
      ])
      if (!active) return
      if (list.status === 'fulfilled') {
        if (list.value) setItems(list.value)
      } else console.error('组件数据刷新失败', list.reason)
      if (settings.status === 'fulfilled') {
        if (settings.value) {
          setView(settings.value)
          setThemePref((settings.value.theme as ThemePref) ?? 'system')
        }
      } else console.error('组件偏好刷新失败', settings.reason)
      refreshing = false
      scheduleRefresh()
    }
    const onRestored = (): void => {
      /* 先按墙上时间校准业务日；不依赖午夜回调是否曾运行（I2-r1）。 */
      const next = businessToday()
      if (next !== tRef.current) applyBusinessDay(next)
      scheduleRefresh()
    }
    if (b) {
      // 首屏仍加载一次；广播若在首拉期间到达，同样记 dirty 并串行补拉。
      void refresh(true)
      offChange = b.onChanged(() => {
        dirty = true
        if (isHidden() || refreshing) return
        // 恢复补拉等待中继续合并；普通可见变化保持原有即时刷新。
        if (refreshTimer !== null) scheduleRefresh()
        else queueMicrotask(() => {
          // 同一轮开合的文档事件可能后到；开始查询前再次核对可见性。
          if (active && !isHidden() && !refreshing && dirty) void refresh()
        })
      })
      offTheme = b.onTheme(pref => setThemePref(pref as ThemePref))
    }
    const onVis = (): void => {
      if (isHidden()) cancelScheduled()
      else onRestored()
    }
    document.addEventListener('visibilitychange', onVis)
    const pending = timers.current
    const info = infoTimer.current
    return () => {
      active = false
      cancelScheduled()
      document.removeEventListener('visibilitychange', onVis)
      offChange?.()
      offTheme?.()
      for (const tm of pending.values()) clearTimeout(tm)
      if (info) clearTimeout(info)
    }
  }, [applyBusinessDay])

  /* 主题：偏好 + 系统深浅 → data-theme */
  useEffect(() => {
    applyTheme(resolveTheme(themePref, systemDark))
  }, [themePref, systemDark])

  /* 跨日：到下一个 +08:00 子夜就换「今天」。隐藏/休眠让这个回调迟到或
   * 漏跑也不怕——恢复可见时 onRestored 会无查询校准一次（r1-I2）。 */
  useEffect(() => {
    const tm = setTimeout(() => {
      applyBusinessDay(businessToday())
    }, msToNextBusinessDay(Date.now()))
    return () => clearTimeout(tm)
  }, [t, applyBusinessDay])

  /* 窄宽度：<360 → .narrow。jsdom 没有 ResizeObserver 时退回一次性量宽。 */
  useEffect(() => {
    const el = rootRef.current
    if (!el) return
    const measure = (w: number): void => setNarrow(w < 360)
    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(entries => {
        for (const en of entries) measure(en.contentRect.width)
      })
      ro.observe(el)
      return () => ro.disconnect()
    }
    measure(el.clientWidth)
  }, [])

  /* ── 偏好写回（本机 meta，不走同步） ── */
  const patch = useCallback((p: WidgetPrefsPatch) => {
    setView(v => v ? { ...v, ...p } : v)
    void call<WidgetSettingsView>('widget.configure', p).then(v => { if (v) setView(v) })
  }, [])

  /* ── 勾完成 / 撤销 ── */
  const clearMark = useCallback((id: string) => {
    const tm = timers.current.get(id)
    if (tm) { clearTimeout(tm); timers.current.delete(id) }
    setDoneMarks(m => {
      if (!m.has(id)) return m
      const n = new Map(m); n.delete(id); return n
    })
    setToast(t0 => ((t0?.kind === 'undo' || t0?.kind === 'pending') && t0.id === id ? null : t0))
  }, [])

  const showInfo = useCallback((text: string) => {
    if (infoTimer.current) clearTimeout(infoTimer.current)
    setToast({ kind: 'info', text })
    infoTimer.current = setTimeout(() => {
      infoTimer.current = null
      setToast(t0 => (t0?.kind === 'info' ? null : t0))
    }, INFO_MS)
  }, [])

  /** 撤销窗到期：只清组件自己的临时标记（划线留位）。不再本地强写 DONE——
   *  同步若已把它改回/改掉，强写会凭空藏一条没做完的事（r2-I2 场景 A）。
   *  行去留由已拉回/随后广播回来的权威数据说了算。 */
  const expireMark = useCallback((id: string) => {
    clearMark(id)
  }, [clearMark])

  const beginWrite = useCallback((id: string) => {
    if (inFlight.current.has(id)) return false
    inFlight.current.add(id)
    setBusyIds(new Set(inFlight.current))
    return true
  }, [])
  const endWrite = useCallback((id: string) => {
    inFlight.current.delete(id)
    setBusyIds(new Set(inFlight.current))
  }, [])

  const undoDone = useCallback(async (id: string, currentMark?: DoneMark) => {
    const mark = doneMarks.get(id) ?? currentMark
    if (!mark?.token || !beginWrite(id)) return
    try {
      const result = await call<UndoDoneResult>('items.undoDone', { id, token: mark.token })
      clearMark(id)
      if (result === null) {
        showInfo(`「${mark.title}」没能撤销`)
        return
      }
      if (result.outcome === 'conflict') {
        showInfo(`「${mark.title}」状态已变化，未撤销`)
        await reload()
        return
      }
      if (result.item) setItems(list => list.map(x => x.id === id ? result.item! : x))
    } catch {
      clearMark(id)
      showInfo(`「${mark.title}」没能撤销`)
    } finally { endWrite(id) }
  }, [doneMarks, beginWrite, endWrite, clearMark, showInfo, reload])

  const onToggle = useCallback((it: Item) => {
    const id = it.id
    if (doneMarks.has(id)) { void undoDone(id); return }
    if (it.status === 'DONE') {
      void undoDone(id, { title: it.text, token: { updatedAtMs: it.updatedAtMs, statusUpdatedAtMs: it.statusUpdatedAtMs } })
      return
    }
    if (!beginWrite(id)) return
    setDoneMarks(m => new Map(m).set(id, { title: it.text }))
    setToast({ kind: 'pending', id, title: it.text })
    void (async () => {
      try {
        const result = await call<{ item: Item; undoToken?: DoneToken }>('items.toggleDone', { id })
        if (result === null) {
          clearMark(id)
          showInfo(`「${it.text}」没能完成`)
          return
        }
        const after = result.item
        setItems(list => list.map(x => x.id === id ? after : x))
        if (after.status !== 'DONE') {
          clearMark(id)
          showInfo(`已完成本次「${it.text}」${after.dueAt ? `，下次 ${mdZh(after.dueAt)}` : ''}`)
          return
        }
        if (!result.undoToken) {
          clearMark(id)
          showInfo(`已完成「${it.text}」`)
          return
        }
        setDoneMarks(m => new Map(m).set(id, { title: it.text, token: result.undoToken }))
        setToast({ kind: 'undo', id, title: it.text })
        timers.current.set(id, setTimeout(() => expireMark(id), UNDO_MS))
      } catch {
        clearMark(id)
        showInfo(`「${it.text}」没能完成`)
      } finally { endWrite(id) }
    })()
  }, [doneMarks, beginWrite, endWrite, clearMark, expireMark, showInfo, undoDone])

  const undoToast = useCallback(() => {
    if (!toast || toast.kind !== 'undo') return
    void undoDone(toast.id)
  }, [toast, undoDone])

  const openItem = useCallback((id: string) => { widgetBridge()?.openItem(id) }, [])
  const openMain = useCallback(() => { widgetBridge()?.openMain() }, [])

  /* ── 视图数据 ──
   * doneMarks（勾掉还在撤销窗里的）对分格/列表按 OPEN 摆——
   * 行留在原位划线，等窗口期过或权威数据送回来再出格。 */
  const domItems = useMemo(() => {
    const list = items.filter(it => inDomain(it, view?.domain ?? 'work'))
    if (doneMarks.size === 0) return list
    return list.map(it => doneMarks.has(it.id) ? { ...it, status: 'OPEN' as const } : it)
  }, [items, view?.domain, doneMarks])
  const buckets = useMemo(() => quadBuckets(domItems, t), [domItems, t])
  const marked = useMemo(() => markedDays(domItems), [domItems])
  const dayItems = useMemo(() => dayList(domItems, selDay, t), [domItems, selDay, t])
  const cells = useMemo(() => monthCells(cursor, t), [cursor, t])
  const unfinished = useMemo(
    () => domItems.filter(it => closable(it.type) && it.status !== 'DONE').length,
    [domItems])

  /* 点某天：选中它；不在当前月时月历跟过去（同侧栏的「跟过去」口径）。
   * 选的还是今天就继续跟业务日走，选了别的日子就不跟（r2-N1）。 */
  const pickDay = useCallback((d: string) => {
    followToday.current = d === t
    setSelDay(d)
    setCursor(monthOf(d))
  }, [t])

  if (!view) {
    return <div className="wdg" ref={rootRef}><div className="boot">{widgetBridge() ? '加载中…' : '请从桌面组件打开此页面。'}</div></div>
  }

  const domSel: DomainSel = (view.domain ?? 'work') as DomainSel

  return (
    <div className={`wdg${narrow ? ' narrow' : ''}`} ref={rootRef}
      onMouseEnter={() => { void call('widget.hover', { inside: true }) }}
      onMouseLeave={() => { void call('widget.hover', { inside: false }) }}>
      {/* 顶栏：整条可拖 */}
      <header className="tb">
        <span className="logo" aria-hidden="true" />
        <div className="seg" role="group" aria-label="视图">
          {(['quad', 'month'] as const).map(v => (
            <button key={v} type="button" className={view.view === v ? 'on' : ''}
              aria-pressed={view.view === v}
              onClick={() => patch({ view: v })}>
              {v === 'quad' ? '四象限' : '月历'}
            </button>
          ))}
        </div>
        <span className="sp" />
        <button type="button" className="ib wopen" title="打开主窗口" aria-label="打开主窗口" onClick={openMain}>
          <Icon name="open" size="s" />
        </button>
        <button type="button" className={`ib${view.pinned ? ' on' : ''}`}
          title={view.pinned ? '取消置顶' : '置顶'}
          aria-label={view.pinned ? '取消置顶' : '置顶'}
          aria-pressed={view.pinned}
          onClick={() => patch({ pinned: !view.pinned })}>
          <Icon name={view.pinned ? 'pinF' : 'pin'} size="s" />
        </button>
        <button type="button" className="ib" title="隐藏" aria-label="隐藏"
          onClick={() => patch({ open: false })}>
          <Icon name="x" size="s" />
        </button>
      </header>

      {/* 第二行：归属 + 未完成计数 */}
      <div className="bar">
        <div className="dom" role="group" aria-label="归属">
          {(['work', 'daily', 'all'] as const).map(dv => (
            <button key={dv} type="button" className={domSel === dv ? 'on' : ''}
              aria-pressed={domSel === dv}
              onClick={() => patch({ domain: dv })}>
              {({ work: '工程', daily: '日常', all: '全部' } as const)[dv]}
            </button>
          ))}
        </div>
        {view.view === 'quad' && <span className="cnt num">未完成 {unfinished} 条</span>}
      </div>

      {/* 四象限 */}
      {view.view === 'quad' && (
        <div className="qg">
          {QUAD_ORDER.map(q => (
            <QuadCell key={q} q={q} list={buckets[q]} t={t}
              justDone={new Set(doneMarks.keys())} busyIds={busyIds} onToggle={onToggle} onOpen={openItem} />
          ))}
        </div>
      )}

      {/* 月历 */}
      {view.view === 'month' && (
        <>
          <div className="mh">
            <b>{monthTitle(cursor, narrow)}</b>
            <span className="sp" />
            <button type="button" className="chev" aria-label="上个月"
              onClick={() => setCursor(prevMonth(cursor))}>
              <Icon name="chevL" size="xs" />
            </button>
            <button type="button" className="chev" aria-label="下个月"
              onClick={() => setCursor(nextMonth(cursor))}>
              <Icon name="chev" size="xs" />
            </button>
            <button type="button" className="today" onClick={() => pickDay(t)}>今天</button>
          </div>
          <div className="mg" role="grid" aria-label="选择要看的日子">
            {(['一', '二', '三', '四', '五', '六', '日'] as const).map(w => (
              <i key={w} className="wd">{w}</i>
            ))}
            {cells.map(c => (
              <button type="button" key={c.key} role="gridcell"
                className={`d${c.cur ? '' : ' o'}${c.isToday ? ' t' : ''}${marked.has(c.key) ? ' r' : ''}${c.key === selDay ? ' on' : ''}`}
                aria-pressed={c.key === selDay}
                aria-label={`${c.key}${c.isToday ? ' 今天' : ''}${marked.has(c.key) ? ' 有事项' : ''}`}
                onClick={() => pickDay(c.key)}>
                <span className="num">{c.n}</span>
              </button>
            ))}
          </div>
          <div className="dl">
            <div className="dlh"><b>{dayListTitle(selDay, t)}</b><i>{dayItems.length} 条</i></div>
            <div className="dll">
              {dayItems.length === 0
                ? <div className="empty">没有</div>
                : dayItems.map(it => (
                    <WRow key={it.id} it={it} t={t} ctx="day" day={selDay}
                      struck={doneMarks.has(it.id)} busy={busyIds.has(it.id)}
                      onToggle={onToggle} onOpen={openItem} />
                  ))}
            </div>
          </div>
        </>
      )}

      {/* 底部浮条：撤销窗 / 提示（重复事项「下次」、状态已变、失败） */}
      {toast && (
        <div className="toast" role="status">
          <span className="t">{toast.kind === 'undo' ? `已完成「${toast.title}」` : toast.kind === 'pending' ? `处理中「${toast.title}」` : toast.text}</span>
          {toast.kind === 'undo' && <button type="button" disabled={busyIds.has(toast.id)} onClick={undoToast}>撤销</button>}
        </div>
      )}
    </div>
  )
}
