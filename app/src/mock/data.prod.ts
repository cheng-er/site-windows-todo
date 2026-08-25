/* 生产构建时替换掉假数据（见 vite.config.ts 的 alias）。
 * 只保留类型与常量的形状，数组是空的——它们不该进正式包。 */

import type { Item } from '../types'

export type Scenario = 'normal' | 'empty' | 'many' | 'longtext' | 'manyphotos'
export const SCENARIO_LABEL: Record<Scenario, string> = {
  normal: '', empty: '', many: '', longtext: '', manyphotos: '',
}
export const PHOTO_TINTS: string[] = ['#e5e7eb']
export function seed(): Item[] { return [] }
