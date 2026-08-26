/* 自检探针痕迹清理
 *
 * 从 main 搬进来，不是为了复用——只有一个调用方。是为了**测得到**：
 * main 依赖 electron，`node --test` 加载不了。这和把 `decideAbandon`
 * 抽进 core 是同一个理由。
 *
 * 全仓唯一会删 `sync_outbox` 行的地方。pending 指向的正是这些行 id，
 * 所以有待确认批次时**一行都不删**——这道门与 `app.isPackaged`、
 * 与写闸都无关。那两道门互不相关，`SELFTEST=1` 能拆掉其中一道。
 */

import type { Db } from '../db.ts'
import { readPendingDownlink } from './pending.ts'

export interface ProbeWaterMark {
  outbox: number
  timeline: number
  edit: number
}

export interface ProbeCleanupResult {
  cleaned: boolean
  skippedPending: boolean
}

/**
 * 清掉自检探针留下的痕迹。
 *
 * **只删「水位之上、且属于这一条」的行**——两个条件缺一不可：
 * 光按 item 会误删用户在这几百毫秒里的真实操作，
 * 光按水位会误删同期别的条目的写入。
 *
 * 状态那一半探针自己还原了；这里补的是它看不见的三张表。
 */
export function cleanProbeTraces(
  db: Db, itemId: string, mark: ProbeWaterMark | null,
): ProbeCleanupResult {
  if (!mark) return { cleaned: false, skippedPending: false }
  let pending = null
  try {
    pending = readPendingDownlink(db)
  } catch (e) {
    /* pending 损坏由同步引擎硬失败处理。这里读失败就当有 pending，
     * 宁可留下探针痕迹，也不去碰可能被 pending 指着的 outbox 行。 */
    console.warn(`  自检痕迹未清：读待确认批次失败（${itemId}）：${msg(e)}`)
    return { cleaned: false, skippedPending: true }
  }
  if (pending !== null) {
    console.warn(`  自检痕迹未清：有待确认批次，不能删 sync_outbox（${itemId}）`)
    return { cleaned: false, skippedPending: true }
  }
  try {
    db.tx(() => {
      db.run('DELETE FROM sync_outbox WHERE id > ? AND item_id = ?', mark.outbox, itemId)
      db.run('DELETE FROM timeline   WHERE id > ? AND item_id = ?', mark.timeline, itemId)
      db.run('DELETE FROM edit_log   WHERE id > ? AND item_id = ?', mark.edit, itemId)
    })
    return { cleaned: true, skippedPending: false }
  } catch (e) {
    /* 清不掉不该让启动失败，但**必须出声**——
     * 悄悄留下痕迹正是这个 bug 当初能藏三个月的原因。 */
    console.warn(`  自检痕迹没清干净（${itemId}）：${msg(e)}`)
    return { cleaned: false, skippedPending: false }
  }
}

const msg = (e: unknown): string => (e instanceof Error ? e.message : String(e))
