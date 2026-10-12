import { useMemo, useState } from 'react'
import { typesForSide, type ItemSide } from '@core/domain/item-types.ts'
import type { Item, Severity } from '../types'
import { ISSUE_CATEGORIES, SEVERITY_LABEL, closable } from '../types'
import { addDays, parse, today, toKey } from '../lib/date'
import { delayOf } from '../lib/item'
import type { DelayRow } from '../lib/queries'
import { TbSlot } from './TbSlot'
import { EmptyState } from './EmptyState'

/* 图表决策记录（改之前先读）：
 *
 * 形式：闭环率、逾期数这类是「一个数」，用统计瓦片，不画图——给一个数配饼图是浪费。
 *       分类分布 / 严重度分布是「量值比较」，横向条形；顺序型不需要色相，
 *       所以一律 --chart-1 单色，身份靠左侧文字和严重度圆点带。
 *       近 8 周新增/闭环是「随时间变化的两个序列」，分组柱状。
 *
 * 颜色：只有趋势图是分类色（两序列），用 --chart-1 / --chart-2，
 *       已过 dataviz 校验器全项 PASS。tritan ΔE 6.6 落在下限带，
 *       所以图例常驻 + 每组固定左右顺序 + hover 直接读数（次要编码），
 *       不允许只靠颜色分辨。
 *
 * 无障碍：两序列有图例；提供表格视图；网格线退到 --chart-grid。
 */

type Bar = { key: string; label: string; value: number; sub?: string; dot?: Severity }

function HBars({ title, bars, note, emptyText = '还没有数据' }: {
  title: string; bars: Bar[]; note?: string; emptyText?: string
}) {
  const max = Math.max(1, ...bars.map(b => b.value))
  const empty = bars.every(b => b.value === 0)
  return (
    <section className="chart-card">
      <h2 className="chart-title">{title}</h2>
      {empty ? (
        <div className="chart-empty">{emptyText}</div>
      ) : (
        <div className="hbars">
          {bars.map(b => (
            <div className="hbar-row" key={b.key} title={`${b.label}：${b.value} 条`}>
              <div className="hbar-label">
                {b.dot && <span className={`sev-dot ${b.dot}`} />}
                {b.label}
              </div>
              <div className="hbar-track">
                <div className="hbar-fill" style={{ width: `${(b.value / max) * 100}%` }} />
              </div>
              <div className="hbar-value num">{b.value}{b.sub && <span className="hbar-sub">{b.sub}</span>}</div>
            </div>
          ))}
        </div>
      )}
      {note && <div className="chart-note">{note}</div>}
    </section>
  )
}

export function StatsView({ items, domain = 'all', delays = [] }: {
  items: Item[]
  domain?: ItemSide
  /** 本地延期记录（`items.delays`）。远程页没有这一路，传空即可。 */
  delays?: DelayRow[]
}) {
  const [tableView, setTableView] = useState(false)
  const showIssues = typesForSide(domain).includes('SITE_ISSUE')
  const t = today()

  const s = useMemo(() => {
    const closables = items.filter(it => closable(it.type))
    const openItems = closables.filter(it => it.status !== 'DONE')
    const doneItems = closables.filter(it => it.status === 'DONE')
    const overdue = openItems.filter(it => it.dueAt && it.dueAt < t)
    const issues = items.filter(it => it.type === 'SITE_ISSUE')

    // 近 8 周，按日期键取本机周一午夜，避免夏令时周偏移一小时。
    const monday = parse(t)
    monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7))
    const weeks = Array.from({ length: 8 }, (_, i) => {
      const startKey = addDays(toKey(monday), -(7 - i) * 7)
      const start = parse(startKey)
      const end = parse(addDays(startKey, 7)).getTime()
      return {
        label: `${start.getMonth() + 1}/${start.getDate()}`,
        start: start.getTime(),
        end,
        created: items.filter(it => it.createdAtMs >= start.getTime() && it.createdAtMs < end).length,
        closed: closables.filter(it => it.status === 'DONE'
          && it.statusUpdatedAtMs >= start.getTime() && it.statusUpdatedAtMs < end).length,
      }
    })

    // 从业务日算，不用 Date.now()：
    //   ① render 期间读墙钟是不纯的，重渲染时"近 7 天"的边界会跳
    //   ② 这样才跟 DevPanel 里改「今天」一致，否则改了日期统计不动
    const weekAgo = parse(addDays(t, -7)).getTime()
    return {
      open: openItems.length,
      done: doneItems.length,
      overdue: overdue.length,
      rate: closables.length ? Math.round(doneItems.length / closables.length * 100) : 0,
      newThisWeek: items.filter(it => it.createdAtMs >= weekAgo).length,
      closedThisWeek: closables.filter(it => it.status === 'DONE' && it.statusUpdatedAtMs >= weekAgo).length,
      byCategory: ISSUE_CATEGORIES.map(c => ({
        key: c, label: c,
        value: issues.filter(it => it.category === c).length,
        sub: ` / 未闭环 ${issues.filter(it => it.category === c && it.status !== 'DONE').length}`,
      })) as Bar[],
      bySeverity: (['high', 'mid', 'low'] as Severity[]).map(v => ({
        key: v, label: SEVERITY_LABEL[v], dot: v,
        value: issues.filter(it => it.severity === v).length,
      })) as Bar[],
      weeks,
      issuesTotal: issues.length,
      /* 延期原因（近 30 天）：只数当前归属池里的事。
       * 「其他」和只写了说明没选原因的，都归进「其他」（§3.5）。 */
      ...(() => {
        const since = parse(addDays(t, -30)).getTime()
        const ids = new Set(items.map(i => i.id))
        const recent = delays.filter(d => ids.has(d.itemId) && d.atMs >= since)
        const byReason = new Map<string, number>()
        for (const d of recent) {
          const r = delayOf(d.content)
          const key = r?.reason && r.reason !== '其他' ? r.reason : '其他'
          byReason.set(key, (byReason.get(key) ?? 0) + 1)
        }
        const bars = [...byReason.entries()]
          .sort((a, b) => b[1] - a[1])
          .map(([key, value]) => ({ key, label: key, value }))
        return { delayTotal: recent.length, byDelayReason: bars as Bar[] }
      })(),
    }
  }, [items, t, delays])

  const wMax = Math.max(1, ...s.weeks.flatMap(w => [w.created, w.closed]))
  const lastIdx = s.weeks.length - 1
  /* 数据不足（全库不足 3 条，含首次使用）：只留一句占位说明，不画 KPI 和零值图（m1/E05） */
  const sparse = items.length < 3

  /* 版式照 v3（修复单 15-3、15-5）：KPI 是细线分隔的一行、宋体大数字；图不套框，
   * 分组靠留白和细线；近 8 周走势紧跟 KPI；看图 / 看表是标题同一行的分段选择。 */
  return (
    <main className="listpane statsview">
      {/* 页头搬进标题栏带（v4 S2）：「看图 / 看表」分段也挪进 .tb-tools */}
      <TbSlot>
        <h1 className="tb-title">统计</h1>
        <span className="tb-sub">全部事项概览</span>
        {!sparse && (
          <span className="tb-tools">
            <span className="segment" role="group" aria-label="展示方式">
              <button type="button" aria-pressed={!tableView} onClick={() => setTableView(false)}>看图</button>
              <button type="button" aria-pressed={tableView} onClick={() => setTableView(true)}>看表</button>
            </span>
          </span>
        )}
      </TbSlot>

      {sparse ? (
        <div className="stats-scroll">
          <EmptyState title="还没有足够的数据" hint="添加并完成一些事项后，这里会显示完成情况和趋势。" />
        </div>
      ) : (
      <div className="stats-scroll">
        {/* ── KPI：一个数就是一个数，不画图 ── */}
        <div className="kpi">
          <div>
            <div className="k">完成率</div>
            <div className="v num">{s.rate}<small>%</small></div>
            <div className="d num">{s.done} / {s.done + s.open} · 问题以闭环计</div>
          </div>
          <div>
            <div className="k">未完成</div>
            <div className="v num">{s.open}</div>
          </div>
          <div>
            <div className="k">已逾期</div>
            <div className={`v num${s.overdue ? ' red' : ''}`}>{s.overdue}</div>
            {s.overdue > 0 && <div className="d">需要处理</div>}
          </div>
          <div>
            <div className="k">近 7 天新增</div>
            <div className="v num">{s.newThisWeek}</div>
          </div>
          <div>
            <div className="k">近 7 天完成</div>
            <div className="v num">{s.closedThisWeek}</div>
          </div>
        </div>

        {tableView ? (
          <section className="chart-card">
            <h2 className="chart-title">数据表</h2>
            <table className="stats-table">
              <caption className="sr-only">本表与上方图表数据一致</caption>
              <thead><tr><th>维度</th><th>项</th><th className="num">数量</th></tr></thead>
              <tbody>
                {s.weeks.map(w => (
                  <tr key={`w${w.label}`}><td>周（{w.label} 起）</td><td>新增 / 完成</td>
                    <td className="num">{w.created} / {w.closed}</td></tr>
                ))}
                {showIssues && s.byCategory.map(b => (
                  <tr key={`c${b.key}`}><td>问题分类</td><td>{b.label}</td><td className="num">{b.value}</td></tr>
                ))}
                {showIssues && s.bySeverity.map(b => (
                  <tr key={`s${b.key}`}><td>严重度</td><td>{b.label}</td><td className="num">{b.value}</td></tr>
                ))}
                {s.byDelayReason.map(b => (
                  <tr key={`d${b.key}`}><td>延期原因（近 30 天）</td><td>{b.label}</td><td className="num">{b.value}</td></tr>
                ))}
              </tbody>
            </table>
          </section>
        ) : (
          <>
            {/* ── 两序列：图例常驻 + 固定左右顺序 + hover 读数，不靠颜色单打 ── */}
            <section className="chart-card">
              <div className="chart-head">
                <h2 className="chart-title">近 8 周 · 新增与完成</h2>
                <div className="legend">
                  <span className="legend-item"><i className="swatch s1" />新增</span>
                  <span className="legend-item"><i className="swatch s2" />完成</span>
                </div>
              </div>
              <div className="wbars" role="img" aria-label="近 8 周每周新增与完成数量">
                {s.weeks.map((w, i) => (
                  <div className="wcol" key={w.label}>
                    <div className="wbar-pair">
                      <div className="wbar s1" style={{ height: `${(w.created / wMax) * 100}%` }}
                        title={`${w.label} 起这一周 · 新增 ${w.created} 条`}>
                        {i === lastIdx && w.created > 0 && <span className="wbar-tag num">{w.created}</span>}
                      </div>
                      <div className="wbar s2" style={{ height: `${(w.closed / wMax) * 100}%` }}
                        title={`${w.label} 起这一周 · 完成 ${w.closed} 条`}>
                        {i === lastIdx && w.closed > 0 && <span className="wbar-tag num">{w.closed}</span>}
                      </div>
                    </div>
                    <div className="wcol-label num">{w.label}</div>
                  </div>
                ))}
              </div>
              <div className="chart-note">悬停可查看每周数量。</div>
            </section>

            {showIssues && <><HBars title="问题按分类" bars={s.byCategory}
              emptyText="还没有问题"
              note={`共 ${s.issuesTotal} 条问题。`} />
            <HBars title="问题按严重度" bars={s.bySeverity} /></>}
            {/* 延期原因（§3.5）：本地审计口径——记录不同步，所以这里明说在哪台机器上 */}
            <HBars title={`延期原因（近 30 天 ${s.delayTotal} 次）`} bars={s.byDelayReason}
              emptyText="近 30 天没有延期"
              note="未选择原因的延期计入「其他」。" />
          </>
        )}
      </div>
      )}
    </main>
  )
}
