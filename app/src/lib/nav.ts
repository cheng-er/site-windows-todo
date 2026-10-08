/* 页面与视图 —— v3 外壳（P1 批次 3）
 *
 * 图标栏上是「页面」：我的一天、全部事项、日历、统计、搜索，设置钉在底部。
 * 我的一天内部有列表/四象限两种视图；旧 quad 页面偏好迁移到后一种。
 * 「全部事项」页里再分「视图」：索引栏第一组（全部 / 待办 / 问题 / 记录）
 * 和「按日期」一组（有截止）；保存的筛选另记 savedId，不算视图。
 * 我的一天是独立页面，不再是列表里的一个视图。
 * 「今天」视图随批次 4 撤除——功能并进了「我的一天」页。
 */

import type { ViewKey } from '../types'
import type { UiPrefs } from './ui-prefs'

export type Page = 'myday' | 'calendar' | 'all' | 'stats' | 'find' | 'settings'
export type MydayView = 'list' | 'quad'

/** 全部事项页下的视图 */
export type AllView = Exclude<ViewKey, 'myday'>

export const PAGE_LABEL: Record<Page, string> = {
  myday: '我的一天',
  calendar: '日历',
  all: '全部事项',
  stats: '统计',
  find: '搜索',
  settings: '设置',
}

const ALL_VIEWS: ReadonlySet<string> = new Set<AllView>(['all', 'plan', 'SITE_ISSUE', 'WORK_TASK', 'WORK_NOTE'])
const PAGES: ReadonlySet<string> = new Set<Page>(['myday', 'calendar', 'all', 'stats', 'find', 'settings'])

export const isAllView = (v: unknown): v is AllView => typeof v === 'string' && ALL_VIEWS.has(v)

/** 界面偏好 → 起始页面与全部事项页的视图。
 *
 *  旧版（批次 3 之前）存的是 page = list / calendar / stats / settings 加一个 view：
 *   · list + 我的一天        → 我的一天
 *   · list + 其他视图        → 全部事项下的对应项
 *   · 日历、统计              → 照旧；设置 → 我的一天（设置已改成对话框）
 *  批次 4：`view = today` 只从旧文件里读得出来——它对应的就是「我的一天」页。
 *  没存过、或者不认识的值    → 我的一天（默认页） */
export function resolveNav(prefs: UiPrefs): { page: Page; view: AllView; mydayView: MydayView } {
  const view: AllView = isAllView(prefs.view) ? prefs.view : 'all'
  const mydayView: MydayView = prefs.mydayView === 'quad' ? 'quad' : 'list'
  const page: unknown = prefs.page
  if (page === 'quad') return { page: 'myday', view, mydayView: 'quad' }
  if (page === 'settings') return { page: 'myday', view, mydayView }
  if (page === 'list') {
    return isAllView(prefs.view) ? { page: 'all', view: prefs.view, mydayView } : { page: 'myday', view: 'all', mydayView }
  }
  const resolved: Page = typeof page === 'string' && PAGES.has(page) ? page as Page : 'myday'
  /* 旧偏好 view=today + 列表页 → 我的一天；calendar/stats 等不受牵连 */
  if (prefs.view === 'today' && (resolved === 'all' || resolved === 'myday')) {
    return { page: 'myday', view: 'all', mydayView }
  }
  return { page: resolved, view, mydayView }
}

/** 侧栏有「本页上下文」段的页面：我的一天是月历＋记录，全部是视图与清单。
 *  其余页面（含设置——批次 1 起设置索引撤掉）这一段不渲染，换成一块留白。 */
export const hasSideCtx = (p: Page): boolean => p === 'all' || p === 'myday'

/** 会打开详情的页面 */
export const showsDetail = (p: Page): boolean =>
  p === 'myday' || p === 'all' || p === 'find' || p === 'calendar'

/* ── 详情停靠的尺寸（v4 §5.4） ─────────────────────────── */

/** 列表栏至少要留的宽度；放不下「列表最小宽 + 详情宽」就改抽屉 */
export const LIST_MIN: Record<Exclude<Page, 'settings'>, number> = {
  myday: 420, all: 400, find: 420, calendar: 600, stats: 9999,
}
/** 窄窗断点（v4 §5.1）：CSS 与 JS 两边一致，都只有这一个 */
export const NARROW_QUERY = '(max-width: 1279px)'
export const detailWidth = (narrow: boolean): number => (narrow ? 360 : 400)

/** 详情用哪种形态——看 `.work` 的宽度（侧栏右边、窗口右缘之间的一整段，含详情）。
 *
 *  放得下「列表最小宽 + 详情宽」就靠右停靠（细线分隔）；放不下就从右侧滑出抽屉。
 *  量 `.work` 不量 `.mainwrap`——详情停靠后 mainwrap 会变窄，量它会让两种形态来回翻。 */
export function detailLayout(workWidth: number, page: Page, narrow: boolean, mydayView: MydayView = 'list'): 'inline' | 'drawer' {
  // settings 仅是旧偏好值，没有页面宽度，也不会停靠详情。
  if (page === 'settings') return 'drawer'
  const listMin = page === 'myday' && mydayView === 'quad' ? 600 : LIST_MIN[page]
  return workWidth >= listMin + detailWidth(narrow) ? 'inline' : 'drawer'
}

/* ── 日期文字 ───────────────────────────────────────────── */

const WEEK_CN = '日一二三四五六'

/** ISO 周数（周一为一周之始，含 1 月 4 日的那周是第 1 周） */
export function isoWeek(key: string): number {
  const [y, m, d] = key.split('-').map(Number)
  const t = new Date(Date.UTC(y!, m! - 1, d!))
  const dow = (t.getUTCDay() + 6) % 7            // 周一 = 0
  t.setUTCDate(t.getUTCDate() - dow + 3)         // 挪到同一周的周四
  const jan4 = new Date(Date.UTC(t.getUTCFullYear(), 0, 4))
  const jan4Dow = (jan4.getUTCDay() + 6) % 7
  jan4.setUTCDate(jan4.getUTCDate() - jan4Dow + 3)
  return 1 + Math.round((t.getTime() - jan4.getTime()) / (7 * 864e5))
}

/** 「9月28日，星期一」 */
export function dayTitle(key: string): string {
  const [y, m, d] = key.split('-').map(Number)
  const w = new Date(y!, m! - 1, d!).getDay()
  return `${m}月${d}日，星期${WEEK_CN[w]}`
}
