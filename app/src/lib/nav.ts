/* 页面与视图 —— v3 外壳（P1 批次 3）
 *
 * 图标栏上是「页面」：我的一天、日历、全部事项、统计、找回，设置钉在底部。
 * 「全部事项」页里再分「视图」：索引栏第一组（全部 / 待办 / 问题 / 记录）
 * 和「按日期」一组（计划内）；保存的筛选另记 savedId，不算视图。
 * 我的一天是独立页面，不再是列表里的一个视图。
 * 「今天」视图随批次 4 撤除——功能并进了「我的一天」页。
 */

import type { ViewKey } from '../types'
import type { UiPrefs } from './ui-prefs'

export type Page = 'myday' | 'quad' | 'calendar' | 'all' | 'stats' | 'find' | 'settings'

/** 全部事项页下的视图 */
export type AllView = Exclude<ViewKey, 'myday'>

export const PAGE_LABEL: Record<Page, string> = {
  myday: '我的一天',
  quad: '四象限',
  calendar: '日历',
  all: '全部事项',
  stats: '统计',
  find: '找回',
  settings: '设置',
}

const ALL_VIEWS: ReadonlySet<string> = new Set<AllView>(['all', 'plan', 'SITE_ISSUE', 'WORK_TASK', 'WORK_NOTE'])
const PAGES: ReadonlySet<string> = new Set<Page>(['myday', 'quad', 'calendar', 'all', 'stats', 'find', 'settings'])

export const isAllView = (v: unknown): v is AllView => typeof v === 'string' && ALL_VIEWS.has(v)

/** 界面偏好 → 起始页面与全部事项页的视图。
 *
 *  旧版（批次 3 之前）存的是 page = list / calendar / stats / settings 加一个 view：
 *   · list + 我的一天        → 我的一天
 *   · list + 其他视图        → 全部事项下的对应项
 *   · 日历、统计、设置        → 照旧
 *  批次 4：`view = today` 只从旧文件里读得出来——它对应的就是「我的一天」页。
 *  没存过、或者不认识的值    → 我的一天（默认页） */
export function resolveNav(prefs: UiPrefs): { page: Page; view: AllView } {
  const view: AllView = isAllView(prefs.view) ? prefs.view : 'all'
  const page: unknown = prefs.page
  if (page === 'list') {
    return isAllView(prefs.view) ? { page: 'all', view: prefs.view } : { page: 'myday', view: 'all' }
  }
  const resolved: Page = typeof page === 'string' && PAGES.has(page) ? page as Page : 'myday'
  /* 旧偏好 view=today + 列表页 → 我的一天；calendar/stats 等不受牵连 */
  if (prefs.view === 'today' && (resolved === 'all' || resolved === 'myday')) {
    return { page: 'myday', view: 'all' }
  }
  return { page: resolved, view }
}

/** 有索引栏的页面。我的一天是月历＋日志，全部是视图清单，设置是分节目录。 */
export const hasIndex = (p: Page): boolean => p === 'all' || p === 'settings' || p === 'myday'

/** 会打开详情的页面 */
export const showsDetail = (p: Page): boolean =>
  p === 'myday' || p === 'quad' || p === 'all' || p === 'find' || p === 'calendar'

/* ── 纸页与详情的尺寸（v3 CSS） ─────────────────────────── */

/** 纸页的规定宽度：普通 720、宽版 980、全部事项 620 */
export const SHEET_WIDTH: Record<Page, number> = {
  myday: 720, quad: 980, calendar: 980, all: 620, stats: 980, find: 720, settings: 720,
}
export const DETAIL_WIDTH = 440
/** 主区左右内边距各 28 */
export const MAIN_PADDING = 28
/** 全部事项页纸页靠左、和详情之间 20；其余页居中、间距 28（v3 .main.left / .main） */
export const sheetGap = (p: Page): number => (p === 'all' ? 20 : 28)
/** 索引栏收起后，主区左上角要给展开按钮让出的宽度（按钮 36 + 两侧各 20 − 已有的 28 内边距） */
export const EXPAND_ROOM = 48

/** 详情用哪种形态——**看主区的宽度，不看整个窗口**。
 *
 *  放得下「规定宽度的纸页 + 间距 + 440 的详情」（再加主区两侧内边距）就是纸页右边的一张卡；
 *  放不下就从主区右侧滑出（抽屉）。窄窗让位的次序是：先藏页边 → 详情改抽屉 → 纸页变窄，
 *  所以卡片形态要求纸页还是**规定宽度**；全部事项页的规定宽度是 620。 */
export function detailLayout(mainWidth: number, sheetWidth: number, gap: number, extraLeft = 0): 'inline' | 'drawer' {
  return mainWidth >= MAIN_PADDING * 2 + extraLeft + sheetWidth + gap + DETAIL_WIDTH ? 'inline' : 'drawer'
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
