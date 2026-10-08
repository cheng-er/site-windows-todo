/* 提醒卡片渲染（P1 批次 6）
 *
 * 哑巴壳：main 推下来什么视图就画什么，动作一律回 `reminders.act`。
 * `cardId` 是这次弹出的序号，act 必须带上——陈旧卡片的迟到点击会被 main 丢掉。
 *
 * 键盘规矩（任务单 §3.1 + 返工 r1/r2-D5）：
 *   · 1～5 选「稍后」档位，Esc/关闭 = 知道了，Enter = 完成；
 *   · **卡片不抢焦点**——窗口 showInactive 弹出，没焦点的窗口本就收不到按键；
 *     这里照样显式查焦点：按键只有在窗口聚焦后才可能进来；
 *   · **得到焦点后 600ms 内不吃键**——用户点击聚焦的瞬间可能在惯性敲字，
 *     头几个键若是它的尾巴就直接误触了；每次出新卡同样重计守卫；
 *   · 守卫期内卡片上**所有按钮 disabled**（r2-D5）——Tab 聚焦 + Enter/空格
 *     这类走按钮自身激活的路径也吃不到动作，守卫结束恢复。
 *     守卫结束后 1～5/Esc 不受卡内焦点位置影响；按钮上的 Enter/空格保留原生激活。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createClient } from '@core/client.ts'
import type { MissedReminder, MorningSummary, ReminderCardView } from '@core/reminder-card.ts'
import { addDays, businessDateTimeParts, parseReminderInstant, todayKey } from '@core/domain/date.ts'
import { md, today } from '../lib/date'
import {
  createIpcTransport, hasBridge, onReminderCard, onReminderTheme, reportReminderHeight,
} from '../lib/ipc-transport'
import { applyTheme, resolveTheme, useSystemDark, type ThemePref } from '../lib/theme'
import { loadUiPrefs } from '../lib/ui-prefs'
import { Icon } from '../components/icons'
import { closable, TYPE_LABEL } from '../types'
import { DatePanel } from '../components/pickers'
import { doneWord } from '../lib/item'
import { changePlan, dateDraft, reminderParts, type DateDraft } from '../lib/date-model'
import { daySummaryParts } from '../lib/day-summary'

/** 窗口四周的透明出血——与 main reminder-service 的 CARD_BLEED / reminder.css 的 body margin 同步改 */
const BLEED = 12
/** 弹出/得到焦点后多少毫秒不吃键盘（§3.1 + r1/r2-D5：同期所有按钮 disabled） */
const KEY_GUARD_MS = 600

const DOMAIN_TEXT = { work: '工程', daily: '日常' } as const

const hm = (ms: number): string => {
  const p = businessDateTimeParts(ms)
  return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`
}

/** 合并卡的日期章：今天 / 昨天 / 前天 / M·D */
const dayLabel = (ms: number): string => {
  const day = todayKey(ms)
  const t = today()
  if (day === t) return '今天'
  if (day === addDays(t, -1)) return '昨天'
  if (day === addDays(t, -2)) return '前天'
  return md(day, t)
}

export default function ReminderApp() {
  /* 没有桥 = 浏览器直接打开原型。此时没卡可弹，渲染空壳就行。 */
  const client = useMemo(() => (hasBridge() ? createClient(createIpcTransport()) : null), [])
  const [moving, setMoving] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const moveButton = useRef<HTMLButtonElement>(null)
  const cancelMove = () => { setMoving(false); moveButton.current?.focus() }
  const [view, setView] = useState<ReminderCardView>({ kind: 'none' })
  const cardRef = useRef<HTMLDivElement>(null)
  const shownAtRef = useRef(0)
  /* 返工 r1：窗口不抢焦点，按键只在聚焦后生效。
   * focused 驱动提示行渲染；focusedRef/focusedAtRef 供键盘守卫判断。 */
  const [focused, setFocused] = useState(() => document.hasFocus())
  const focusedRef = useRef(focused)
  /* 0 = 还没聚过焦。挂载时若已聚焦（通知点击那种），守卫靠弹出时刻那一侧。 */
  const focusedAtRef = useRef(0)
  /* r2-D5：守卫期内所有按钮 disabled。守卫截止 = max(弹出, 得焦) + 600ms。 */
  const [guarded, setGuarded] = useState(false)
  const guardTimerRef = useRef<number | null>(null)
  /** 按守卫截止时刻武装一次按钮禁用；已过期就不动（不缩也不延）。
   *  得焦瞬间立即禁——终验复现是「得焦后 4ms Tab+Enter」，迟一拍就漏掉这条路径。 */
  const armGuard = useCallback(() => {
    const left = KEY_GUARD_MS - (Date.now() - Math.max(shownAtRef.current, focusedAtRef.current))
    if (left <= 0) return
    if (guardTimerRef.current !== null) window.clearTimeout(guardTimerRef.current)
    setGuarded(true)
    guardTimerRef.current = window.setTimeout(() => setGuarded(false), left)
  }, [])
  useEffect(() => {
    const onFocus = (): void => {
      focusedRef.current = true
      focusedAtRef.current = Date.now()
      setFocused(true)
      armGuard()
    }
    const onBlur = (): void => {
      focusedRef.current = false
      setFocused(false)
    }
    window.addEventListener('focus', onFocus)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('blur', onBlur)
      if (guardTimerRef.current !== null) window.clearTimeout(guardTimerRef.current)
    }
  }, [armGuard])

  /* r2-D4：主题跟主窗当前偏好。'system' 时再随系统深浅实时换。
   * 入口（main.tsx）已按存盘偏好铺过底色——这里的默认 'system' 只在
   * 推送/读取回来之前兜底；推送是每次弹卡都来的事实源。 */
  const [themePref, setThemePref] = useState<ThemePref>('system')
  const systemDark = useSystemDark()
  useEffect(() => {
    void loadUiPrefs().then(snap => { if (snap.prefs.theme) setThemePref(snap.prefs.theme) })
  }, [])
  useEffect(() => onReminderTheme(v => {
    if (v === 'light' || v === 'dark' || v === 'system') setThemePref(v)
  }), [])
  useEffect(() => { applyTheme(resolveTheme(themePref, systemDark)) }, [themePref, systemDark])

  /* main 推送的视图是事实源；首帧再主动拉一次 state 兜底（窗口重载后恢复当前卡）。 */
  const receive = useCallback((v: ReminderCardView) => { setMoving(false); setActionError(null); setView(v) }, [])
  useEffect(() => onReminderCard(v => receive(v as ReminderCardView)), [receive])
  useEffect(() => {
    void client?.request<ReminderCardView>('reminders.state')
      .then(v => { setView(cur => (cur.kind === 'none' ? v : cur)); setMoving(false); setActionError(null) })
      .catch(() => { /* 拉不到就算了——下一个推送会来 */ })
  }, [client])

  /* 每次出新卡（或同一张再响换帧）重设键盘守卫 + 按钮禁用（r2-D5）。 */
  useEffect(() => {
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
      if (!focusedRef.current) return
      /* 守卫从「弹出」和「得焦」里晚的那个起算 */
      if (Date.now() - Math.max(shownAtRef.current, focusedAtRef.current) < KEY_GUARD_MS) return
      if (moving) {
        if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); cancelMove() }
        return
      }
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
  }, [view, act, moving])

  if (view.kind === 'none') return null
  return (
    <div className="rc" ref={cardRef}>
      {view.kind === 'due' && <DueCard view={view} act={act} focused={focused} guarded={guarded} moving={moving} setMoving={setMoving} cancelMove={cancelMove} moveButton={moveButton} />}
      {view.kind === 'missed' && <MissedCard view={view} act={act} focused={focused} guarded={guarded} />}
      {view.kind === 'morning' && <MorningCard view={view} act={act} focused={focused} guarded={guarded} />}
      {actionError && <div role="alert" className="dp-hint red">{actionError}</div>}
    </div>
  )
}

type ActionExtra = { itemId?: string; option?: number; id?: string; planDate?: string | null; remindAt?: string | null }
type Act = (action: string, extra?: ActionExtra) => Promise<boolean>

function Head({ icon, text, escHint, onClose, guarded }: {
  icon: 'bell' | 'sun'
  text: string
  escHint?: boolean
  onClose: () => void
  guarded: boolean
}) {
  return (
    <div className="rc-h">
      <Icon name={icon} size="s" />{text}
      <span className="r">
        {escHint && <span><kbd>Esc</kbd> = 知道了</span>}
        <button onClick={onClose} disabled={guarded} aria-label="关闭提醒卡片" title="知道了">
          <Icon name="x" size="s" />
        </button>
      </span>
    </div>
  )
}

/* ── 普通提醒卡 ─────────────────────────────────────────────── */

function DueCard({ view, act, focused, guarded, moving, setMoving, cancelMove, moveButton }: {
  view: Extract<ReminderCardView, { kind: 'due' }>; act: Act; focused: boolean; guarded: boolean
  moving: boolean; setMoving(v: boolean): void; cancelMove(): void; moveButton: React.RefObject<HTMLButtonElement | null>
}) {
  const it = view.item
  const t = today()
  const [moveDraft, setMoveDraft] = useState<DateDraft>()

  const chips: React.ReactNode[] = [
    <span key="dom" className="c">{DOMAIN_TEXT[it.domain]}</span>,
    <span key="ty" className="c">{TYPE_LABEL[it.type]}</span>,
  ]
  if (it.planDate === null) chips.push(<span key="pl" className="c">没定哪天</span>)
  else if (it.planDate === t) chips.push(<span key="pl" className="c">今天做</span>)
  else if (it.planDate === addDays(t, 1)) chips.push(<span key="pl" className="c">明天做</span>)
  else chips.push(<span key="pl" className="c">{md(it.planDate, t)} 做</span>)
  if (it.dueAt === t) chips.push(<span key="due" className="c red"><Icon name="due" size="xs" />今天截止</span>)
  else if (it.dueAt) chips.push(
    <span key="due" className={`c${it.dueAt < t ? ' red' : ''}`}>
      <Icon name="due" size="xs" />{it.dueAt === addDays(t, 1) ? '明天截止' : `${md(it.dueAt, t)} 截止`}
    </span>)

  return (
    <>
      <Head icon="bell" escHint guarded={guarded}
        text={`提醒 · 第 ${view.nth} 次${view.moreCount > 0 ? ` · 还有 ${view.moreCount} 条` : ''}`}
        onClose={() => act('ack')} />
      <div className="tm">{it.remindMs !== null ? hm(it.remindMs) : '--:--'}</div>
      <div className="tl">{it.text}</div>
      <div className="mt">{chips}</div>
      <div className="acts lead">
        {it.closable && (
          <button className="b pri lg" disabled={guarded} onClick={() => act('done')}>
            {/* 叫法（修复单 6-4，新页面补查 N-4）：待办说「完成」，问题说「闭环」 */}
            <Icon name="check" size="s" />{doneWord(it.type)}
          </button>
        )}
        <button className="b lg" disabled={guarded} onClick={() => act('snooze', { option: 0 })}>稍后再提醒</button>
        <button ref={moveButton} className="b lg" disabled={guarded} onClick={() => {
          const original = dateDraft({ myDayDate: it.planDate, remindAt: it.remindAt, dueAt: it.dueAt })
          const instant = parseReminderInstant(it.remindAt)
          setMoveDraft(it.planDate === t && reminderParts(it.remindAt)?.date === t && instant !== null && instant <= Date.now()
            ? changePlan(original, addDays(t, 1)) : original)
          setMoving(!moving)
        }} aria-expanded={moving}><Icon name="cal" size="s" />改日…</button>
        <button className="b ghost lg" disabled={guarded} onClick={() => act('ack')}>知道了</button>
      </div>
      {moving && <div className="rc-move"><h4>改到哪天（提醒跟着走，钟点可改）</h4>
        <fieldset disabled={guarded} className="dp-fields"><DatePanel item={{ myDayDate: it.planDate, remindAt: it.remindAt, dueAt: it.dueAt }}
          initialDraft={moveDraft}
          readonlyDue confirmLabel="确定改日"
          onCancel={cancelMove} onCommit={draft => act('reschedule', { id: it.itemId, planDate: draft.planDate, remindAt: draft.remindAt })} /></fieldset>
      </div>}
      {!moving && view.snooze.length > 0 && (
        <div className="later">
          {view.snooze.map((label, i) => (
            <button key={i} disabled={guarded} onClick={() => act('snooze', { option: i })}>
              {i < 5 && <kbd>{i + 1}</kbd>}{label}
            </button>
          ))}
        </div>
      )}
      {!moving && <div className="rc-f">
        {focused
          ? <>按数字键选择「稍后」时间；没理会 {view.everyMin} 分钟后再响，最多 {view.maxTimes} 次</>
          : <span className="focus-hint">点一下卡片，就能用数字键</span>}
        <button className="link" disabled={guarded} onClick={() => act('open')}>
          <Icon name="open" size="xs" />在主窗口打开
        </button>
      </div>}
    </>
  )
}

/* ── 错过合并卡 ─────────────────────────────────────────────── */

function MissedCard({ view, act, focused, guarded }: {
  view: Extract<ReminderCardView, { kind: 'missed' }>; act: Act; focused: boolean; guarded: boolean
}) {
  return (
    <>
      <Head icon="bell" text="错过的提醒" onClose={() => act('ackAll')} guarded={guarded} />
      <h3 className="big">错过了 {view.rows.length} 条提醒</h3>
      <p className="mnote">电脑关着或睡眠时到点的，合并成这一条，逐条处理。</p>
      <div className="mrows">
        {view.rows.map(r => (
          <MissedRow key={`${r.itemId}@${r.remindAt}`} row={r} act={act} guarded={guarded} />
        ))}
      </div>
      <div className="acts end">
        {!focused && <span className="focus-hint">点一下卡片，就能用按键</span>}
        <button className="b ghost" disabled={guarded} onClick={() => act('ackAll')}>剩下的都知道了</button>
      </div>
    </>
  )
}

function MissedRow({ row, act, guarded }: { row: MissedReminder; act: Act; guarded: boolean }) {
  return (
    <div className="mrow">
      <span className="at">{hm(row.remindMs)}<small>{dayLabel(row.remindMs)}</small></span>
      <span className="t">
        <span className="tt">{row.text}</span><br />
        <span className="c">{DOMAIN_TEXT[row.domain]}</span>
        {row.done
          ? <span className="c green"><Icon name="check" size="xs" />{row.type === 'SITE_ISSUE' ? '已经闭环了' : '已经做完了'}</span>
          : <span className="c">{TYPE_LABEL[row.type]}</span>}
        {row.over24h && <span className="c amber">超过 24 小时</span>}
      </span>
      <span className="rowops">
        {!row.done && closable(row.type) && (
          <button className="b sm pri" disabled={guarded}
            onClick={() => act('done', { itemId: row.itemId })}>{doneWord(row.type)}</button>
        )}
        {!row.done && (
          <button className="b sm" disabled={guarded}
            onClick={() => act('snooze', { itemId: row.itemId, option: 0 })}>稍后</button>
        )}
        <button className="b sm ghost" disabled={guarded}
          onClick={() => act('ack', { itemId: row.itemId })}>知道了</button>
      </span>
    </div>
  )
}

/* ── 早上汇总卡 ─────────────────────────────────────────────── */

function MorningCard({ view, act, focused, guarded }: {
  view: Extract<ReminderCardView, { kind: 'morning' }>; act: Act; focused: boolean; guarded: boolean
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
        {!focused && <span className="focus-hint">点一下卡片，就能用按键</span>}
        <button className="b ghost" disabled={guarded} onClick={() => act('ack')}>知道了</button>
        <button className="b pri" disabled={guarded} onClick={() => act('openMyDay')}>打开我的一天</button>
      </div>
    </>
  )
}
