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
