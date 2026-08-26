/* 提醒调度 —— 纯逻辑，不碰通知 API
 *
 * `00-总体规划` §2.3：到期弹 Windows 系统通知，**无按钮**，点通知打开应用并定位到该条。
 *
 * 这里只回答一个问题：**此刻该为哪几条弹通知。**
 * 真去弹（`new Notification(...)`）是 main 的事——那是 Electron API，
 * 放进 core 会破坏「core 脱得开 Electron」那条边界。
 * 分开还有一个好处：**「该不该弹」这件事能被测试摆开验**，
 * 而通知本身只能靠肉眼看。
 *
 * 触发账本 `reminder_fired` 不同步（`00` §四）——各端各记。
 * 手机上弹过不代表电脑上不该弹，反过来也一样。
 */

import type { Db } from './db.ts'
import { parseReminderInstant } from './domain/date.ts'

export interface DueReminder {
  itemId: string
  text: string
  /** 原样的 remind_at，用来写触发账本 */
  remindAt: string
}

/**
 * 找出此刻该弹的提醒。
 *
 * 三条规则，每条都有对应的失败模式：
 *
 * 1. **已闭环的不弹。** 事情做完了还提醒是纯骚扰。
 * 2. **弹过的不再弹**（查 `reminder_fired`）。不查的话每个轮询周期弹一次，
 *    一分钟一个通知，用户会直接把通知权限关掉。
 * 3. **过期太久的不补弹。** 应用关了三天再打开，不该一次涌出几十条。
 *    只补最近 `graceMs` 内的——默认一天。
 */
export function findDueReminders(
  db: Db,
  nowIso: string,
  opts: { graceMs?: number; nowMs?: number; onInvalid?: (itemId: string, raw: string) => void } = {},
): DueReminder[] {
  const nowMs = opts.nowMs ?? parseReminderInstant(nowIso)
  if (nowMs === null || !Number.isFinite(nowMs)) return []
  const grace = opts.graceMs ?? 24 * 3600 * 1000
  const floorMs = nowMs - grace

  return db.all<{ id: string; text: string; remind_at: string }>(
    `SELECT i.id, i.text, i.remind_at
       FROM items i
      WHERE i.remind_at IS NOT NULL
        AND i.remind_at <> ''
        AND i.canonical_status <> 'DONE'
        AND NOT EXISTS (
              SELECT 1 FROM reminder_fired f
               WHERE f.item_id = i.id AND f.remind_at = i.remind_at)
      ORDER BY i.id`,
  ).flatMap(r => {
    const remindMs = parseReminderInstant(r.remind_at)
    if (remindMs === null) {
      opts.onInvalid?.(r.id, r.remind_at)
      return []
    }
    return remindMs >= floorMs && remindMs <= nowMs
      ? [{ itemId: r.id, text: r.text, remindAt: r.remind_at, remindMs }]
      : []
  }).sort((a, b) => a.remindMs - b.remindMs)
    .map(({ itemId, text, remindAt }) => ({ itemId, text, remindAt }))
}

/**
 * 记下「这条弹过了」。
 *
 * 主键是 `(item_id, remind_at)` 而不是只有 `item_id`——
 * **改了提醒时间就该重新弹**。只按 item_id 记的话，
 * 用户把提醒从今天改到明天，明天那次会被当成「弹过了」而静默跳过。
 */
export function markFired(db: Db, r: DueReminder, firedMs: number): void {
  db.run(
    `INSERT INTO reminder_fired (item_id, remind_at, fired_ms) VALUES (?, ?, ?)
     ON CONFLICT(item_id, remind_at) DO NOTHING`,
    r.itemId, r.remindAt, firedMs,
  )
}

/** 清理很久以前的触发记录，别让账本无限长。 */
export function pruneFired(db: Db, beforeMs: number): void {
  db.run('DELETE FROM reminder_fired WHERE fired_ms < ?', beforeMs)
}
