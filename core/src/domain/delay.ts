/** 界面与本机接口共用延期判定和可选原因。 */
export const DELAY_REASONS = ['等材料', '等别人回复', '天气', '图纸变更', '插了急事', '其他'] as const

/** 原来有截止日，往后改或清空即构成延期。 */
export function isDelayDue(item: { dueAt?: string }, due: string | null | undefined): boolean {
  return !!item.dueAt && (due === null || due === undefined || due > item.dueAt)
}
