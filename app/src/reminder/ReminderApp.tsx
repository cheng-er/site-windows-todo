/* 提醒卡片渲染（P1 批次 6）
 *
 * 哑巴壳：main 推下来什么视图就画什么，动作一律回 `reminders.act`。
 * `cardId` 是这次弹出的序号，act 必须带上——陈旧卡片的迟到点击会被 main 丢掉。
 *
 * 键盘规矩（任务单 §3.1 + 返工 r1/r2-D5）：
 *   · 1～5 选「稍后」档位，Esc/关闭 = 知道了，Enter = 完成；
 *   · **卡片不抢焦点**——窗口 showInactive 弹出，没焦点的窗口本就收不到按键；
 *     这里照样显式查焦点：按键只有在窗口聚焦后才可能进来；
 *   · **卡片显示后 600ms 内不吃键及指针**；显示满 600ms 后首次主动点击直接生效；
 *   · 新卡显示期内所有按钮 disabled；键盘按 max(显示, 得焦)+600ms 守卫，
 *     捕获阶段取消按键，包括按钮原生 Enter/空格，得焦不延长指针禁用。
 *     守卫结束后 1～5/Esc 不受卡内焦点位置影响；按钮上的 Enter/空格保留原生激活。
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createClient } from '@core/client.ts'
import type { MissedReminder, MorningSummary, ReminderCardView } from '@core/reminder-card.ts'
import { addDays, businessDateTimeParts, diffDays } from '@core/domain/date.ts'
import { md, today } from '../lib/date'
import {
  createIpcTransport, hasBridge, onReminderCard, reportReminderHeight,
} from '../lib/ipc-transport'
import { Icon } from '../components/icons'
import { closable } from '../types'
import { doneWord } from '../lib/item'
import { daySummaryParts } from '../lib/day-summary'

/** 窗口四周的透明出血——与 main reminder-service 的 CARD_BLEED / reminder.css 的 body margin 同步改 */
const BLEED = 12
/** 卡片显示后多少毫秒拦截键盘与指针（同期所有按钮 disabled）。 */
const KEY_GUARD_MS = 600

const DOMAIN_TEXT = { work: '工程', daily: '日常' } as const

const hm = (ms: number): string => {
  const p = businessDateTimeParts(ms)
  return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`
}

/** 错过提醒按本机时区显示日期，跨午夜/夏令时按日历日比较。 */
const missedTime = (ms: number): string => {
  const date = new Date(ms), now = new Date(), yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear()
    && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
  const prefix = sameDay(date, now) ? '' : sameDay(date, yesterday) ? '昨天 ' : `${date.getMonth() + 1}月${date.getDate()}日 `
  return `${prefix}${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

export default function ReminderApp() {
  /* 没有桥 = 浏览器直接打开原型。此时没卡可弹，渲染空壳就行。 */
  const client = useMemo(() => (hasBridge() ? createClient(createIpcTransport()) : null), [])
  const [snoozing, setSnoozing] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const snoozeButton = useRef<HTMLButtonElement>(null)
  const cancelSnooze = () => { setSnoozing(false); requestAnimationFrame(() => snoozeButton.current?.focus()) }
  const [view, setView] = useState<ReminderCardView>({ kind: 'none' })
  const cardRef = useRef<HTMLDivElement>(null)
  const shownAtRef = useRef(0)
  /* 窗口不抢焦点；键盘仍须显式聚焦。 */
  const focusedRef = useRef(document.hasFocus())
  const focusedAtRef = useRef(0)
  /* 按钮禁用只按显示时刻起算，失焦再聚焦不延长。 */
  const [guarded, setGuarded] = useState(false)
  const guardTimerRef = useRef<number | null>(null)
  /** 按显示时刻设置按钮禁用与恢复。 */
  const armGuard = useCallback(() => {
    const left = KEY_GUARD_MS - (Date.now() - shownAtRef.current)
    if (left <= 0) return
    if (guardTimerRef.current !== null) window.clearTimeout(guardTimerRef.current)
    setGuarded(true)
    guardTimerRef.current = window.setTimeout(() => setGuarded(false), left)
  }, [])
  useEffect(() => {
    const onFocus = (): void => {
      focusedRef.current = true
      focusedAtRef.current = Date.now()
    }
    const onBlur = (): void => {
      focusedRef.current = false
    }
    window.addEventListener('focus', onFocus)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('blur', onBlur)
      if (guardTimerRef.current !== null) window.clearTimeout(guardTimerRef.current)
    }
  }, [])

  /* main 推送的视图是事实源；首帧再主动拉一次 state 兜底（窗口重载后恢复当前卡）。 */
  const receive = useCallback((v: ReminderCardView) => { setSnoozing(false); setActionError(null); setView(v) }, [])
  useEffect(() => onReminderCard(v => receive(v as ReminderCardView)), [receive])
  useEffect(() => {
    void client?.request<ReminderCardView>('reminders.state')
      .then(v => { setView(cur => (cur.kind === 'none' ? v : cur)); setSnoozing(false); setActionError(null) })
      .catch(() => { /* 拉不到就算了——下一个推送会来 */ })
  }, [client])

  /* 每次出新卡（或同一张再响换帧）重设键盘守卫 + 按钮禁用（r2-D5）。 */
  useLayoutEffect(() => {
    if (view.kind !== 'none') {
      shownAtRef.current = Date.now()
      armGuard()
    }
  }, [view, armGuard])

  /* 内容高度回报：卡片是唯一内容，量它 + 四周出血。
   * 底边锚定不动——长高往上长，见 service.setHeight。 */
  useEffect(() => {
    const el = cardRef.current
    if (!el || view.kind === 'none') return
    let active = true
    const report = (): void => {
      if (!active) return
      reportReminderHeight(Math.ceil(el.getBoundingClientRect().height) + BLEED * 2)
    }
    report()
    const ro = new ResizeObserver(report)
    ro.observe(el)
    return () => {
      active = false
      ro.disconnect()
    }
  }, [view])

  const act = useCallback((action: string, extra: ActionExtra = {}) => {
    if (view.kind === 'none' || !client) return Promise.resolve(false)
    return client.mutate<{ ok: boolean }>('reminders.act', { cardId: view.cardId, action, ...extra })
      .then(result => { if (!result.ok) setActionError('这条提醒已变化，请到主窗口检查'); return result.ok }, () => { setActionError('操作失败，请重试'); return false })
  }, [client, view])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (view.kind === 'none') return
      /* 没焦点的窗口本不该收到按键；显式再查一层，把规则钉在代码里 */
      if (!focusedRef.current || Date.now() - Math.max(shownAtRef.current, focusedAtRef.current) < KEY_GUARD_MS) {
        // 同时阻止浏览器把 Enter/空格转为按钮点击；不禁用已可用的指针按钮。
        e.preventDefault(); e.stopImmediatePropagation(); return
      }
      if (snoozing && e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); cancelSnooze(); return }
      if (e.key === 'Escape' && e.target instanceof Element && e.target.closest('.row-menu')) return
      /* r4-D5-R：只放行按钮的原生激活键；数字键和 Esc 属于整张卡片。 */
      if ((e.key === 'Enter' || e.key === ' ')
        && e.target instanceof Element && e.target.closest('.rc button')) return
      if (view.kind === 'due') {
        if (e.key === 'Escape') { e.preventDefault(); act('ack') }
        else if (e.key === 'Enter' && view.item.closable) { e.preventDefault(); act('done') }
        else if (/^[1-5]$/.test(e.key)) {
          const i = Number(e.key) - 1
          if (i < view.snooze.length) { e.preventDefault(); act('snooze', { option: i }) }
        }
      } else if (e.key === 'Escape') {
        e.preventDefault()
        act(view.kind === 'missed' ? 'ackAll' : 'ack')
      }
    }
    /* 窗口捕获阶段先接到按键，卡内元素停止冒泡也不会屏蔽快捷键。 */
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [view, act, snoozing])

  if (view.kind === 'none') return null
  return (
    <div className="rc" ref={cardRef}>
      {view.kind === 'due' && <DueCard view={view} act={act} guarded={guarded} snoozing={snoozing} setSnoozing={setSnoozing} cancelSnooze={cancelSnooze} snoozeButton={snoozeButton} />}
      {view.kind === 'missed' && <MissedCard view={view} act={act} guarded={guarded} />}
      {view.kind === 'morning' && <MorningCard view={view} act={act} guarded={guarded} />}
      {actionError && <div role="alert" className="dp-hint red">{actionError}</div>}
    </div>
  )
}

type ActionExtra = { itemId?: string; option?: number }
type Act = (action: string, extra?: ActionExtra) => Promise<boolean>

function Head({ icon, text, onClose, guarded }: {
  icon: 'bell' | 'sun'
  text: string
  onClose: () => void
  guarded: boolean
}) {
  return (
    <div className="rc-h">
      <Icon name={icon} size="s" />{text}
      <span className="r">
        <button onClick={onClose} disabled={guarded} aria-label="关闭提醒卡片" title="知道了">
          <Icon name="x" size="s" />
        </button>
      </span>
    </div>
  )
}

/* ── 普通提醒卡 ─────────────────────────────────────────────── */

function DueCard({ view, act, guarded, snoozing, setSnoozing, cancelSnooze, snoozeButton }: {
  view: Extract<ReminderCardView, { kind: 'due' }>; act: Act; guarded: boolean
  snoozing: boolean; setSnoozing(v: boolean): void; cancelSnooze(): void; snoozeButton: React.RefObject<HTMLButtonElement | null>
}) {
  const menuRef = useRef<HTMLDivElement>(null)
  useEffect(() => { if (snoozing) menuRef.current?.querySelector<HTMLButtonElement>('button')?.focus() }, [snoozing])
  const it = view.item, t = today()
  const overdue = !!it.dueAt && it.dueAt < t
  const timing = it.dueAt
    ? overdue ? `逾期 ${diffDays(it.dueAt, t)} 天` : it.dueAt === t ? '今天截止' : it.dueAt === addDays(t, 1) ? '明天截止' : `${md(it.dueAt, t)} 截止`
    : it.planDate ? it.planDate === t ? '今天做' : it.planDate === addDays(t, 1) ? '明天做' : `${md(it.planDate, t)} 做` : '没定哪天'
  return <>
    <Head icon="bell" guarded={guarded} text={`提醒 · ${it.remindMs !== null ? hm(it.remindMs) : '--:--'}`} onClose={() => act('ack')} />
    <button className="tl" disabled={guarded} title="在主窗口打开" onClick={() => act('open')}>{it.text}</button>
    <div className="meta">{DOMAIN_TEXT[it.domain]} · <span className={overdue ? 'overdue' : undefined}>{timing}</span></div>
    <div className="action-slot">
      {snoozing ? <div ref={menuRef} className="snooze-menu" role="group" aria-label="稍后时间">
        {view.snooze.slice(0, 5).map((label, i) => <button key={i} aria-label={`${label} ${i + 1}`} disabled={guarded} onClick={() => act('snooze', { option: i })}>
          <span>{label}</span><span className="key">{i + 1}</span>
        </button>)}
        <button className="back" disabled={guarded} onClick={cancelSnooze}>返回</button>
      </div> : <div className="acts lead">
        {it.closable && <button className="b pri" disabled={guarded} onClick={() => act('done')}>{doneWord(it.type)}</button>}
        <button ref={snoozeButton} className="b soft" disabled={guarded} aria-label="稍后" aria-expanded={false}
          onClick={() => setSnoozing(true)}>稍后 ▾</button>
        <button className="b ghost acknowledge" disabled={guarded} onClick={() => act('ack')}>知道了</button>
      </div>}
    </div>
  </>
}

/* ── 错过合并卡 ─────────────────────────────────────────────── */

function MissedCard({ view, act, guarded }: {
  view: Extract<ReminderCardView, { kind: 'missed' }>; act: Act; guarded: boolean
}) {
  return (
    <>
      <Head icon="bell" text="错过的提醒" onClose={() => act('ackAll')} guarded={guarded} />
      <h3 className="big">错过了 {view.rows.length} 条提醒</h3>
      <p className="mnote">电脑关着或睡眠时到点的，合并成这一条，逐条处理。</p>
      <div className="mrows">
        {view.rows.map(r => (
          <MissedRow key={`${r.itemId}@${r.remindAt}`} row={r} snooze={view.snooze[0]} act={act} guarded={guarded} />
        ))}
      </div>
      <div className="acts end">
        <button className="b ghost" disabled={guarded} onClick={() => act('ackAll')}>剩下的都知道了</button>
      </div>
    </>
  )
}

function MissedRow({ row, snooze, act, guarded }: { row: MissedReminder; snooze: string | undefined; act: Act; guarded: boolean }) {
  const [menu, setMenu] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null), opener = useRef<HTMLButtonElement>(null)
  const close = () => { setMenu(false); opener.current?.focus() }
  useLayoutEffect(() => {
    if (!menu) return
    const el = menuRef.current, button = opener.current, card = button?.closest('.rc')
    if (!el || !button || !card) return
    const position = () => {
      const c = card.getBoundingClientRect(), b = button.getBoundingClientRect()
      // 菜单浮在卡片内，12px 留给阴影；上下均放不下时贴按钮左侧，避开 ⋯。
      el.style.maxHeight = `${Math.max(0, c.height - 24)}px`
      el.style.maxWidth = `${Math.max(0, c.width - 24)}px`
      let h = el.getBoundingClientRect().height
      const below = c.bottom - 12 - b.bottom, above = b.top - c.top - 12
      const direction = below >= h ? 'down' : above >= h ? 'up' : 'left'
      if (direction === 'left') {
        el.style.maxWidth = `${Math.max(0, b.left - c.left - 18)}px`
        h = el.getBoundingClientRect().height
      }
      const desiredTop = (direction === 'down' ? b.bottom : direction === 'up' ? b.top - h : b.top) - c.top
      const desiredLeft = (direction === 'left' ? b.left - 6 : b.right) - c.left - el.offsetWidth
      el.style.top = `${Math.max(12, Math.min(desiredTop, c.height - 12 - h)) - card.clientTop}px`
      el.style.left = `${Math.max(12, Math.min(desiredLeft, c.width - 12 - el.offsetWidth)) - card.clientLeft}px`
      el.dataset.direction = direction
    }
    position()
    el.querySelector<HTMLButtonElement>('button')?.focus()
    window.addEventListener('resize', position)
    return () => window.removeEventListener('resize', position)
  }, [menu])
  useEffect(() => {
    if (!menu) return
    const outside = (e: PointerEvent) => {
      if (e.target instanceof Node && !menuRef.current?.contains(e.target) && !opener.current?.contains(e.target)) setMenu(false)
    }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [menu])
  return <div className="mrow">
    <span className="at">{missedTime(row.remindMs)}</span>
    <span className={`t${row.done ? ' done' : ''}`} title={row.text}>{row.text}</span>
    <span className="rowops">
      {!row.done && closable(row.type) && <button className="b sm soft" disabled={guarded}
        onClick={() => act('done', { itemId: row.itemId })}>{doneWord(row.type)}</button>}
      <button ref={opener} className="row-more" disabled={guarded} aria-label={`更多操作：${row.text}`} aria-expanded={menu}
        onClick={() => setMenu(!menu)}>⋯</button>
      {menu && <div className="row-menu" ref={menuRef} role="group" aria-label={`操作：${row.text}`} onKeyDown={e => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close() }
      }}>
        {!row.done && snooze && <button disabled={guarded} onClick={() => act('snooze', { itemId: row.itemId, option: 0 })}>稍后 {snooze}</button>}
        <button disabled={guarded} onClick={() => act('ack', { itemId: row.itemId })}>知道了</button>
        <button disabled={guarded} onClick={() => act('open', { itemId: row.itemId })}>在主窗口打开</button>
        <button disabled={guarded} onClick={close}>返回</button>
      </div>}
    </span>
  </div>
}

/* ── 早上汇总卡 ─────────────────────────────────────────────── */

function MorningCard({ view, act, guarded }: {
  view: Extract<ReminderCardView, { kind: 'morning' }>; act: Act; guarded: boolean
}) {
  const s: MorningSummary = view.summary
  const note = daySummaryParts(s.dueTodayCount, s.overdueCount, s.remindTimes)

  return (
    <>
      <Head icon="sun" text={`早上汇总 · ${view.morningAt}`} onClose={() => act('ack')} guarded={guarded} />
      <h3 className="big">早上好，今天 {s.todayCount} 件事</h3>
      <p className="mnote">{note.text}。</p>
      {s.carried.length > 0 && (
        <div className="rsec">
          <h5><Icon name="hist" size="xs" />之前没做完 · {s.carried.length}</h5>
          {s.carried.slice(0, 8).map(c => (
            <div className="nrow" key={c.itemId}>
              <span className="bx" /><span className="tx">{c.text}</span><span className="grow" />
            </div>
          ))}
          {s.carried.length > 8 && (
            <div className="nrow"><span className="tx more">…还有 {s.carried.length - 8} 条</span></div>
          )}
        </div>
      )}
      <div className="acts end">
        <button className="b ghost" disabled={guarded} onClick={() => act('ack')}>知道了</button>
        <button className="b pri" disabled={guarded} onClick={() => act('openMyDay')}>打开我的一天</button>
      </div>
    </>
  )
}
