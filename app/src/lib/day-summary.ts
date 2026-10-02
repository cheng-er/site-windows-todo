/** 早上汇总和我的一天共用措辞；计数和提醒范围由各入口提供。 */
export function daySummaryParts(dueTodayCount: number, overdueCount: number, remindTimes: readonly string[]) {
  const deadlines = [dueTodayCount > 0 ? `${dueTodayCount} 件今天截止` : '', overdueCount > 0 ? `${overdueCount} 件已逾期` : ''].filter(Boolean).join('、')
  const reminders = remindTimes.length ? `${remindTimes.join('、')} 有提醒` : ''
  return { deadlines, reminders, text: [deadlines, reminders].filter(Boolean).join('；') || '今天没有到期和定时提醒的事' }
}
