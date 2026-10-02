import { useState } from 'react'
import type { RepeatRule } from '../types'
import { addDays, dayLabel, diffDays, md, parse, stampLabel, today } from '../lib/date'
import { businessDateTimeParts, parseReminderInstant } from '@core/domain/date.ts'
import { MonthGrid } from './DatePanel'
export { DatePanel, MonthGrid } from './DatePanel'

/** 仅供延期新日期和记录日期；月历共用统一几何与键盘行为。 */
export function DatePicker({ value, onPick, onClear, clearLabel = '清除截止日期', min }: {
  value?: string; onPick(d: string): void; onClear?(): void; clearLabel?: string; min?: string
}) {
  const t = today()
  const quick = [{ label: '今天', d: t }, { label: '明天', d: addDays(t, 1) },
    { label: '下周一', d: addDays(t, ((8 - parse(t).getDay()) % 7) || 7) }]
  return <div className="datepick">
    <div className="dp-quick">{quick.map(q => <button type="button" key={q.label} disabled={!!min && q.d < min} onClick={() => onPick(q.d)}><b>{q.label}</b><small>{md(q.d)}</small></button>)}</div>
    <MonthGrid value={value} planDate={value} min={min} onPick={onPick} onEnter={onPick} />
    {value && onClear && <div className="picker-foot"><button type="button" className="linkish" onClick={onClear}>{clearLabel}</button></div>}
  </div>
}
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

/* ---------- 文案 ---------- */

/** 截止日（修复单 6-1 统一写法）：今天 / 明天 / 昨天，其余 `10/4 周日`；已过的在后面补逾期天数。 */
export function dueLabel(d?: string): string {
  if (!d) return '添加截止日期'
  const t = today()
  if (d === t) return '今天'
  if (d === addDays(t, 1)) return '明天'
  if (d === addDays(t, -1)) return '昨天'
  const n = diffDays(t, d)
  if (n < 0) return `${dayLabel(d, t)}（逾期 ${-n} 天）`
  return dayLabel(d, t)
}

/** 提醒：今天 / 明天 + `HH:mm`，其余 `10/3 09:00` */
export function remindLabel(iso?: string): string {
  if (!iso) return '添加提醒'
  const instant = parseReminderInstant(iso)
  if (instant === null) return '提醒时间无效'
  const parts = businessDateTimeParts(instant)
  const key = parts.date
  const t = today()
  const hm = `${String(parts.hour).padStart(2, '0')}:${String(parts.minute).padStart(2, '0')}`
  if (key === t) return `今天 ${hm}`
  if (key === addDays(t, 1)) return `明天 ${hm}`
  return stampLabel(key, parts.hour, parts.minute, t)
}