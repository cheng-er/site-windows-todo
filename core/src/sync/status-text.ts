/** resolved FAILURE 也可能携带内部原文。界面与托盘共用固定中文出口。 */
export function syncStatusText(status: { lastOutcome: string; lastSummary: string } | null | undefined): string {
  if (!status) return ''
  if (status.lastOutcome === 'FAILURE') return '同步没有完成，请重试。'
  return status.lastSummary
}
