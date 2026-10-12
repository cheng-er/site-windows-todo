/* 行尾文字（1.4.4 B3）：列表行与四象限行共用。
 *
 * 行尾只剩一段提示灰文字，各段用「 · 」连接（分隔符由 CSS 画，不进文字）。
 * 顺序钉死（放不下时从后往前丢，被丢的段进行尾 title）：
 *   1. 步骤进度  有步骤才显示，写「已勾/总数」
 *   2. 时间词    只取一个：截止日（没做完时）→ 提醒 → 哪天做；记录取记录日期（分节页段首已有日期时不显示）
 *   3. 类型      混排的列表里问题写「问题」、记录写「记录」；单一类型的列表不写
 *   4. 严重度    只有问题的「高」写成红字段；中、低不占段，行首也不再画点
 *   5. 分类      问题的分类
 *   6. 状态      跟进中 / 已完成 / 已闭环；「未处理」省略
 *   7. 其余      原有小标按原顺序改成文字：没回应 → 重复 → 标签 →（四象限「全部」归属下）归属
 * 赭红段只两个：逾期、严重度高；其余一律 --ink3。 */
import type { Item } from '../types'
import { closable } from '../types'
import { dueText, md } from './date'
import { DOMAIN_LABEL, repeatLabel, whenChip } from './item'

export interface TailSeg {
  key: string
  label: string
  /** 只有逾期为 true */
  red?: boolean
  /** 悬停提示（截止日的来由、标签全文等）；不给就用 label */
  title?: string
}

export interface TailOpts {
  /** 混排列表才写类型字（我的一天、全部、有截止、搜索、筛选、四象限） */
  typeTag: boolean
  /** 我的一天当前看的日子：哪天做 / 提醒前缀按它省略 */
  viewDay?: string
  /** 「截止到了，自动列进我的一天」的提示只在我的一天里给 */
  myday?: boolean
  unanswered?: boolean
  /** 分节页段首已经写了日期：记录行不再重复日期 */
  dateGrouped?: boolean
  /** 四象限在「全部」归属下：末尾补归属 */
  domainTag?: boolean
}

export function rowTail(item: Item, o: TailOpts): TailSeg[] {
  const segs: TailSeg[] = []
  const done = item.status === 'DONE'

  /* 1. 步骤进度 */
  if (item.steps?.length) {
    const ticked = item.steps.filter(s => s.done).length
    segs.push({ key: 'stp', label: `${ticked}/${item.steps.length}`, title: `步骤 ${ticked}/${item.steps.length}` })
  }

  /* 2. 时间词（只取一个） */
  if (!closable(item.type)) {
    if (!o.dateGrouped) segs.push({ key: 'date', label: md(item.businessDate), title: `记录日期 ${md(item.businessDate)}` })
  } else {
    const due = done ? null : dueText(item.dueAt)
    if (due) {
      const earlier = !!item.myDayDate && item.dueAt! < item.myDayDate
      const automatic = !!o.myday && !!o.viewDay && item.myDayDate !== o.viewDay && item.dueAt! <= o.viewDay
      segs.push({
        key: 'due', label: due.text, red: due.overdue || undefined,
        title: automatic ? '截止到了，自动列进我的一天'
          : earlier ? `截止早于哪天做 ${item.myDayDate!.slice(5).replace('-', '/')}` : due.text,
      })
    } else {
      const when = whenChip(item, o.viewDay)
      const pick = when.find(w => w.key === 'rm') ?? when.find(w => w.key === 'plan')
      if (pick) segs.push({ key: pick.key, label: pick.label, title: pick.key === 'rm' ? `提醒 ${pick.label}` : `哪天做 ${pick.label}` })
    }
  }

  /* 3. 类型 */
  if (o.typeTag && item.type === 'SITE_ISSUE') segs.push({ key: 'ty', label: '问题' })
  if (o.typeTag && item.type === 'WORK_NOTE') segs.push({ key: 'ty', label: '记录' })

  /* 4. 严重度：高不只靠红点，行尾写出字（WCAG 1.4.1 不只靠颜色）。排在分类前，窄行先丢分类不丢它 */
  if (item.type === 'SITE_ISSUE' && item.severity === 'high') segs.push({ key: 'sev', label: '严重度高', red: true })

  /* 5. 分类 */
  if (item.type === 'SITE_ISSUE' && item.category) segs.push({ key: 'cat', label: item.category })

  /* 6. 状态（叫法：待办说「完成」，问题说「闭环」；未处理省略） */
  if (closable(item.type)) {
    if (item.status === 'FOLLOW_UP') segs.push({ key: 'st', label: '跟进中' })
    else if (done) segs.push({ key: 'st', label: item.type === 'SITE_ISSUE' ? '已闭环' : '已完成' })
  }

  /* 7. 其余 */
  if (o.unanswered && closable(item.type)) segs.push({ key: 'unans', label: '提醒没回应' })
  if (item.repeat && closable(item.type)) segs.push({ key: 'rp', label: repeatLabel(item.repeat) })
  if (item.tags.length) {
    const tagText = item.tags.map(t => `#${t}`).join(' ')
    segs.push({ key: 'tg', label: tagText, title: tagText })
  }
  if (o.domainTag) segs.push({ key: 'dom', label: DOMAIN_LABEL[item.domain] })
  return segs
}

/** 圆点的读法：问题行行首外侧 6px 圆点，严重度高用赭红 */
export const issueDotLabel = (item: Item): string =>
  item.severity === 'high' ? '问题 · 严重度高' : item.severity === 'mid' ? '问题 · 严重度中' : item.severity === 'low' ? '问题 · 严重度低' : '问题'
