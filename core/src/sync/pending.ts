import type { Db } from '../db.ts'
import type { DownlinkEnvelope } from './export.ts'
import { isValidDeliveryId } from './protocol.ts'
import { identifier, object } from './v2-protocol.ts'

export const SYNC_PENDING_DOWNLINK_V1 = 'sync_pending_downlink_v1'

export interface PendingDownlink {
  version: 1 | 2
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
  if ((version !== 1 && version !== 2) || typeof deliveryId !== 'string' || !isValidDeliveryId(deliveryId)) {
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
  if (version === 2 && (downlink.schema_version !== '2.0' || downlink.protocol_version !== '2.0'
    || !identifier(deliveryId) || !identifier(downlink.sync_session_id)
    || !Array.isArray(downlink.features) || downlink.events.length !== rowIds.length
    || !downlink.events.every(e => object(e) && identifier(e.event_id))))
    throw new Error('持久 v2 pending 的 schema、会话或事件身份损坏')
  if (typeof createdAtMs !== 'number' || !Number.isFinite(createdAtMs) ||
      typeof successfulPuts !== 'number' || !Number.isSafeInteger(successfulPuts) || successfulPuts < 0 ||
      typeof lastPutAtMs !== 'number' || !Number.isFinite(lastPutAtMs)) {
    throw new Error('sync_pending_downlink_v1 的计数或时间无效')
  }
  return {
    version,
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

/* ── 已了结的 delivery_id 小环 ─────────────────────────────────
 *
 * 为什么要记：**协议要求手机在收到新 delivery 之前，
 * 每一份上行都重复携带最近一次 ACK**（`03-同步协议` §3.2）。
 * 桌面结算完就把 pending 清了，于是下一轮那个重复的 ACK 就"无处可认"，
 * 会被当成「未匹配的 ACK」而把整轮判成 PARTIAL。
 *
 * 单槽位不够。两种残余会把同一类噪声换个触发条件再报一遍：
 *   1. T3 放弃 D1 之后手机补上对 D1 的 ACK（它其实应用过）；
 *   2. 连续结算 D1、D2 之后云盘返回一份还带着 acked=D1 的陈旧上行。
 * 所以记最近 N=8 个「已了结」的 id：结算成功的，和被 T3 放弃的。
 * 命中环 → 静默放过：不报 PARTIAL、不改任何库、不推诊断。
 *
 * **读失败的处置和 pending 相反。** pending 损坏必须抛——那是正确性数据，
 * 猜一个会把不该标 delivered 的行标掉。这个环是**降噪**数据：丢了最多
 * 多报几轮 PARTIAL，不该有权让同步停下来。所以读不出来当空环，不许抛。
 * 后来人不要照着 pending 的样子改成抛错。
 */
export const SYNC_LAST_ACKED_DELIVERY_V1 = 'sync_last_acked_delivery_v1'
export const CLOSED_DELIVERY_RING_SIZE = 8

export function readClosedDeliveryIds(db: Db): string[] {
  let raw: string | undefined
  try {
    raw = db.get<{ v: string }>('SELECT v FROM meta WHERE k = ?', SYNC_LAST_ACKED_DELIVERY_V1)?.v
  } catch {
    return []
  }
  if (raw === undefined) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed === 'string' && isValidDeliveryId(parsed)) return [parsed]
    if (Array.isArray(parsed)) {
      return parsed
        .filter((x): x is string => typeof x === 'string' && isValidDeliveryId(x))
        .slice(-CLOSED_DELIVERY_RING_SIZE)
    }
    return []
  } catch {
    /* 老的单槽位：v 就是 delivery_id 本身，不是 JSON。 */
    return isValidDeliveryId(raw) ? [raw] : []
  }
}

export function rememberClosedDeliveryId(db: Db, deliveryId: string): void {
  if (!isValidDeliveryId(deliveryId)) return
  const ids = readClosedDeliveryIds(db).filter(id => id !== deliveryId)
  ids.push(deliveryId)
  const kept = ids.slice(-CLOSED_DELIVERY_RING_SIZE)
  db.run(
    'INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v',
    SYNC_LAST_ACKED_DELIVERY_V1,
    JSON.stringify(kept),
  )
}

/**
 * T3 逃生通道的库侧动作：清 pending ＋ 把被放弃的 id 记进已了结环。
 * **必须同一事务**——理由和结算路径 `engine.ts` 里那条一样：
 * 分开写的话，中间崩一次会留下「pending 没了、也不记得了结过谁」，
 * 而那正好是重复 ACK 会被误判成异常的状态。
 */
export function abandonPendingInTx(db: Db, deliveryId: string): void {
  db.tx(() => {
    clearPendingDownlink(db)
    rememberClosedDeliveryId(db, deliveryId)
  })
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
