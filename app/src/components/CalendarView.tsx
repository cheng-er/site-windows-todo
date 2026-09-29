import { useMemo, useState } from 'react'
import type { Item } from '../types'
import { closable, TYPE_LABEL } from '../types'
import { addMonths, dateHeading, parse, toKey, today } from '../lib/date'

const WEEK = ['一', '二', '三', '四', '五', '六', '日']
const MAX_CHIPS = 3

/** 日历月视图。
 *  问题/待办按截止日落格，记录按业务日落格——没有截止的待办不出现在日历里，
 *  这跟「计划内」那个智能列表是同一条规则，免得两处口径不一致。 */
export function CalendarView({
  items, selectedId, onSelect, domainLabel,
}: {
  items: Item[]
  /** 当前归属的中文名——进眉题副行，如「工程 · 本月 7 条」 */
  domainLabel?: string
  selectedId: string | null
  onSelect: (id: string) => void
}) {
  const t = today()
  const [cursor, setCursor] = useState(() => t.slice(0, 7) + '-01')

  const byDay = useMemo(() => {
    const m = new Map<string, Item[]>()
    for (const it of items) {
      const key = closable(it.type) ? it.dueAt : it.businessDate
      if (!key) continue
      const g = m.get(key) ?? []
      g.push(it)
      m.set(key, g)
    }
    return m
  }, [items])

  const first = parse(cursor)
  const lead = (first.getDay() + 6) % 7                 // 周一起头
  const daysInMonth = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate()
  const cells: string[] = []
  for (let i = lead - 1; i >= 0; i--) {
    const d = new Date(first.getFullYear(), first.getMonth(), -i)
    cells.push(toKey(d))
  }
  for (let i = 1; i <= daysInMonth; i++) {
    cells.push(toKey(new Date(first.getFullYear(), first.getMonth(), i)))
  }
  while (cells.length % 7) {
    const last = parse(cells[cells.length - 1])
    last.setDate(last.getDate() + 1)
    cells.push(toKey(last))
  }

  const monthOf = (k: string) => k.slice(0, 7)
  const inMonth = (k: string) => monthOf(k) === monthOf(cursor)

  const total = items.filter(it => {
    const key = closable(it.type) ? it.dueAt : it.businessDate
    return key && inMonth(key)
  }).length

  return (
    <main className="listpane calview" tabIndex={-1}>
      <div className="listpane-head">
        <div className="listpane-head-top">
          <div>
            <h1 className="num">{cursor.slice(0, 4)} 年 {Number(cursor.slice(5, 7))} 月</h1>
            <div className="sub">{domainLabel ? `${domainLabel} · ` : ''}本月 {total} 条 · 问题与待办按截止日，记录按业务日</div>
          </div>
          <div className="head-tools">
            <button className="tool" onClick={() => setCursor(addMonths(cursor, -1))} aria-label="上个月">‹</button>
            <button className="tool" onClick={() => setCursor(t.slice(0, 7) + '-01')}>今天</button>
            <button className="tool" onClick={() => setCursor(addMonths(cursor, 1))} aria-label="下个月">›</button>
          </div>
        </div>
      </div>

      <div className="cal-wrap">
        <div className="cal-week-head">
          {WEEK.map(w => <div key={w}>{w}</div>)}
        </div>
        <div className="cal-month">
          {cells.map(k => {
            const list = byDay.get(k) ?? []
            const shown = list.slice(0, MAX_CHIPS)
            return (
              <div key={k} className={`cal-cell${inMonth(k) ? '' : ' out'}${k === t ? ' today' : ''}`}>
                <div className="cal-cell-date num">
                  {k === t ? <span className="cal-today-dot">{Number(k.slice(8, 10))}</span>
                           : Number(k.slice(8, 10))}
                </div>
                {shown.map(it => {
                  const overdue = closable(it.type) && it.status !== 'DONE' && it.dueAt! < t
                  return (
                    <button
                      key={it.id}
                      className={`cal-chip${it.status === 'DONE' ? ' done' : ''}${overdue ? ' overdue' : ''}${selectedId === it.id ? ' on' : ''}`}
                      onClick={() => onSelect(it.id)}
                      title={`${TYPE_LABEL[it.type]} · ${it.text}`}
                    >
                      {it.type === 'SITE_ISSUE' && <span className={`sev-dot ${it.severity ?? 'low'}`} />}
                      <span className="cal-chip-text">{it.text}</span>
                    </button>
                  )
                })}
                {list.length > MAX_CHIPS && (
                  <div className="cal-more num">还有 {list.length - MAX_CHIPS} 条</div>
                )}
              </div>
            )
          })}
        </div>
        <div className="cal-foot">
          今天是 {dateHeading(t)}
        </div>
      </div>
    </main>
  )
}
