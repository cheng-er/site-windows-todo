/* 下行导出 —— `sync_outbox` 变成手机能吃的事件信封
 *
 * 「下行」是电脑 → 手机，内容是**事件**：
 * `create` `due` `close` `status` `promote` `remind` `delete`。
 *
 * 线格式照抄金标 `core/test/fixtures/下行-全事件.json`，
 * 三条最容易漏的（`docs/architecture/01-架构-进程分工与传输壳.md` §7.2 也记了）：
 *   1. legacy 投影与 canonical 两套都要发；
 *   2. 每个时间戳都是 ISO 串 ＋ ms 两份；
 *   3. 空值是 `""` 和 `0`，不是 null。
 */

import { createHash } from 'node:crypto'
import type { Db } from '../db.ts'
import type { CanonicalStatus, CanonicalType } from '../types.ts'
import type { ItemRow } from '../service/mapper.ts'
import { identifier, ownCapabilities, readAssertions, type Feature, type Session } from './v2-protocol.ts'
import {
  CANONICAL_TO_LEGACY_STATUS, CANONICAL_TO_LEGACY_TYPE,
  ENVELOPE_SCHEMA_VERSION, PROTOCOL_VERSION, isoOf,
  isValidDeliveryId, type DownlinkEvent, type PeerCapabilities,
} from './protocol.ts'

interface OutboxRow {
  id: number
  at_ms: number
  event: string
  item_id: string
  payload: string
  delivered: number
  event_id: string | null
}

export interface DownlinkEvent_ {
  event: DownlinkEvent | 'domain' | 'my_day'
  event_id?: string
  item_id: string
  payload: Record<string, unknown>
}

export interface DownlinkEnvelope {
  schema_version: string
  protocol_version: string
  capabilities: Record<string, boolean>
  delivery_id?: string
  generated_at: string
  events: DownlinkEvent_[]
  sync_session_id?: string
  features?: Feature[]
  v2_offer?: { offer_id: string; features: Feature[] }
  uplink_receipt?: Record<string, unknown>
}

export interface ExportResult {
  envelope: DownlinkEnvelope
  /** 这次真正进入 events 的 outbox 行号，手机 ACK 后才标 delivered。 */
  rowIds: number[]
  /** 被合并掉的行号，由 engine 在 pending 事务中先结算。 */
  mergedRowIds: number[]
  /** 因为门控发不出去的（对端能力不够） */
  gated: { rowId: number; event: string; why: string }[]
  /** 数据畸形但仍发出去了（如 delete 的 deleted_at_ms 非法，已回退）。 */
  errors: string[]
}

/* ── 事件合并 ────────────────────────────────────────────────────
 * 阶段 2 留下的待解问题：同一条排了多个事件时发几条？
 *
 * 规则（下面每条都有理由，不是随手定的）：
 *
 * 1. **`delete` 一票通吃。** 一条已经删了，前面的 create/due/close 全无意义，
 *    发过去只会让手机先建再删，中间还闪一下。
 * 2. **同种事件只留最后一条。** 连着改三次截止，手机只需要知道最终值。
 *    中间态发过去没有信息量，还多两次写。
 * 3. **`close` 与 `status` 互斥，留最后发生的那个。**
 *    契约禁止「用普通 status 绕过 close 去落终态」，
 *    但反过来「先 close 再撤销成 OPEN」是合法的，那时该发 status。
 * 4. **`create` 保留**，且**排在最前**。它是「完整状态」的 upsert，
 *    手机那边可能还没有这条，其余事件都依赖它先落地。
 *
 * 合并掉的行由 engine 在创建 delivery 的事务中结算，否则它们会永远堆在 outbox 里，
 * 每轮都被重新捞出来又合并掉，看着像「发不出去」。 */
function mergeEvents(rows: OutboxRow[]): { keep: OutboxRow[]; merged: number[] } {
  const byItem = new Map<string, OutboxRow[]>()
  for (const r of rows) {
    const list = byItem.get(r.item_id) ?? []
    list.push(r)
    byItem.set(r.item_id, list)
  }

  const keep: OutboxRow[] = []
  const merged: number[] = []

  for (const list of byItem.values()) {
    const sorted = [...list].sort((a, b) => a.at_ms - b.at_ms || a.id - b.id)

    const del = sorted.filter(r => r.event === 'delete')
    if (del.length) {
      keep.push(del[del.length - 1]!)
      for (const r of sorted) if (r !== del[del.length - 1]) merged.push(r.id)
      continue
    }

    /** 同一「槽位」只留最后一条。close 与 status 共用一个槽位。 */
    const slot = (e: string): string => (e === 'close' || e === 'status') ? 'lifecycle' : e
    const last = new Map<string, OutboxRow>()
    for (const r of sorted) last.set(slot(r.event), r)

    for (const r of sorted) {
      if (last.get(slot(r.event)) === r) keep.push(r)
      else merged.push(r.id)
    }
  }

  /* 批内顺序。手机按数组顺序逐条应用，所以这个顺序是有语义的。
   *
   * `create` 最前：其余事件都依赖它先落地。`delete` 最后，同理。
   *
   * **`due` / `remind` 必须排在 `close` / `status` 之前** —— 手机端的
   * `acceptsRemoteTimeChange()` 判据是「状态不是 DONE 才接受时间改动」。
   * 一旦 `close` 先应用把事项变成 DONE，同批后面的 `due` 就会被拒；
   * 而被拒会让 `skipped > 0`，**整批永远不 ACK**，同步从此卡死。
   *
   * 这不是边角情形：`close`/`status` 共用一个槽位，而 `due` 是独立槽位，
   * 所以两者同批出现是必然；排序原先只按 `at_ms`，于是「先闭环、
   * 再改截止日期」这个界面上做得出来的操作顺序，直接就能把同步卡死。
   *
   * **注意这只挡住了首次投递。** T3 逃生通道换新 `delivery_id` 重放时，
   * 事项在手机上已经是 DONE，`due` 照样会被拒 —— 那一半要手机端配合
   * （「按契约拒绝 ≠ 整批失败」），已排入换 APK 那一批。 */
  keep.sort((a, b) => {
    const rank = (e: string): number =>
      e === 'create' ? 0
        : e === 'promote' ? 1
          : (e === 'due' || e === 'remind' || e === 'domain' || e === 'my_day') ? 2
            : e === 'delete' ? 4
              : 3      // close / status
    return rank(a.event) - rank(b.event) || a.at_ms - b.at_ms || a.id - b.id
  })
  return { keep, merged }
}

/* ── 能力门控 ────────────────────────────────────────────────────
 * 契约 03「仍然门控的」那一段，逐条落地。
 * CR-099 之后**终态 create / close 对任何对端都能发**，原先的闸门已取消。 */
function gateOf(event: string, caps: PeerCapabilities): string | null {
  if (event === 'status' && !caps.canonicalThreeStatuses) {
    return '需要 canonical_three_statuses（status 事件带独立毫秒版本）'
  }
  if (event === 'promote' && !caps.canonicalThreeTypes) {
    return '需要 canonical_three_types（新 ID 的关系语义）'
  }
  if (event === 'delete' && !caps.tombstones) {
    return '需要 tombstones'
  }
  return null
}

/** 可发积压与门控保留分开统计；pending 内的行已在途，不属于两者。只读，不结算任何行。 */
export function countWaitingOutbox(deps: { db:Db; caps:PeerCapabilities; session?:Session; pendingRowIds:number[] }) {
  const pending=new Set(deps.pendingRowIds)
  const rows=deps.db.all<{id:number;event:string;held:number;invalidDate:number}>(`SELECT o.id,o.event,
    EXISTS(SELECT 1 FROM sync_v2_hold WHERE row_id=o.id) AS held,
    COALESCE(i.my_day_outbound_paused,0) AS invalidDate
    FROM sync_outbox o LEFT JOIN items i ON i.id=o.item_id WHERE o.delivered=0`)
  let backlogCount=0,gatedCount=0
  for(const row of rows) {
    if(pending.delete(row.id))continue
    if(row.held || (row.event==='domain'&&!deps.session?.features.includes('domain_v1'))
      || (row.event==='my_day'&&(!deps.session?.features.includes('my_day_date_v1')||row.invalidDate))
      || gateOf(row.event,deps.caps))gatedCount++
    else backlogCount++
  }
  return {backlogCount,gatedCount,backlogTrusted:pending.size===0}
}

export interface ExportDeps {
  db: Db
  nowMs: () => number
  /** 上一次摄取时看到的对端能力。没摄取过就按 legacy 处理。 */
  caps: PeerCapabilities
  /** 一次最多发多少条，防止一次塞一个巨大的文件 */
  limit?: number
  /** 真实模式由 main 注入；未提供时仅用于 core/dry-run 的稳定 hash。 */
  deliveryId?: string
  session?: Session
  localCapabilities?: Record<string, boolean>
  /** 只试跑不铸持久 ID；旧 outbox 行使用稳定的预览标识。 */
  preview?: boolean
}

/**
 * 把待发的 outbox 组装成下行信封。
 *
 * **只读，不改库。** pending 与 merged settlement 由 engine 在 PUT 前的事务中写入——
 * 组装阶段改库会让云盘写失败时无法安全重试。
 */
export function buildDownlink(deps: ExportDeps): ExportResult {
  if (deps.session && (!identifier(deps.session.offerId) || (deps.deliveryId !== undefined && !identifier(deps.deliveryId))))
    throw new Error('v2 会话/delivery 标识必须是 1..128 个 ASCII 可打印字符')
  if (deps.deliveryId !== undefined && !isValidDeliveryId(deps.deliveryId)) {
    throw new Error('delivery_id 必须是 1..128 个字符')
  }
  const rows = deps.db.all<OutboxRow>(
    `SELECT * FROM sync_outbox WHERE delivered = 0
      AND NOT EXISTS (SELECT 1 FROM sync_v2_hold WHERE row_id=sync_outbox.id)
      ${deps.session ? '' : "AND event NOT IN ('domain','my_day')"}
      ORDER BY at_ms, id LIMIT ?`,
    deps.limit ?? 500,
  )

  // 1.1 保留新事件；暂停原批也不参与另一个 delivery 的合并/结算。
  const eligible = rows.filter(r => (deps.session || (r.event !== 'domain' && r.event !== 'my_day'))
    && !deps.db.get('SELECT row_id FROM sync_v2_hold WHERE row_id=?', r.id))
  const { keep, merged } = mergeEvents(eligible)
  const events: DownlinkEvent_[] = []
  const rowIds: number[] = []
  const gated: ExportResult['gated'] = []
  const errors: string[] = []

  for (const r of keep) {
    if (deps.session && ((r.event === 'domain' && !deps.session.features.includes('domain_v1'))
      || (r.event === 'my_day' && !deps.session.features.includes('my_day_date_v1')))) continue
    if (r.event === 'my_day' && deps.db.get<{ my_day_outbound_paused: number }>('SELECT my_day_outbound_paused FROM items WHERE id=?',r.item_id)?.my_day_outbound_paused) {
      gated.push({ rowId:r.id,event:r.event,why:'旧安排日期无效，等待本机修正' }); continue
    }
    const why = gateOf(r.event, deps.caps)
    if (why) { gated.push({ rowId: r.id, event: r.event, why }); continue }

    let payload = buildPayload(deps.db, r, errors)
    if (!payload) {
      /* 行已经不在了（被删了）而事件不是 delete —— 那条 create/due 没有意义。
       * 当成已合并处理，别让它堆在 outbox 里。 */
      merged.push(r.id)
      continue
    }
    if (deps.session && (r.event === 'create' || r.event === 'promote')) {
      const row = deps.db.get<ItemRow>('SELECT * FROM items WHERE id=?', r.item_id)!
      payload = { ...payload, ...newFieldPayload(row, deps.session.features) }
    }
    let wire: DownlinkEvent_ = { event: r.event as DownlinkEvent_['event'], item_id: r.item_id, payload }
    if (deps.session) {
      if (!r.event_id && !deps.preview) throw new Error(`outbox ${r.id} 缺稳定 event_id`)
      wire.event_id = r.event_id ?? `preview-row-${r.id}`
      if (!identifier(wire.event_id)) throw new Error(`outbox ${r.id} 的 v2 event_id 非法`)
      const frozen = deps.db.get<{ content: string }>('SELECT content FROM sync_v2_events WHERE event_id=?', wire.event_id)
      if (frozen) wire = JSON.parse(frozen.content) as DownlinkEvent_
    }
    events.push(wire)
    rowIds.push(r.id)
  }

  const envelopeBase: Omit<DownlinkEnvelope, 'delivery_id'> = {
      schema_version: deps.session ? '2.0' : ENVELOPE_SCHEMA_VERSION,
      protocol_version: deps.session ? '2.0' : PROTOCOL_VERSION,
      ...(deps.session ? { sync_session_id: deps.session.offerId!, features: deps.session.features } : {}),
      capabilities: deps.session ? deps.localCapabilities ?? ownCapabilities() : {
        canonical_three_types: true,
        canonical_three_statuses: true,
        field_presence: true,
        tombstones: true,
        downlink_ack_v1: true,
      },
      generated_at: isoOf(deps.nowMs()),
      events,
  }
  const settlementRowIds = [...rowIds, ...merged]
  const deliveryId = events.length > 0
    ? deps.deliveryId ?? stableDeliveryId(settlementRowIds, events)
    : undefined
  return {
    envelope: deliveryId ? { ...envelopeBase, delivery_id: deliveryId } : envelopeBase,
    rowIds, mergedRowIds: merged, gated, errors,
  }
}

/** Dry-run-stable ID: generated_at and delivery_id are deliberately excluded from the hash. */
function stableDeliveryId(
  settlementRowIds: number[],
  events: DownlinkEvent_[],
): string {
  return createHash('sha256')
    .update(JSON.stringify({ settlementRowIds, events }))
    .digest('hex')
}

/**
 * 造一条事件的 payload。
 *
 * 大部分字段**从 items 行现取**，不从 outbox 的 payload 里读——
 * 阶段 2 定的原则是「outbox payload 只装事后从行里恢复不出来的东西」。
 * 唯一的例外是 `delete`：行已经没了，只能用存下来的。
 */
function buildPayload(db: Db, r: OutboxRow, errors: string[]): Record<string, unknown> | null {
  const stored = safeJson(r.payload)

  if (r.event === 'delete') {
    let ms = num(stored['deleted_at_ms'])
    /* `num()` 把缺失/非有限数静默变成 0。手机 `optionalEpochMillis` 对 ≤0
     * 回退到 `deleted_at` ISO 串，而 `isoOf(0)` 是 1970 那个合法串，
     * 第三级 `generatedAtMillis` 够不着。手机落库 `require(deletedAtMillis > 0)`
     * 抛 → 整批不 ACK → 桌面永久卡死。
     *
     * 回退到 outbox 行自己的 `at_ms`（恒 > 0），不丢事件。
     * 墓碑 LWW 用 MAX(deleted_at_ms, ...)，偏早的时间戳不会覆盖更晚的正确值。
     * 这条要进 errors：数据畸形，本来就该当失败原因报
     * （与 backlogCount 统计口径无权改写失败原因相反）。 */
    if (ms <= 0) {
      ms = r.at_ms
      errors.push(
        `delete 事件 ${r.item_id} 的 deleted_at_ms 非法或缺失，已回退到 outbox.at_ms=${r.at_ms}`,
      )
    }
    return {
      deleted_at: isoOf(ms),
      deleted_at_ms: ms,
      origin: typeof stored['origin'] === 'string' ? stored['origin'] : 'pc',
      last_known_type: stored['last_known_type'] ?? null,
    }
  }

  const row = db.get<ItemRow>('SELECT * FROM items WHERE id = ?', r.item_id)
  if (!row) return null

  switch (r.event) {
    case 'domain':
      return row.domain_asserted ? newFieldPayload(row, ['domain_v1']) : null
    case 'my_day':
      return row.my_day_asserted && !row.my_day_outbound_paused ? newFieldPayload(row, ['my_day_date_v1']) : null
    case 'create':
    case 'promote':
      return fullItemPayload(row)

    case 'due':
      return {
        due_at: isoOfDate(row.due_at),
        due_at_ms: msOfDate(row.due_at),
        due_updated_at: isoOf(row.due_updated_at_ms ?? 0),
        due_updated_at_ms: row.due_updated_at_ms ?? 0,
      }

    case 'remind':
      return {
        remind_at: row.remind_at ?? '',
        remind_at_ms: row.remind_at ? Date.parse(row.remind_at) || null : null,
        remind_updated_at: isoOf(row.remind_updated_at_ms ?? 0),
        remind_updated_at_ms: row.remind_updated_at_ms ?? 0,
      }

    case 'status':
      return {
        status: CANONICAL_TO_LEGACY_STATUS[row.canonical_status as CanonicalStatus],
        canonical_status: row.canonical_status,
        status_updated_at_ms: row.status_updated_at_ms,
      }

    case 'close':
      return {
        closed_at: isoOf(row.closed_at_ms ?? 0),
        closed_at_ms: row.closed_at_ms ?? 0,
        result: row.result ?? '',
        canonical_status: row.canonical_status,
        status_updated_at_ms: row.status_updated_at_ms,
      }

    default:
      return null
  }
}

export function newFieldPayload(row: ItemRow, features: readonly Feature[]): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  if (features.includes('domain_v1') && row.domain_asserted) Object.assign(result, {
    domain: row.domain, domain_updated_at_ms: row.domain_updated_at_ms, domain_updated_by: row.domain_updated_by })
  if (features.includes('my_day_date_v1') && row.my_day_asserted && !row.my_day_outbound_paused) Object.assign(result, {
    my_day_date: row.my_day_date, my_day_updated_at_ms: row.my_day_updated_at_ms, my_day_updated_by: row.my_day_updated_by })
  readAssertions(result,features)
  return result
}

/** `create` / `promote` 带整条完整状态。字段顺序照金标。 */
function fullItemPayload(row: ItemRow): Record<string, unknown> {
  return {
    text: row.text,
    item_type: CANONICAL_TO_LEGACY_TYPE[row.canonical_type as CanonicalType],
    canonical_type: row.canonical_type,
    status: CANONICAL_TO_LEGACY_STATUS[row.canonical_status as CanonicalStatus],
    canonical_status: row.canonical_status,
    category: row.category ?? '',
    photos: safeArr(row.photos),
    rectify_photos: [],
    business_date: row.business_date,
    created_at: isoOf(row.created_at_ms),
    created_by: row.created_by,
    created_at_ms: row.created_at_ms,
    updated_at: isoOf(row.updated_at_ms),
    updated_at_ms: row.updated_at_ms,
    status_updated_at_ms: row.status_updated_at_ms,
    // 空值是 "" 和 0/null，不是 undefined —— 照金标
    due_at: isoOfDate(row.due_at),
    due_at_ms: msOfDate(row.due_at),
    remind_at: row.remind_at ?? '',
    remind_at_ms: row.remind_at ? Date.parse(row.remind_at) || null : null,
    due_updated_at: isoOf(row.due_updated_at_ms ?? 0),
    due_updated_at_ms: row.due_updated_at_ms ?? 0,
    remind_updated_at: isoOf(row.remind_updated_at_ms ?? 0),
    remind_updated_at_ms: row.remind_updated_at_ms ?? 0,
  }
}

/**
 * 库里的 `due_at` 是 `YYYY-MM-DD`，线上是 ISO 日期时间。
 *
 * **几点钟是本阶段定的**：当日 00:00 本地时区。
 * 理由：截止在这个产品里是「业务日」语义（`00` §2.2 按截止分节也是按天），
 * 给它一个具体时刻纯属编造。选 00:00 而不是 23:59 是因为
 * 手机端按 `due_at_ms <= now` 判逾期时，00:00 让「今天到期」当天就算逾期，
 * 与界面上「今天」分组的口径一致。
 *
 * 这条**契约没规定**，是我们定的；两端换 APK 时要一起确认。
 *
 * **这里的 +08:00 是线上锚点（`WIRE_TZ_OFFSET_MIN`），与本机时区无关。**
 * 1.4.5 起业务日跟随本机时区，但截止日仍按「北京午夜」编码下发——手机迁移
 * `MIGRATION_12_13` 按这个锚点存瞬时值，改成本机午夜会让东八区以东差一天。
 */
function isoOfDate(d: string | null): string {
  if (!d) return ''
  /* **三位毫秒**，和 `isoOf` 以及老 C# 版一致。
   * 证据不是猜的：老库里 `due_updated_at` 存的就是
   * `2026-08-21T22:55:20.000+08:00`，毫秒为 0 也带 `.000`
   * （`AppEnvironment.ToIso` 用的是 `yyyy-MM-ddTHH:mm:ss.fffzzz`）。
   * 形态不统一的话，阶段 6 的逐日对拍会把每一条 due 事件都判成不一致。 */
  return `${d}T00:00:00.000+08:00`
}
function msOfDate(d: string | null): number | null {
  if (!d) return null
  const t = Date.parse(`${d}T00:00:00+08:00`)
  return Number.isFinite(t) ? t : null
}

const safeJson = (s: string): Record<string, unknown> => {
  try {
    const v: unknown = JSON.parse(s)
    return v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {}
  } catch { return {} }
}
const safeArr = (s: string | null): unknown[] => {
  try { const v: unknown = JSON.parse(s ?? '[]'); return Array.isArray(v) ? v : [] } catch { return [] }
}
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
