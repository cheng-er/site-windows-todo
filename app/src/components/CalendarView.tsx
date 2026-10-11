import { useMemo, useState } from 'react'
import type { Item } from '../types'
import { closable, TYPE_LABEL } from '../types'
import { addMonths, parse, toKey, today } from '../lib/date'
import { calendarCellDay, planDay } from '../lib/days'
import { Icon } from './icons'
import { TbSlot } from './TbSlot'
import { EmptyState } from './EmptyState'

const WEEK = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']
const MAX_CHIPS = 3
/** 安排灰点的解释（B3 R4）：空月放在空态里，混合月单独一行 */
const PLANNED_HINT = '灰点表示有安排，点日期查看当天事项'

/** 日历月视图（v3 .calh / .cg / .cw / .cd / .ce，修复单 15-2）。
 *  问题/待办按截止日落格，记录按记录日期落格——没有截止的待办不出现在日历里，
 *  这跟「有截止」那个智能列表是同一条规则，免得两处口径不一致。
 *
 *  版式照 v3：标题右边是图标箭头和一个小的「今天」胶囊；星期表头在网格里、靠左、写「周一」；
 *  格子 126px 高，周末格子着色，月外的日子只把日期变淡；条目是圆点加文字，逾期只有圆点变红。
 *
 *  1.4.4 B3：侧栏迷你月历撤掉后，「看别的日子」从这里进——点格子左上角的日期数字，
 *  回到我的一天并切到那天（onOpenDay）。本月没有截止事项或记录时用统一空状态模板（收窄的 es-inline），
 *  网格照样铺——它同时是去别的日子的入口，不能因为本月没事项就收掉。
 *
 *  返工 r1（设计方裁定保留 S1）：原侧栏月历「哪天有安排」的标点搬到这里——凡是有事项把这天定为
 *  「哪天做」（myDayDate）的日子，日期数字下方画一个 3px 灰点（.cd.pl，画法同桌面组件月历）。
 *  只是标点，不改落格：条目仍按截止日 / 记录日期落格。 */
export function CalendarView({
  items, selectedId, onSelect, onOpenDay,
}: {
  items: Item[]
  selectedId: string | null
  onSelect: (id: string) => void
  /** 点日期数字：在我的一天里看这一天 */
  onOpenDay?: (day: string) => void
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

  /* 有安排的日子：哪天做（myDayDate）落在这天，不分状态（同原侧栏标点口径的「哪天做」那一半） */
  const planned = useMemo(() => {
    const s = new Set<string>()
    for (const it of items) { const d = planDay(it); if (d) s.add(d) }
    return s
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
  /* 返工 r2 · R4：本月有没有安排灰点（只看本月格；截止 / 记录的落格规则不变） */
  const monthPlanned = cells.some(k => inMonth(k) && planned.has(k))

  return (
    <main className="listpane calview" tabIndex={-1}>
      {/* 页头搬进标题栏带（v4 S2）：标题 + 「本月 N 条」副标题；月份与翻月工具留在内容区 */}
      <TbSlot>
        <h1 className="tb-title">日历</h1>
        <span className="tb-sub">本月 {total} 条 · 问题和待办按截止日显示，记录按记录日期显示</span>
      </TbSlot>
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

      {total === 0 && (
        /* 返工 r2 · R4：格子只按截止日 / 记录日落条目，「没有事项」会被读成「没有安排」——说清范围；
           有安排灰点时补一句灰点的意思 */
        <EmptyState className="cal-empty es-inline" title="本月暂无截止事项或记录"
          hint={monthPlanned ? PLANNED_HINT
            : items.length === 0 ? '设了截止日的问题和待办、以及记录，会按日期显示在这里。' : undefined} />
      )}
      {/* 1.4.4 B4（B3 复验 r2 · R4）：本月有截止 / 记录、同时也有安排灰点（混合月）时，
          灰点的意思同样要说——只看本月格，月外格的灰点不算 */}
      {total > 0 && monthPlanned && <p className="cal-hint">{PLANNED_HINT}</p>}
      <div className="cg" aria-label="月历">
        {WEEK.map(w => <div key={w} className="cw">{w}</div>)}
        {cells.map((k, i) => {
          const list = byDay.get(k) ?? []
          const shown = list.slice(0, MAX_CHIPS)
          const we = i % 7 >= 5
          return (
            <div key={k}
              className={`cd${inMonth(k) ? '' : ' o'}${we ? ' we' : ''}${k === t ? ' t' : ''}${planned.has(k) ? ' pl' : ''}`}>
              <div className="dn num">{onOpenDay ? (
                <button type="button" className="dn-go" onClick={() => onOpenDay(k)}
                  aria-label={`在我的一天查看 ${Number(k.slice(5, 7))} 月 ${Number(k.slice(8, 10))} 日`}
                  title={planned.has(k) ? '在我的一天查看这一天（有安排）' : '在我的一天查看这一天'}><span>{Number(k.slice(8, 10))}</span></button>
              ) : <span title={planned.has(k) ? '这天有安排' : undefined}>{Number(k.slice(8, 10))}</span>}</div>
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
