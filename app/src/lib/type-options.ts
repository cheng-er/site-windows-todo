import { TYPE_LABEL, type CanonicalType } from '../types'
import type { IconName } from '../components/icons'

/** 只提供呈现信息；可用类型与顺序由 typesForSide 决定。 */
export const TYPE_OPTION: Record<CanonicalType, { label: string; icon: IconName }> = {
  WORK_TASK: { label: TYPE_LABEL.WORK_TASK, icon: 'check' },
  SITE_ISSUE: { label: TYPE_LABEL.SITE_ISSUE, icon: 'warn' },
  WORK_NOTE: { label: TYPE_LABEL.WORK_NOTE, icon: 'rec' },
}
