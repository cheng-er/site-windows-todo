/** 仅存本机界面偏好；不进事项数据库或同步协议。 */
export interface CheckupPrefs {
  day: string
  dismissed: string[]
  hidden: boolean
}

export function parseCheckupPrefs(raw: unknown): CheckupPrefs | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const value = raw as Record<string, unknown>
  if (typeof value['day'] !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value['day'])
    || !Number.isFinite(Date.parse(value['day']))
    || new Date(value['day']).toISOString().slice(0, 10) !== value['day']
    || typeof value['hidden'] !== 'boolean' || !Array.isArray(value['dismissed'])
    || !value['dismissed'].every(key => typeof key === 'string' && key.length > 0 && key.length <= 200)) return undefined
  return { day: value['day'], hidden: value['hidden'], dismissed: [...new Set(value['dismissed'] as string[])] }
}
