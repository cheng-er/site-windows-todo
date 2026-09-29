import type { CanonicalType, ViewKey } from '../types'

export const VIEW_TITLE: Record<ViewKey, string> = {
  myday: '我的一天', today: '今天', plan: '计划内', all: '全部',
  SITE_ISSUE: '问题', WORK_TASK: '待办', WORK_NOTE: '记录',
}

/** 在哪个列表建，就建哪个类型；智能列表默认建待办。 */
export const composeType = (v: ViewKey): CanonicalType =>
  v === 'SITE_ISSUE' || v === 'WORK_TASK' || v === 'WORK_NOTE' ? v : 'WORK_TASK'
