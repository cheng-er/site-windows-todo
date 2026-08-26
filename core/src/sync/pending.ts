import type { Db } from '../db.ts'
import type { DownlinkEnvelope } from './export.ts'
import { isValidDeliveryId } from './protocol.ts'

export const SYNC_PENDING_DOWNLINK_V1 = 'sync_pending_downlink_v1'

export interface PendingDownlink {
  version: 1
  deliveryId: string
  rowIds: number[]
  envelope: DownlinkEnvelope & { delivery_id: string }
  createdAtMs: number
  successfulPuts: number
  lastPutAtMs: number
}

/** Reads the durable delivery record without silently accepting a corrupt marker. */
export function readPendingDownlink(db: Db): PendingDownlink | null {
  const raw = db.get<{ v: string }>('SELECT v FROM meta WHERE k = ?', SYNC_PENDING_DOWNLINK_V1)?.v
  if (raw === undefined) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('sync_pending_downlink_v1 不是合法 JSON')
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('sync_pending_downlink_v1 不是对象')
  }
  const value = parsed as Record<string, unknown>
  const version = value.version
  const deliveryId = value.deliveryId
  const rowIds = value.rowIds
  const envelope = value.envelope
  const createdAtMs = value.createdAtMs
  const successfulPuts = value.successfulPuts
  const lastPutAtMs = value.lastPutAtMs
  if (version !== 1 || typeof deliveryId !== 'string' || !isValidDeliveryId(deliveryId)) {
    throw new Error('sync_pending_downlink_v1 的版本或 deliveryId 无效')
  }
  if (!Array.isArray(rowIds) || rowIds.length === 0 ||
      !rowIds.every(id => typeof id === 'number' && Number.isSafeInteger(id) && id > 0)) {
    throw new Error('sync_pending_downlink_v1 的 rowIds 无效')
  }
  if (envelope === null || typeof envelope !== 'object' || Array.isArray(envelope)) {
    throw new Error('sync_pending_downlink_v1 的 envelope 无效')
  }
  const downlink = envelope as Record<string, unknown>
  if (downlink.delivery_id !== deliveryId || !Array.isArray(downlink.events)) {
    throw new Error('sync_pending_downlink_v1 的 envelope 与 deliveryId 不一致')
  }
  if (typeof createdAtMs !== 'number' || !Number.isFinite(createdAtMs) ||
      typeof successfulPuts !== 'number' || !Number.isSafeInteger(successfulPuts) || successfulPuts < 0 ||
      typeof lastPutAtMs !== 'number' || !Number.isFinite(lastPutAtMs)) {
    throw new Error('sync_pending_downlink_v1 的计数或时间无效')
  }
  return {
    version: 1,
    deliveryId,
    rowIds: [...new Set(rowIds as number[])],
    envelope: downlink as unknown as PendingDownlink['envelope'],
    createdAtMs,
    successfulPuts,
    lastPutAtMs,
  }
}

export function writePendingDownlink(db: Db, pending: PendingDownlink): void {
  db.run(
    'INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v',
    SYNC_PENDING_DOWNLINK_V1,
    JSON.stringify(pending),
  )
}

export function clearPendingDownlink(db: Db): void {
  db.run('DELETE FROM meta WHERE k = ?', SYNC_PENDING_DOWNLINK_V1)
}

/* ── 最近一次已结算的 delivery ─────────────────────────────────
 *
 * 为什么要记这个：**协议要求手机在收到新 delivery 之前，
 * 每一份上行都重复携带最近一次 ACK**（`03-同步协议` §3.2）。
 * 桌面结算完就把 pending 清了，于是下一轮那个重复的 ACK 就"无处可认"，
 * 会被当成「未匹配的 ACK」而把整轮判成 PARTIAL。
 *
 * 实测：ACK 成功那一轮 SUCCESS，**之后每一轮都是 PARTIAL**，
 * 而摘要里看不到任何原因。稳态永远报「部分成功」，
 * 用户几天就会学会无视它 —— 那比不报还糟。
 *
 * 记下最近结算的 id 之后，重复的 ACK 就是可识别的正常现象，静默放过。
 */
export const SYNC_LAST_ACKED_DELIVERY_V1 = 'sync_last_acked_delivery_v1'

export function readLastAckedDeliveryId(db: Db): string | null {
  return db.get<{ v: string }>(
    'SELECT v FROM meta WHERE k = ?', SYNC_LAST_ACKED_DELIVERY_V1)?.v ?? null
}

export function writeLastAckedDeliveryId(db: Db, deliveryId: string): void {
  db.run(
    'INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v',
    SYNC_LAST_ACKED_DELIVERY_V1, deliveryId,
  )
}

/* ── 「现在能不能放弃这个批次」 ─────────────────────────────────
 *
 * 判断抽到 core，不是为了复用 —— 只有一个调用方。是为了**测得到**：
 * 调度器在 main 里，那一层依赖 electron 的 `safeStorage`，`node --test` 加载不了。
 * 一个只有两种拒绝理由的判断，不该因为住错了地方而只能靠读代码来确认。
 */
export type AbandonDecision =
  | { ok: true; pending: PendingDownlink }
  | { ok: false; reason: 'running' | 'none' }

/**
 * @param syncRunning 这一刻有没有同步正在跑。**必须是主进程手上的真值**，
 *   不能用界面拉回去的状态快照 —— 那个快照在二次确认弹窗打开的几十秒里会过期。
 */
export function decideAbandon(
  pending: PendingDownlink | null, syncRunning: boolean,
): AbandonDecision {
  /* 正在跑的时候放弃会被在途的那一轮悄悄撤销：这里删掉 pending，
   * 那一轮 PUT 完照样 `writePendingDownlink`，**把它又写回去**。
   * 表现是「按了放弃，什么也没发生」，而且没有任何提示。 */
  if (syncRunning) return { ok: false, reason: 'running' }
  if (!pending) return { ok: false, reason: 'none' }
  return { ok: true, pending }
}
