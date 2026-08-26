import { useState } from 'react'
import type { RepeatRule } from '../types'
import { addDays, addMonths, diffDays, parse, toKey, today } from '../lib/date'
import {
  businessDateTimeParts,
  businessReminderInstant,
  normalizeReminderInstant,
  parseReminderInstant,
  reminderInputValue,
} from '@core/domain/date.ts'

const WEEK = ['一', '二', '三', '四', '五', '六', '日']

/* ============================================================
 * 日期选择器
 * ============================================================ */
export function DatePicker({
  value, onPick, onClear,
}: {
  value?: string
  onPick: (d: string) => void
  onClear: () => void
}) {
  const t = today()
  const [cursor, setCursor] = useState(() => (value ?? t).slice(0, 7) + '-01')

  const first = parse(cursor)
  // 周一起头：JS 的 getDay() 周日是 0，先挪成周一 = 0
  const lead = (first.getDay() + 6) % 7
  const daysInMonth = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate()

  const cells: (string | null)[] = [
    ...Array<null>(lead).fill(null),
    ...Array.from({ length: daysInMonth }, (_, i) => toKey(new Date(first.getFullYear(), first.getMonth(), i + 1))),
  ]

  // 下周一：不管今天周几，都跳到下一个周一
  const nextMonday = addDays(t, ((8 - parse(t).getDay()) % 7) || 7)

  const quick = [
    { label: '今天', d: t },
    { label: '明天', d: addDays(t, 1) },
    { label: '下周一', d: nextMonday },
  ]

  return (
    <div className="picker">
      <div className="picker-quick">
        {quick.map(q => (
          <button key={q.label} onClick={() => onPick(q.d)}>
            <span>{q.label}</span>
            <span className="hint num">{Number(q.d.slice(5, 7))}/{Number(q.d.slice(8, 10))}</span>
          </button>
        ))}
      </div>

      <div className="cal-head">
        <button onClick={() => setCursor(addMonths(cursor, -1))} aria-label="上个月">‹</button>
        <span className="num">{cursor.slice(0, 4)} 年 {Number(cursor.slice(5, 7))} 月</span>
        <button onClick={() => setCursor(addMonths(cursor, 1))} aria-label="下个月">›</button>
      </div>

      <div className="cal-grid">
        {WEEK.map(w => <div key={w} className="cal-wd">{w}</div>)}
        {cells.map((d, i) => d === null
          ? <div key={`e${i}`} />
          : (
            <button
              key={d}
              className={`cal-day${d === value ? ' picked' : ''}${d === t ? ' today' : ''}${d < t ? ' past' : ''}`}
              onClick={() => onPick(d)}
              aria-pressed={d === value}
            >{Number(d.slice(8, 10))}</button>
          ))}
      </div>

      {value && (
        <div className="picker-foot">
          <button className="linkish" onClick={onClear}>清除截止日期</button>
        </div>
      )}
    </div>
  )
}

/* ============================================================
 * 重复
 * ============================================================ */
const PRESETS: { label: string; rule?: RepeatRule }[] = [
  { label: '不重复' },
  { label: '每天', rule: { kind: 'daily' } },
  { label: '每周', rule: { kind: 'weekly' } },
  { label: '每月', rule: { kind: 'monthly' } },
  { label: '每年', rule: { kind: 'yearly' } },
]

export function RepeatPicker({
  value, onPick,
}: {
  value?: RepeatRule
  onPick: (r: RepeatRule | null) => void
}) {
  const [n, setN] = useState(value?.kind === 'custom' ? value.everyDays : 3)

  const on = (r?: RepeatRule) =>
    r ? value?.kind === r.kind : !value

  return (
    <div className="picker">
      <div className="picker-list">
        {PRESETS.map(p => (
          <button key={p.label} onClick={() => onPick(p.rule ?? null)} aria-pressed={on(p.rule)}>
            <span>{p.label}</span>
            {on(p.rule) && <span className="tick">✓</span>}
          </button>
        ))}
      </div>
      <div className="picker-custom">
        <span>每</span>
        <input type="number" min={1} max={365} value={n}
          onChange={e => setN(Math.max(1, Math.min(365, Number(e.target.value) || 1)))}
          aria-label="自定义间隔天数" />
        <span>天</span>
        <button className="linkish" onClick={() => onPick({ kind: 'custom', everyDays: n })}>应用</button>
      </div>
      <div className="picker-note">
        完成时把截止日推到下一次并回到未闭环，不生成新条目。
      </div>
    </div>
  )
}

/* ============================================================
 * 提醒
 * ============================================================ */
export function RemindPicker({
  value, onPick, onClear,
}: {
  value?: string
  onPick: (iso: string) => void
  onClear: () => void
}) {
  const t = today()
  const at = (dayKey: string, h: number) => businessReminderInstant(dayKey, h, 0)
  const quick = [
    { label: '今天 18:00', iso: at(t, 18) },
    { label: '明天 08:00', iso: at(addDays(t, 1), 8) },
    { label: '下周一 08:00', iso: at(addDays(t, ((8 - parse(t).getDay()) % 7) || 7), 8) },
  ]

  const [custom, setCustom] = useState(() => {
    return reminderInputValue(value) || reminderInputValue(at(t, 9))
  })
  const [invalid, setInvalid] = useState(false)

  const applyCustom = () => {
    try {
      onPick(normalizeReminderInstant(custom))
      setInvalid(false)
    } catch {
      setInvalid(true)
    }
  }

  return (
    <div className="picker">
      <div className="picker-list">
        {quick.map(q => (
          <button key={q.label} onClick={() => onPick(q.iso)}>
            <span>{q.label}</span>
          </button>
        ))}
      </div>
      <div className="picker-custom">
        <input type="datetime-local" value={custom} onChange={e => setCustom(e.target.value)}
          aria-label="自定义提醒时间" />
        <button className="linkish" onClick={applyCustom}>应用</button>
      </div>
      {invalid && <div className="picker-note" role="alert">请输入合法的业务时间（按北京时间解释）</div>}
      {value && (
        <div className="picker-foot">
          <button className="linkish" onClick={onClear}>清除提醒</button>
        </div>
      )}
      <div className="picker-note">
        到点弹 Windows 通知，点通知打开并定位到这一条。
      </div>
    </div>
  )
}

/* ---------- 文案 ---------- */

export function dueLabel(d?: string): string {
  if (!d) return '添加截止日期'
  const t = today()
  if (d === t) return '今天'
  if (d === addDays(t, 1)) return '明天'
  if (d === addDays(t, -1)) return '昨天'
  const n = diffDays(t, d)
  const md = `${Number(d.slice(5, 7))}月${Number(d.slice(8, 10))}日`
  if (n < 0) return `${md}（逾期 ${-n} 天）`
  if (n <= 6) return `${md} 周${['日', '一', '二', '三', '四', '五', '六'][parse(d).getDay()]}`
  return md
}

export function remindLabel(iso?: string): string {
  if (!iso) return '添加提醒'
  const instant = parseReminderInstant(iso)
  if (instant === null) return '提醒时间无效'
  const parts = businessDateTimeParts(instant)
  const key = parts.date
  const t = today()
  const day = key === t ? '今天' : key === addDays(t, 1) ? '明天'
    : `${Number(key.slice(5, 7))}月${Number(key.slice(8, 10))}日`
  return `${day} ${String(parts.hour).padStart(2, '0')}:${String(parts.minute).padStart(2, '0')}`
}
