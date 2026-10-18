import type { CanonicalType, ViewKey } from '../types'
import { typeForSide, type ItemSide } from '@core/domain/item-types.ts'

export const VIEW_TITLE: Record<ViewKey, string> = {
  today: '今天', myday: '我的一天', plan: '有截止', all: '全部',
  SITE_ISSUE: '问题', WORK_TASK: '待办', WORK_NOTE: '记录',
}

/** 在哪个列表建，就建哪个类型；智能列表默认建待办。 */
export const composeType = (v: ViewKey, side: ItemSide = 'all'): CanonicalType =>
  typeForSide(v === 'SITE_ISSUE' || v === 'WORK_TASK' || v === 'WORK_NOTE' ? v : 'WORK_TASK', side).type
