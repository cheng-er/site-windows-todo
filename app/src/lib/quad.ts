/* 四象限页的规则体检与小状态（P1 批次 5）。
 *
 * 体检只有**规则**，没有 AI——AI 的建议在任务单里是明确排除项，
 * 这里一个占位都不留，省得将来有人照着半拉结构往里接。
 *
 * 「不用」和「今天不再显示」都是**会话内存**：当天有效、重开就忘。
 * 不落盘——偏好文件里多一根刺比记住一次忽略更亏。 */

import type { Item } from '../types'
import { addDays, diffDays, today } from './date'
import { md, quadrant } from './item'

export interface CheckupItem {
  /** 当天唯一的忽略键（「不用」按它记） */
  key: string
  kind: 'over5' | 'overdue' | 'unplanned'
  /** 指向某条事项的为琥珀点行 */
  itemId?: string
  text: string
  sub: string
}

export const QUAD_WARN_LIMIT = 5

/** 三条规则，按任务单 §3.1 措辞：
 *  1. 「重要且紧急」超过 5 件——一条总提示，没有操作
 *  2. 逾期、还没排进今天——「加进今天」（逾期会走延期弹窗）
 *  3. 重要不紧急、7 天内截止、还没安排日——「排个日子」 */
export function quadCheckup(items: Item[], t = today()): CheckupItem[] {
  const out: CheckupItem[] = []
  const q1 = items.filter(it => quadrant(it, t) === 1).length
  if (q1 > QUAD_WARN_LIMIT) {
    out.push({
      key: 'q1-over', kind: 'over5',
      text: `重要且紧急 ${q1} 件，超过 ${QUAD_WARN_LIMIT} 件`,
      sub: '同时盯这么多件，容易哪件都没盯住。挑一两件往下拖成不重要，或者跟相关的人商量往后排。',
    })
  }
  for (const it of items) {
    if (it.dueAt && it.dueAt < t && it.myDayDate !== t) {
      out.push({
        key: `ov:${it.id}`, kind: 'overdue', itemId: it.id,
        text: `「${it.text}」逾期 ${-diffDays(t, it.dueAt)} 天，还没排进今天`,
        sub: '点「加进今天」会先写延期说明——和列表里的延期是同一个流程。',
      })
    }
  }
  for (const it of items) {
    if (it.priority === 'high' && it.dueAt
      && it.dueAt > addDays(t, 1) && it.dueAt <= addDays(t, 7) && !it.myDayDate) {
      out.push({
        key: `up:${it.id}`, kind: 'unplanned', itemId: it.id,
        text: `「${it.text}」${md(it.dueAt)} 截止，还没安排哪天做`,
        sub: '重要不紧急的事最容易拖到变紧急，建议先排个日子。',
      })
    }
  }
  return out
}

/* ── 「不用」与「今天不再显示」的内存存根 ── */

const dismissed = new Set<string>()
let hiddenDay: string | null = null

export const dismissCheckup = (key: string, t = today()): void => { dismissed.add(`${t}:${key}`) }
export const checkupDismissed = (key: string, t = today()): boolean => dismissed.has(`${t}:${key}`)
export const hideCheckupToday = (t = today()): void => { hiddenDay = t }
export const checkupHiddenToday = (t = today()): boolean => hiddenDay === t

/** 测试与 DevPanel 用：把当天记忆清掉，体检回到没点过的样子 */
export function resetCheckupMemory(): void {
  dismissed.clear()
  hiddenDay = null
}

/* ── 行小标的「+N」折叠（返工 r1，终验 D4 修正量法）──
 * 行宽不够时小标**从后往前**收进一枚「+N」，前排的截止日/提醒只要放得下
 * 就必须留下。入参是每个小标的**宽度**（offsetWidth 累加），不是右边界——
 * offsetLeft 是相对 offsetParent 量的，.qrow 加了 position:relative 后
 * 那个数里混着勾选框和标题的宽度，会把所有小标误判成放不下（r2 的坑）。
 * 放不下全部时给「+N」徽标预留 gap+moreW 再数一遍。 */
export function fitCount(widths: number[], avail: number, gap = 6, moreW = 44): number {
  const used = (n: number): number =>
    widths.slice(0, n).reduce((s, w) => s + w, 0) + gap * Math.max(0, n - 1)
  let n = 0
  while (n < widths.length && used(n + 1) <= avail) n++
  if (n === widths.length) return n
  let m = 0
  while (m < widths.length && used(m + 1) + gap + moreW <= avail) m++
  return m
}
