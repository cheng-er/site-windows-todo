import type { Db } from '../db.ts'

export interface Occurrence { item_id: string; remind_at_ms: number; remind_updated_at_ms: number }
export interface NotificationTarget { id: string; remind_at_ms: number | null; remind_updated_at_ms: number;
  canonical_status: string; canonical_type?: string; deleted?: boolean; archived?: boolean }
/** P4-2 固定动作边界；P4-3 再将通知按钮接到此策略。 */
export function notificationActionDecision(current: NotificationTarget | null, occurrence: Occurrence): { valid: boolean; message?: string } {
  const valid = !!current && current.id === occurrence.item_id && !current.deleted && !current.archived && current.canonical_status !== 'DONE'
    && current.canonical_type !== 'WORK_NOTE' && current.remind_at_ms === occurrence.remind_at_ms && current.remind_updated_at_ms === occurrence.remind_updated_at_ms
  return valid ? { valid } : { valid, message: '提醒已更新' }
}
export function saveLocalSnooze(db: Db, occurrence: Occurrence, clickMs: number): { saved: boolean; message?: string } {
  return db.tx(() => {
    const row = db.get<{ id: string; canonical_status: string; canonical_type:string; archived: number; remind_at: string | null; remind_updated_at_ms: number }>('SELECT id,canonical_status,canonical_type,archived,remind_at,remind_updated_at_ms FROM items WHERE id=?', occurrence.item_id)
    const decision = notificationActionDecision(row ? { ...row, archived: row.archived === 1,
      remind_at_ms: row.remind_at ? Date.parse(row.remind_at) : null } : null, occurrence)
    if (!decision.valid) return { saved: false, message: decision.message }
    db.run('INSERT INTO sync_local_snooze(item_id,occurrence_ms,remind_version,snoozed_until) VALUES (?,?,?,?) ON CONFLICT(item_id,occurrence_ms) DO UPDATE SET snoozed_until=excluded.snoozed_until,remind_version=excluded.remind_version',
      occurrence.item_id,occurrence.remind_at_ms,occurrence.remind_updated_at_ms,clickMs+3600000)
    return { saved: true }
  })
}
