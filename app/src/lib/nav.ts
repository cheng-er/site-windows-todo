/* 主导航仅有全部事项与搜索；设置保留为对话框。 */
import type { ViewKey } from '../types'
import type { UiPrefs } from './ui-prefs'
export type Page = 'all' | 'find' | 'settings' | 'project' | 'notes' | 'note' | 'notes-trash'
export type AllView = Exclude<ViewKey, 'myday' | 'plan'>
export const PAGE_LABEL: Record<Page, string> = { all: '全部事项', find: '搜索', settings: '设置', project: '工程', notes: '笔记', note: '笔记编辑器', 'notes-trash': '回收站' }
const ALL_VIEWS: ReadonlySet<string> = new Set<AllView>(['today', 'all', 'SITE_ISSUE', 'WORK_TASK', 'WORK_NOTE'])
export const isAllView = (v: unknown): v is AllView => typeof v === 'string' && ALL_VIEWS.has(v)
/** 已移除的页面不能沿用它曾经记住的子视图。
 *  1.6 段 2 起默认进「今天」；旧的 `myday` / `today` 和不认识的视图都落到这里。 */
export function resolveNav(prefs: UiPrefs): { page: Page; view: AllView } {
  const removed = ['myday', 'quad', 'calendar', 'stats'].includes(prefs.page ?? '')
  return {
    page: prefs.page === 'find' ? 'find' : 'all',
    view: !removed && isAllView(prefs.view) ? prefs.view : 'today',
  }
}
export const hasSideCtx = (p: Page): boolean => p === 'all' || p === 'project' || p === 'notes' || p === 'note' || p === 'notes-trash'
export const showsDetail = (p: Page): boolean => p === 'all' || p === 'find' || p === 'project'
export const LIST_MIN = { all: 400, find: 420, project: 400 }
export const NARROW_QUERY = '(max-width: 1279px)'
export const detailWidth = (narrow: boolean): number => narrow ? 360 : 400
export function detailLayout(workWidth: number, page: Page, narrow: boolean): 'inline' | 'drawer' {
  if (page !== 'all' && page !== 'find' && page !== 'project') return 'drawer'
  return workWidth >= LIST_MIN[page] + detailWidth(narrow) ? 'inline' : 'drawer'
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
