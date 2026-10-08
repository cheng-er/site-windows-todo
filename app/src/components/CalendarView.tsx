import { useMemo, useState } from 'react'
import type { Item } from '../types'
import { closable, TYPE_LABEL } from '../types'
import { addMonths, parse, toKey, today } from '../lib/date'
import { calendarCellDay } from '../lib/days'
import { Icon } from './icons'
import { TbSlot } from './TbSlot'

const WEEK = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']
const MAX_CHIPS = 3

/** 日历月视图（v3 .calh / .cg / .cw / .cd / .ce，修复单 15-2）。
 *  问题/待办按截止日落格，记录按记录日期落格——没有截止的待办不出现在日历里，
 *  这跟「有截止」那个智能列表是同一条规则，免得两处口径不一致。
 *
 *  版式照 v3：标题右边是图标箭头和一个小的「今天」胶囊；星期表头在网格里、靠左、写「周一」；
 *  格子 126px 高，周末格子着色，月外的日子只把日期变淡；条目是圆点加文字，逾期只有圆点变红。 */
export function CalendarView({
  items, selectedId, onSelect,
}: {
  items: Item[]
  selectedId: string | null
  onSelect: (id: string) => void
}) {
  const t = today()
  const [cursor, setCursor] = useState(() => t.slice(0, 7) + '-01')

  const byDay = useMemo(() => {
    const m = new Map<string, Item[]>()
    for (const it of items) {
      const key = calendarCellDay(it)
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
    const key = calendarCellDay(it)
    return key && inMonth(key)
  }).length

  return (
    <main className="listpane calview" tabIndex={-1}>
      {/* 页头搬进标题栏带（v4 S2）：标题 + 「本月 N 条」副标题；月份与翻月工具留在内容区 */}
      <TbSlot>
        <h1 className="tb-title">日历</h1>
        <span className="tb-sub">本月 {total} 条 · 问题和待办按截止日显示，记录按记录日期显示</span>
      </TbSlot>
      {total === 0 && (
        <p className="rsum cal-empty">本月没有事项{items.length === 0 ? '。设了截止日的问题和待办、以及记录，会按日期显示在这里。' : ''}</p>
      )}
      <div className="calh">
        <h2 className="num">{cursor.slice(0, 4)} 年 {Number(cursor.slice(5, 7))} 月</h2>
        <span className="nv">
          <button type="button" className="ib" onClick={() => setCursor(addMonths(cursor, -1))} aria-label="上个月" title="上个月">
            <Icon name="chevL" size="s" />
          </button>
          <button type="button" className="ib" onClick={() => setCursor(addMonths(cursor, 1))} aria-label="下个月" title="下个月">
            <Icon name="chev" size="s" />
          </button>
        </span>
        <button type="button" className="b sm" onClick={() => setCursor(t.slice(0, 7) + '-01')}>今天</button>
      </div>

      <div className="cg" aria-label="月历">
        {WEEK.map(w => <div key={w} className="cw">{w}</div>)}
        {cells.map((k, i) => {
          const list = byDay.get(k) ?? []
          const shown = list.slice(0, MAX_CHIPS)
          const we = i % 7 >= 5
          return (
            <div key={k}
              className={`cd${inMonth(k) ? '' : ' o'}${we ? ' we' : ''}${k === t ? ' t' : ''}`}>
              <div className="dn num"><span>{Number(k.slice(8, 10))}</span></div>
              {shown.map(it => {
                const overdue = closable(it.type) && it.status !== 'DONE' && it.dueAt! < t
                return (
                  <button
                    type="button"
                    key={it.id}
                    className={`ce cal-chip${it.status === 'DONE' ? ' done' : ''}${overdue ? ' red' : ''}${selectedId === it.id ? ' on' : ''}`}
                    onClick={() => onSelect(it.id)}
                    title={`${TYPE_LABEL[it.type]} · ${it.text}`}
                  >
                    <i aria-hidden="true" />
                    <span className="cal-chip-text">{it.text}</span>
                  </button>
                )
              })}
              {list.length > MAX_CHIPS && (
                <div className="ce more num">还有 {list.length - MAX_CHIPS} 条</div>
              )}
            </div>
          )
        })}
      </div>
    </main>
  )
}
