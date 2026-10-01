import type { CanonicalType, ItemDomain } from '../types.ts'

export type ItemSide = ItemDomain | 'all'

const ALL_TYPES: readonly CanonicalType[] = Object.freeze(['WORK_TASK', 'SITE_ISSUE', 'WORK_NOTE'])
const DAILY_TYPES: readonly CanonicalType[] = Object.freeze(['WORK_TASK', 'WORK_NOTE'])
const DAILY_ISSUE_HINT = '日常一边不记问题，要记问题请切到工程'

/** 各入口共用的类型顺序；快捷键按全部类型的位置编号，不随隐藏项移动。 */
export function typesForSide(side: ItemSide): readonly CanonicalType[] {
  return side === 'daily' ? DAILY_TYPES : ALL_TYPES
}

/** 只派生当前生效的筛选，不改原条件；交集为空表示不按类型筛选。 */
export function effectiveTypesForSide(selected: readonly CanonicalType[] | undefined, side: ItemSide): CanonicalType[] | undefined {
  const allowed = typesForSide(side)
  const effective = selected?.filter(type => allowed.includes(type))
  return effective?.length ? effective : undefined
}

/** 旧草稿或识别结果含有当前一边不支持的类型时，归为待办并说明原因。 */
export function typeForSide(type: CanonicalType, side: ItemSide): { type: CanonicalType; typeHint?: string } {
  return typesForSide(side).includes(type) ? { type } : { type: 'WORK_TASK', typeHint: DAILY_ISSUE_HINT }
}
