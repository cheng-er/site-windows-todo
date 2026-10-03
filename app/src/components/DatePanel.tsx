import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { addDays, dayLabel, md, parse, today, toKey, dateName } from '../lib/date'
import { changeClock, changePlan, dateDraft, dateEditContext, DATE_FIELDS, sameDateField, observeSavedDates, normalizeTime, reminderClock, reminderException, reminderParts, type DateDraft, type DateValues, type DateField, type DateEditContext } from '../lib/date-model'
import { isComposing } from '../lib/ime'
import { parseReminderInstant } from '@core/domain/date.ts'
import { Icon } from './icons'

const WEEK = ['一', '二', '三', '四', '五', '六', '日']
const nextMonday = () => addDays(today(), ((8 - parse(today()).getDay()) % 7) || 7)
const monthShift = (d: string, n: number) => {
  const date = parse(d)
  const last = new Date(date.getFullYear(), date.getMonth() + n + 1, 0).getDate()
  return toKey(new Date(date.getFullYear(), date.getMonth() + n, Math.min(date.getDate(), last)))
}

/** 固定六行、一个 Tab 停点；形状始终表达哪天做和截止，切模式不换含义。 */
export function MonthGrid({ value, planDate, dueAt, min, onPick, onEnter, autoFocus = true }: {
  value?: string | null; planDate?: string | null; dueAt?: string | null; min?: string
  onPick(d: string): void; onEnter?(d: string): void; autoFocus?: boolean
}) {
  const initial = value || today()
  const [focusDay, setFocusDay] = useState(initial < (min || '') ? min! : initial)
  const [month, setMonth] = useState(() => focusDay.slice(0, 7) + '-01')
  const root = useRef<HTMLDivElement>(null)
  const pendingFocus = useRef(autoFocus)
  useLayoutEffect(() => {
    if (pendingFocus.current) {
      root.current?.querySelector<HTMLButtonElement>(`[data-day="${focusDay}"]`)?.focus()
      pendingFocus.current = false
    }
  }, [focusDay, month])
  const move = (d: string) => {
    const next = min && d < min ? min : d
    pendingFocus.current = true
    setFocusDay(next)
    setMonth(next.slice(0, 7) + '-01')
  }
  const first = parse(month)
  const lead = (first.getDay() + 6) % 7
  const count = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate()
  return <div className="dp-cal" ref={root}>
    <div className="cal-head">
      <button type="button" aria-label="上个月" onClick={() => { const d = monthShift(focusDay, -1); setFocusDay(d); setMonth(d.slice(0, 7) + '-01') }}><Icon name="chevL" size="s" /></button>
      <span className="num">{month.slice(0, 4)} 年 {Number(month.slice(5, 7))} 月</span>
      <button type="button" aria-label="下个月" onClick={() => { const d = monthShift(focusDay, 1); setFocusDay(d); setMonth(d.slice(0, 7) + '-01') }}><Icon name="chev" size="s" /></button>
    </div>
    <div className="cal-grid" role="grid" aria-label={`${month.slice(0, 4)} 年 ${Number(month.slice(5, 7))} 月`}>
      <div role="row" className="dp-week">{WEEK.map(w => <div key={w} role="columnheader" className="cal-wd">{w}</div>)}</div>
      {Array.from({ length: 6 }, (_, row) => <div role="row" className="dp-week" key={row}>
        {Array.from({ length: 7 }, (_, col) => {
          const num = row * 7 + col - lead + 1
          if (num < 1 || num > count) return <div key={col} aria-hidden="true" className="cal-day out" />
          const d = toKey(new Date(first.getFullYear(), first.getMonth(), num))
          const states = [d === today() && '今天', d === planDate && '哪天做', d === dueAt && '截止日'].filter(Boolean)
          return <button type="button" role="gridcell" key={col} data-day={d}
            tabIndex={d === focusDay ? 0 : -1} aria-label={[dateName(d), ...states].join('，')} aria-selected={d === value}
            disabled={!!min && d < min} className={`cal-day${d < today() ? ' past' : ''}${d === today() ? ' today' : ''}${d === planDate ? ' plan' : ''}${d === dueAt ? ' due' : ''}`}
            onFocus={() => setFocusDay(d)} onClick={() => onPick(d)} onKeyDown={e => {
              if (isComposing(e)) return
              const dayInWeek = (parse(d).getDay() + 6) % 7
              const next = e.key === 'ArrowLeft' ? addDays(d, -1) : e.key === 'ArrowRight' ? addDays(d, 1)
                : e.key === 'ArrowUp' ? addDays(d, -7) : e.key === 'ArrowDown' ? addDays(d, 7)
                : e.key === 'PageUp' ? monthShift(d, -1) : e.key === 'PageDown' ? monthShift(d, 1)
                : e.key === 'Home' ? addDays(d, -dayInWeek) : e.key === 'End' ? addDays(d, 6 - dayInWeek) : null
              if (next) { e.preventDefault(); e.stopPropagation(); move(next) }
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault(); e.stopPropagation()
                if (e.key === 'Enter' && onEnter) onEnter(d)
                else onPick(d)
              }
            }}><span>{num}</span></button>
        })}
      </div>)}
    </div>
  </div>
}

const CLOCKS = [null, '09:00', '14:00', 'custom'] as const
export function DatePanel({ item, initialDraft, initialMode = 'plan', readonlyDue = false, confirmLabel = '完成', onCommit, onCancel, commitRef, onDraftChange }: {
  item: DateValues; initialMode?: 'plan' | 'due'; readonlyDue?: boolean; confirmLabel?: string
  initialDraft?: DateDraft
  onCommit(draft: DateDraft, original: DateEditContext): Promise<boolean> | boolean | void; onCancel(): void
  commitRef?: React.MutableRefObject<(() => void) | null>
  onDraftChange?(draft: DateDraft): void
}) {
  const original = useRef(dateEditContext(item))
  const [draft, setDraft] = useState(() => initialDraft ?? dateDraft(item))
  const [mode, setMode] = useState(initialMode)
  const [showDue, setShowDue] = useState(!!item.dueAt || initialMode === 'due')
  // 仅保留正在输入的原文；提醒选项和已保存钟点从草稿推导。
  const [timeInput, setTimeInput] = useState<string | null>(null)
  const [reminderEdited, setReminderEdited] = useState(false)
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const inFlight = useRef(false)
  const { myDayDate, remindAt, dueAt } = item
  useEffect(() => {
    // 自己的写入已由回执登记；查询可能暂时返回旧值，不能当成别处修改。
    if (!inFlight.current && Object.keys(original.current.written).length === 0) observeSavedDates(original.current, { myDayDate, remindAt, dueAt })
  }, [myDayDate, remindAt, dueAt])
  const root = useRef<HTMLDivElement>(null)
  const hintId = useId()
  const [now, setNow] = useState(Date.now)
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), 1000); return () => window.clearInterval(timer) }, [])
  const exception = reminderException(draft)
  const p = reminderParts(draft.remindAt)
  const conflict = !!draft.dueAt && !!draft.planDate && draft.dueAt < draft.planDate
  const time = timeInput ?? (reminderClock(draft.remindAt) || '18:30')
  const normalized = normalizeTime(time)
  const finalDraft = (next: DateDraft) => timeInput !== null && next.planDate && next.remindAt && !reminderException(next) && normalized
    ? changeClock(next, normalized) : next
  const invalidTime = (next: DateDraft) => timeInput !== null && !!next.planDate && !!next.remindAt && !reminderException(next) && !normalized
  const expiredReminder = (next: DateDraft, at: number) => {
    const instant = next.remindAt ? parseReminderInstant(next.remindAt) : null
    return instant !== null && instant <= at
  }
  const reminderTouched = (final: DateDraft) =>
    reminderEdited || !sameDateField('remindAt', final, draft)
  const reminderExpired = expiredReminder(finalDraft(draft), now)
  const past = reminderExpired && reminderTouched(finalDraft(draft))
  const invalid = invalidTime(draft) || past
  const update = (value: DateDraft, field?: DateField, resetTime = false) => {
    if (field) original.current.edited.add(field)
    for (const changed of DATE_FIELDS) if (!sameDateField(changed, draft, value)) original.current.edited.add(changed)
    if (original.current.edited.has('remindAt')) setReminderEdited(true)
    setDraft(value)
    if (resetTime || !value.remindAt) setTimeInput(null)
    onDraftChange?.(value); setFailed(false)
  }
  const apply = async (next = draft) => {
    const final = finalDraft(next)
    const at = Date.now()
    if (inFlight.current || invalidTime(next) || (expiredReminder(final, at) && reminderTouched(final))) { setNow(at); return }
    if (!sameDateField('remindAt', draft, final)) original.current.edited.add('remindAt')
    inFlight.current = true; setSaving(true)
    try { const ok = await onCommit(final, original.current); if (ok === false) setFailed(true) }
    catch { setFailed(true) }
    finally { inFlight.current = false; setSaving(false) }
  }
  useEffect(() => {
    if (commitRef) commitRef.current = () => { void apply() }
    return () => { if (commitRef) commitRef.current = null }
  })
  useEffect(() => {
    const outside = (e: PointerEvent) => {
      if (e.target instanceof Node && !root.current?.contains(e.target)) void apply()
    }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  })
  const pick = (d: string | null) => mode === 'plan' ? changePlan(draft, d) : { ...draft, dueAt: d }
  const draftClock = reminderClock(draft.remindAt)
  const clock = exception ? 'exception' : !draft.remindAt ? null : timeInput !== null || !['09:00', '14:00'].includes(draftClock) ? 'custom' : draftClock
  const custom = clock === 'custom'
  const [radioFocus, setRadioFocus] = useState(0)
  const radioStop = typeof clock === 'string' && ['09:00', '14:00'].includes(clock) && draft.planDate
    && Date.parse(`${draft.planDate}T${clock}:00+08:00`) <= now ? 0
    : CLOCKS.includes(clock as typeof CLOCKS[number]) ? CLOCKS.indexOf(clock as typeof CLOCKS[number]) : radioFocus
  const selectClock = (index: number) => {
    const value = CLOCKS[index]
    setRadioFocus(index)
    if (value !== 'custom') update(changeClock(draft, value), 'remindAt', true)
    else {
      if (custom) return
      const nextTime = '18:30'
      const validTime = normalizeTime(nextTime)
      if (validTime) update(changeClock(draft, validTime), 'remindAt', true)
      setTimeInput(nextTime)
    }
  }
  const remTitle = p ? `${dayLabel(p.date)} ${p.hour}:${String(p.minute).padStart(2, '0')}` : draft.remindAt
  return <div ref={root} className="datepick" role="dialog" aria-label={mode === 'plan' ? '哪天做' : '截止日'} aria-busy={saving}
    onKeyDown={e => {
      if (isComposing(e)) return
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (!saving) onCancel() }
      else if (e.key === 'Enter' && !(e.target instanceof Element && e.target.closest('button'))) {
        e.preventDefault(); e.stopPropagation(); void apply()
      }
    }}>
    <fieldset disabled={saving} className="dp-fields">
    {showDue && !readonlyDue && <div className="dp-mode segment" role="group" aria-label="改哪一个日期">
      <button type="button" aria-pressed={mode === 'plan'} onClick={() => setMode('plan')}>哪天做<small>{draft.planDate ? dayLabel(draft.planDate) : '以后再说'}</small></button>
      <button type="button" aria-pressed={mode === 'due'} onClick={() => setMode('due')}>截止<small className={conflict ? 'red' : ''}>{draft.dueAt ? dayLabel(draft.dueAt) : '未设'}</small></button>
    </div>}
    <div className="dp-quick">{[today(), addDays(today(), 1), nextMonday(), null].map((d, i) => {
      const label = ['今天', '明天', '下周一', mode === 'plan' ? '以后再说' : '不设截止'][i]
      const sub = d ? (i < 2 ? dayLabel(d) : md(d)) : mode === 'due' ? '清除' : draft.remindAt ? '提醒也取消' : '不定日子'
      return <button type="button" key={i} aria-label={`${label}，${d ? dateName(d) : sub}`} aria-pressed={(mode === 'plan' ? draft.planDate : draft.dueAt) === d}
        onClick={() => { const next = pick(d); update(next, mode === 'plan' ? 'planDate' : 'dueAt'); void apply(next) }}><b>{label}</b><small>{sub}</small></button>
    })}</div>
    <MonthGrid value={mode === 'plan' ? draft.planDate : draft.dueAt} planDate={draft.planDate} dueAt={draft.dueAt}
      onPick={d => update(pick(d), mode === 'plan' ? 'planDate' : 'dueAt')} onEnter={d => { const next = pick(d); update(next, mode === 'plan' ? 'planDate' : 'dueAt'); void apply(next) }} />
    {mode === 'plan' ? <>
      <div className="dp-rem"><span className="k"><Icon name="bell" size="xs" />提醒</span>
        <div className="segment" role="radiogroup" aria-label="提醒" aria-describedby={!draft.planDate && !exception ? hintId : undefined}>
          {CLOCKS.map((value, i) => {
            const expired = !!draft.planDate && typeof value === 'string' && value !== 'custom' && Date.parse(`${draft.planDate}T${value}:00+08:00`) <= now
            return <button type="button" key={i} role="radio" aria-checked={clock === value} disabled={!draft.planDate || expired}
              title={expired ? '已经过了' : undefined} tabIndex={i === radioStop ? 0 : -1}
              onClick={() => selectClock(i)} onKeyDown={e => {
                if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return
                e.preventDefault(); e.stopPropagation()
                const buttons = Array.from(e.currentTarget.parentElement!.querySelectorAll<HTMLButtonElement>('button'))
                let n = i
                do { n = (n + (e.key === 'ArrowRight' ? 1 : 3)) % 4 } while (buttons[n].disabled && n !== i)
                selectClock(n); buttons[n].focus()
              }}>{[ '不提醒', '9:00', '14:00', '自定义' ][i]}</button>
          })}
        </div>
      </div>
      {!draft.planDate && !exception && <div className="dp-hint" id={hintId}>先选哪天做，提醒就在那天响</div>}
      {custom && draft.planDate && <div className="dp-time"><label htmlFor={`${hintId}-time`}>钟点</label>
        <input id={`${hintId}-time`} className={`ti${invalid ? ' invalid' : ''}`} aria-label="提醒钟点，24 小时制" aria-invalid={invalid} value={time}
          onChange={e => { setTimeInput(e.target.value); original.current.edited.add('remindAt'); setReminderEdited(true) }} onBlur={() => { if (normalized) update(changeClock(draft, normalized), 'remindAt', true) }} />
        <span className="dp-hint">回车完成</span>
      </div>}
      {exception && <div className="dp-warn amber" role="status" aria-live="polite"><Icon name="bell" size="xs" /><span>
        {exception === 'off-plan' ? `提醒在 ${remTitle}，不在这天。` : `有提醒：${remTitle}，还没定哪天做。`}
        {exception === 'off-plan' && <button type="button" className="act" onClick={() => {
          update(changeClock(draft, reminderClock(draft.remindAt)), 'remindAt', true)
        }}>对齐到这天</button>}
        {reminderExpired ? <button type="button" className="act" onClick={() => update(changeClock(draft, null), 'remindAt', true)}>不提醒</button>
          : exception === 'no-plan' && <button type="button" className="act" onClick={() => {
            if (p) update({ ...draft, planDate: p.date, preserveReminder: false }, 'planDate')
          }}>就定在 {p ? md(p.date) : ''}</button>}
      </span></div>}
      {conflict && <div className="dp-warn" role="status" aria-live="polite"><Icon name="due" size="xs" /><span>截止 {dayLabel(draft.dueAt!)}，早于哪天做 {md(draft.planDate!)}。
        {!readonlyDue && <button type="button" className="act" onClick={() => { original.current.edited.add('dueAt'); void apply({ ...draft, dueAt: draft.planDate }) }}>把截止挪到 {md(draft.planDate!)}…</button>}
      </span></div>}
    </> : <div className="dp-note"><Icon name="due" size="xs" /><span>截止那天还没做完，会自动列进「我的一天」。{item.dueAt && '往后挪或清除截止，要写延期说明。'}</span></div>}
    {invalid && <div role="status" className="dp-hint red">{past ? '这个钟点已经过了' : '请输入合法钟点'}</div>}
    <div className="dp-foot">
      {readonlyDue ? <span className="dp-hint">{draft.dueAt && <><Icon name="due" size="xs" />截止 {dayLabel(draft.dueAt)} · 要改到主窗口</>}</span>
        : mode === 'due' ? <span className="dp-hint">点「哪天做」切回去</span>
        : draft.dueAt ? <span className="fb"><button type="button" onClick={() => { setShowDue(true); setMode('due') }}><Icon name="due" size="xs" />截止 {dayLabel(draft.dueAt)}</button><button type="button" aria-label="清除截止日" onClick={() => update({ ...draft, dueAt: null }, 'dueAt')}>×</button></span>
        : <button type="button" className="tbb" onClick={() => { setShowDue(true); setMode('due') }}>＋ 截止日</button>}
      <span className="grow" /><button type="button" className="b sm ghost" onClick={onCancel}>取消</button><button type="button" className="b sm pri" disabled={invalid} onClick={() => { void apply() }}>{confirmLabel}</button>
    </div>
    </fieldset>
    {failed && <div role="alert" className="dp-hint red">保存失败，草稿保留，请重试</div>}
  </div>
}
