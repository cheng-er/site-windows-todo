/* 上行摄取 —— 手机快照进本地库，字段级 LWW
 *
 * 「上行」是手机 → 电脑，内容是**快照**不是事件：
 * `items`（当前全量）＋ `recent_closed`（闭环权威）＋ `tombstones`（删除）。
 *
 * ## 判据表出自 `02-数据字典（现行）.md`，**逐行照抄，不自己发挥**
 *
 * | 字段 | 版本戳 |
 * | --- | --- |
 * | `text` / `photos` | `updated_at_ms` |
 * | `canonical_status` | `status_updated_at_ms`（内容编辑不得抬升） |
 * | `due_at` | `due_updated_at_ms` |
 * | `remind_at` | `remind_updated_at_ms` |
 * | `canonical_type` | **无 —— 类型不可普通改写** |
 * | `category` / `business_date` | 无 |
 *
 * 「无版本戳」的字段不是「随便覆盖」，见下面各自的处理。
 */

import type { Db } from '../db.ts'
import type { CanonicalStatus, CanonicalType, Item, RepeatRule } from '../types.ts'
import { rowToItem, type ItemRow } from '../service/mapper.ts'
import { advanceDue } from '../domain/item.ts'
import { normalizeReminderInstant } from '../domain/date.ts'
import { checkPhotos } from './photos.ts'
import {
  parseUplink, readCategory, readMs, readPresence, readStatus, readType,
  type PeerCapabilities, type UplinkEnvelope,
} from './protocol.ts'

export interface IngestStats {
  /** 新插入的 */
  inserted: number
  /** 有字段被更新的 */
  updated: number
  /** 读进来但一个字段都没赢的（本地更新） */
  skipped: number
  /**
   * 跳过的原因分布。
   *
   * **一个汇总数字看不出「为什么没应用」**，而排查时唯一想知道的就是这个：
   * 「跳过 51」既可能是「本地更新，LWW 不让」（正常），
   * 也可能是「本地压根没这条」（可能是 id 对不上，那就是大事）。
   * 真连云盘那天为了分辨这两种，翻了半天库。
   */
  skipReasons: Record<string, number>
  /** 单条畸形。**非零则本轮判部分成功（FAILURE），不得报 SUCCESS** */
  malformed: { id: string; reason: string }[]
  /** 应用的墓碑数 */
  tombstoned: number
  /** 登记的对端关系数 */
  counterparts: number
  /** 照片被拒的条数 */
  photoRejects: number
}

export interface IngestDeps {
  db: Db
  /** 由 main 注入。摄取也是写，同样只有 main 铸时间戳。 */
  nowMs: () => number
  /** 业务日。repeat B 推进 due 时要用「较晚的一天」作为基准，见 `applyClose`。 */
  today: () => string
}

const emptyStats = (): IngestStats => ({
  inserted: 0, updated: 0, skipped: 0, skipReasons: {}, malformed: [],
  tombstoned: 0, counterparts: 0, photoRejects: 0,
})

/**
 * 摄取一份上行快照。
 *
 * **整份在一个事务里。** 一半应用一半失败会留下没人能解释的状态——
 * 尤其是 `recent_closed` 剥离与 `items` 应用之间，
 * 断在中间会让一条终态既不在快照里也没闭环。
 *
 * 信封级错误会抛（硬失败）；单条畸形记进 `malformed` 继续，
 * 契约原话「合法兄弟照常解析并应用」。
 */
export function ingestUplink(deps: IngestDeps, raw: unknown): IngestStats {
  const env = parseUplink(raw)          // 信封坏了在这里抛，事务都不开
  const stats = emptyStats()

  deps.db.tx(() => {
    /* ── 1. recent_closed 是闭环权威 ─────────────────────────────
     * 契约原话：「快照里的终态若同时出现在 `recent_closed`，
     * 先剥掉再按闭环应用」。
     *
     * 为什么要剥：同一条会在 items 里带一次 DONE、在 recent_closed 里再带一次。
     * 不剥的话按 items 应用完再按闭环应用一遍，
     * `closed_at` 之类的字段会以 items 里那份（可能更旧）为准。 */
    const closedIds = new Set<string>()
    for (const rc of env.recentClosed) {
      const id = readId(rc)
      if (id) closedIds.add(id)
    }

    // ── 2. items ──
    for (const it of env.items) {
      const id = readId(it)
      if (!id) { stats.malformed.push({ id: '(无 id)', reason: '缺 id' }); continue }
      const terminal = closedIds.has(id)
      applyItem(deps, env.caps, it, stats, { skipStatus: terminal })
    }

    // ── 3. recent_closed（闭环权威，后应用）──
    for (const rc of env.recentClosed) {
      const id = readId(rc)
      if (!id) { stats.malformed.push({ id: '(无 id)', reason: 'recent_closed 缺 id' }); continue }
      applyClose(deps, rc, id, stats)
    }

    // ── 4. tombstones ──
    for (const t of env.tombstones) {
      if (!env.caps.tombstones) break        // 没这个能力位就不该有墓碑
      const id = readId(t)
      if (!id) { stats.malformed.push({ id: '(无 id)', reason: '墓碑缺 id' }); continue }
      applyTombstone(deps, t, id, stats)
    }
  })

  return stats
}

/** 记一次跳过，连原因。**别只加计数**——理由才是排查时要的东西。 */
function skip(stats: IngestStats, why: string): void {
  stats.skipped++
  stats.skipReasons[why] = (stats.skipReasons[why] ?? 0) + 1
}

const readId = (o: Record<string, unknown>): string | null => {
  const v = o['id'] ?? o['item_id']
  return typeof v === 'string' && v ? v : null
}

function normalizeIncomingReminder(
  raw: Record<string, unknown>, id: string, stats: IngestStats,
): Record<string, unknown> | null {
  if (!Object.hasOwn(raw, 'remind_at')) return raw
  const value = raw['remind_at']
  if (value === null || value === '') return raw
  if (typeof value !== 'string') {
    stats.malformed.push({ id, reason: 'remind_at 不是字符串或 null' })
    return null
  }
  try {
    return { ...raw, remind_at: normalizeReminderInstant(value) }
  } catch {
    stats.malformed.push({ id, reason: 'remind_at 不是合法的业务时刻' })
    return null
  }
}

/* ── 单条 item 的应用 ────────────────────────────────────────── */

function applyItem(
  deps: IngestDeps, caps: PeerCapabilities, raw: Record<string, unknown>,
  stats: IngestStats, opts: { skipStatus: boolean },
): void {
  const id = readId(raw)!
  const type = readType(raw)
  if (!type) { stats.malformed.push({ id, reason: '类型给不出合法值' }); return }

  const status = readStatus(raw)
  if (!status) { stats.malformed.push({ id, reason: '状态给不出合法值' }); return }

  const businessDate = typeof raw['business_date'] === 'string' ? raw['business_date'] : ''
  if (!businessDate) { stats.malformed.push({ id, reason: '缺 business_date' }); return }
  const normalizedRaw = normalizeIncomingReminder(raw, id, stats)
  if (normalizedRaw === null) return

  const text = typeof raw['text'] === 'string' ? raw['text'] : ''
  const updatedAtMs = readMs(raw, 'updated_at_ms')
  const statusMs = readMs(raw, 'status_updated_at_ms')

  const photos = checkPhotos(raw['photos'], businessDate, id)
  stats.photoRejects += photos.rejected.length
  for (const r of photos.rejected) {
    stats.malformed.push({ id, reason: `照片非法：${r.reason}` })
  }

  const row = deps.db.get<ItemRow>('SELECT * FROM items WHERE id = ?', id)

  /* 墓碑优先：已经删掉的不该被上行复活。
   * 手机若还在发这条，说明它那边没收到 delete 事件——那是发送侧的事。 */
  const tomb = deps.db.get<{ n: number }>(
    'SELECT COUNT(*) AS n FROM mobile_tombstones WHERE item_id = ?', id)!.n
  if (!row && tomb > 0) { skip(stats, '已删除：本地有墓碑'); return }

  upsertCounterpart(deps, id, stats)

  if (!row) {
    /* ── 新条目：整条按线上给的插入 ──
     * 没有本地值可比，LWW 无从谈起。 */
    deps.db.run(
      `INSERT INTO items (
         id, canonical_type, canonical_status, text, business_date, created_by,
         created_at_ms, updated_at_ms, status_updated_at_ms,
         due_at, due_updated_at_ms, remind_at, remind_updated_at_ms,
         photos, category, result, closed_at_ms, closed_by, tags, next_steps
       ) VALUES (?,?,?,?,?, 'sj', ?,?,?, ?,?,?,?, ?,?,?,?,?, '[]', '[]')`,
      id, type, status, text, businessDate,
      readMs(raw, 'created_at_ms') || deps.nowMs(),
      updatedAtMs || deps.nowMs(),
      statusMs || deps.nowMs(),
      dueOrNull(raw['due_at']), readMs(raw, 'due_updated_at_ms') || null,
      strOrNull(normalizedRaw['remind_at']), readMs(normalizedRaw, 'remind_updated_at_ms') || null,
      JSON.stringify(photos.ok),
      type === 'SITE_ISSUE' ? (readCategory(raw) ?? '安全') : null,
      strOrNull(raw['result']), readMs(raw, 'closed_at_ms') || null,
      raw['closed_at'] ? 'sj' : null,
    )
    stats.inserted++
    return
  }

  // ── 已有条目：逐字段 LWW ──
  const local = rowToItem(row)
  const sets: string[] = []
  const args: (string | number | null)[] = []
  const set = (col: string, v: string | number | null): void => { sets.push(`${col} = ?`); args.push(v) }

  /* text：判据是 updated_at_ms，**严格大于**。 */
  if (updatedAtMs > local.updatedAtMs) {
    if (text !== local.text) set('text', text)
    set('updated_at_ms', updatedAtMs)
  }

  /* photos 是 presence ＋ LWW：**数组在场是断言，缺键不是清空**（契约原文）。
   * 所以只有 raw 里真有 photos 键时才动它。
   *
   * **判据是 `>=` 而不是 `>`，和 text 不一样。** 这不是放水，是因为写者只有一个。
   *
   * 手机保存记录的那一刻照片还在上传队列里，那一轮上行的
   * `remotePhotoPaths()` 只挑 `uploadState == DONE` 且有 `remotePath` 的，
   * 返回空 → **payload 里连 `photos` 键都没有**。照片传完之后手机
   * `onAttachmentCompleted → markDirty()` 重发，这次带上了 `photos`，
   * 但 `updated_at_ms` **还是原来那个**——`markDirty` 只碰脏标记，
   * 不动 `updatedAtMillis`。严格大于的话 `T > T` 为假，整块跳过，
   * **这条记录的照片就永远进不来了**，而且没有任何报错。
   *
   * 电脑默认每 2 分钟拉一轮，一张工地照片传到 123 云盘要更久，
   * 所以电脑几乎总是先赢。实际表现就是「今天更新的记录没有图片」。
   *
   * 放宽到 `>=` 是安全的：**`photos` 全仓只有这一个写者**——电脑端只能看和导出，
   * 新建事项恒为 `[]`（`domain/item.ts`），没有任何 patch 路径能改它。
   * 同一时间戳下手机送来的照片断言不是冲突，是补发。更早的戳照样拒。
   *
   * 上行是全量快照（开放的 ＋ 90 天内闭环的），所以**已经卡住的记录
   * 不需要人工干预，下一轮就会补上**。 */
  if (updatedAtMs >= local.updatedAtMs
      && 'photos' in raw && Array.isArray(raw['photos'])) {
    const next = JSON.stringify(photos.ok)
    /* 值没变就别写——否则每一轮都会白白 UPDATE 一次。 */
    if (next !== JSON.stringify(local.photos)) set('photos', next)
  }

  /* canonical_status：判据是 status_updated_at_ms，**独立于 updated_at_ms**。
   * skipStatus = 这条同时出现在 recent_closed 里，状态交给闭环那步处理。 */
  if (!opts.skipStatus && statusMs > local.statusUpdatedAtMs) {
    if (status !== local.status) set('canonical_status', status)
    set('status_updated_at_ms', statusMs)
    if (status !== 'DONE') {
      set('result', null)
      set('closed_at_ms', null)
      set('closed_by', null)
    }
  }

  /* due / remind：各自的版本戳 ＋ presence */
  applyPresenceField(raw, caps, 'due_at', 'due_updated_at_ms',
    local.dueAt, local.dueUpdatedAtMs ?? 0, set)
  applyPresenceField(normalizedRaw, caps, 'remind_at', 'remind_updated_at_ms',
    local.remindAt, local.remindUpdatedAtMs ?? 0, set)

  /* canonical_type：**无版本戳 —— 类型不可普通改写**（数据字典原话）。
   * 契约 03 另有一句：「普通 snapshot 不得改 `canonical_type`；
   * 升格必须用新 WORK_TASK id + promoted_to/promoted_from 互指」。
   * 所以这里一个字都不动，只在类型不一致时记一笔——
   * 那说明对端行为不符契约，值得知道，但不该按它改。 */
  if (type !== local.type) {
    stats.malformed.push({ id, reason: `对端试图把类型从 ${local.type} 改成 ${type}（普通快照不得改类型）` })
  }

  /* category：无版本戳。它是 SITE_ISSUE 的必填字段，
   * 手机端是采集端，它给的分类比本地新——但没有戳可比，
   * 所以只在**本地为空**时补上，不覆盖本地已有的选择。 */
  if (type === 'SITE_ISSUE' && !local.category) {
    const c = readCategory(raw)
    if (c) set('category', c)
  }

  if (sets.length === 0) { skip(stats, '本地更新：LWW 不让改'); return }
  args.push(id)
  deps.db.run(`UPDATE items SET ${sets.join(', ')} WHERE id = ?`, ...args)
  stats.updated++
}

/** due / remind 两个 presence 字段的共同逻辑 */
function applyPresenceField(
  raw: Record<string, unknown>, caps: PeerCapabilities,
  key: 'due_at' | 'remind_at', stampKey: 'due_updated_at_ms' | 'remind_updated_at_ms',
  localValue: string | undefined, localStamp: number,
  set: (col: string, v: string | number | null) => void,
): void {
  const p = readPresence(raw, key, caps)
  if (p.kind === 'absent') return
  const stamp = readMs(raw, stampKey)
  if (stamp <= localStamp) return          // 输了，不动
  if (p.kind === 'clear') {
    if (localValue !== undefined) set(key, null)
    set(stampKey, stamp)
    return
  }
  // due_at 要归一成 YYYY-MM-DD；remind_at 在进入本函数前已统一为 UTC ISO。
  const value = key === 'due_at' ? toDateKey(p.value) : p.value
  if (value !== localValue) set(key, value)
  set(stampKey, stamp)
}

/* ── 闭环 ────────────────────────────────────────────────────── */

function applyClose(
  deps: IngestDeps, raw: Record<string, unknown>, id: string, stats: IngestStats,
): void {
  const row = deps.db.get<ItemRow>('SELECT * FROM items WHERE id = ?', id)
  // 快照里没有这条，闭环无处可落
  if (!row) { skip(stats, '闭环无处可落：本地没有这条'); return }

  const statusMs = readMs(raw, 'status_updated_at_ms') || readMs(raw, 'closed_at_ms')
  if (statusMs <= row.status_updated_at_ms) { skip(stats, '闭环已应用过'); return }

  /* ── repeat B（`00-总体规划` §四「手机看得到结果、看不到规则」）───────
   * 手机不知道 repeat 规则，发过来的是一个 close。
   * 我们不真闭环，解释为「完成一次」→ 推进 due ＋ 回 OPEN。
   * 同时下发 status + due 两条事件让手机翻回来（`00` §四原话，
   * 也是 `01-架构` §3.4 复核批注定的语义）。
   *
   * 只对 WORK_TASK 生效——SITE_ISSUE / WORK_NOTE 有 repeat_rule 是非法数据，
   * 按普通闭环处理。 */
  if (row.canonical_type === 'WORK_TASK' && row.repeat_rule) {
    const rule = parseRepeatRule(row.repeat_rule)
    if (rule) {
      applyRepeatAdvance(deps, row, rule, statusMs, stats)
      return
    }
    // rule 解析失败：数据坏了，落到普通闭环（不 malformed——那是信封级判据；
    // 单条坏数据不该把整轮判 PARTIAL）
  }

  deps.db.run(
    `UPDATE items SET canonical_status = 'DONE', status_updated_at_ms = ?,
       result = COALESCE(?, result), closed_at_ms = ?, closed_by = 'sj' WHERE id = ?`,
    statusMs, strOrNull(raw['result']), readMs(raw, 'closed_at_ms') || statusMs, id,
  )
  stats.updated++
}

function parseRepeatRule(json: string): RepeatRule | null {
  try {
    const v = JSON.parse(json) as unknown
    if (!v || typeof v !== 'object' || !('kind' in v)) return null
    const kind = (v as { kind: unknown }).kind
    if (kind === 'daily' || kind === 'weekly' || kind === 'monthly' || kind === 'yearly') {
      return { kind }
    }
    if (kind === 'custom') {
      const n = (v as { everyDays?: unknown }).everyDays
      if (typeof n === 'number' && n >= 1) return { kind: 'custom', everyDays: n }
    }
    return null
  } catch { return null }
}

function applyRepeatAdvance(
  deps: IngestDeps, row: ItemRow, rule: RepeatRule, peerStatusMs: number, stats: IngestStats,
): void {
  const now = deps.nowMs()
  const nextDue = advanceDue(row.due_at ?? undefined, rule, deps.today())

  /* 版本戳：抬到严格大于对端戳，保证下次上行 LWW 赢。
   * 用 max(对端+1, now) 是为了时钟倒退时也能保序——同 domain/item.ts 的 stamp()。 */
  const statusStamp = Math.max(peerStatusMs + 1, now)
  const dueStamp = Math.max((row.due_updated_at_ms ?? 0) + 1, statusStamp)

  deps.db.run(
    `UPDATE items SET
        canonical_status = 'OPEN',
        status_updated_at_ms = ?,
        due_at = ?,
        due_updated_at_ms = ?,
        result = NULL, closed_at_ms = NULL, closed_by = NULL,
        updated_at_ms = ?
     WHERE id = ?`,
    statusStamp, nextDue, dueStamp, now, row.id,
  )

  /* 两条 outbox 事件缺一不可：
   * - `status`：告诉手机回 OPEN（光发 due 手机上仍是 DONE，看不到重复推进）
   * - `due`：告诉手机新的截止日期
   * 顺序由 export.ts 的合并规则和 at_ms 决定，同一轮下行两条都会发到手机。 */
  deps.db.run(
    'INSERT INTO sync_outbox (at_ms, event, item_id, payload, delivered) VALUES (?, ?, ?, ?, 0)',
    now, 'status', row.id,
    JSON.stringify({ canonical_status: 'OPEN', status_updated_at_ms: statusStamp }),
  )
  deps.db.run(
    'INSERT INTO sync_outbox (at_ms, event, item_id, payload, delivered) VALUES (?, ?, ?, ?, 0)',
    now, 'due', row.id,
    JSON.stringify({ due_at: nextDue, due_updated_at_ms: dueStamp }),
  )

  stats.updated++
}

/* ── 墓碑 ────────────────────────────────────────────────────── */

function applyTombstone(
  deps: IngestDeps, raw: Record<string, unknown>, id: string, stats: IngestStats,
): void {
  const deletedMs = readMs(raw, 'deleted_at_ms')
  if (!deletedMs) { stats.malformed.push({ id, reason: '墓碑缺 deleted_at_ms' }); return }

  const lastType = typeof raw['last_known_type'] === 'string' ? raw['last_known_type'] : null
  const origin = typeof raw['origin'] === 'string' ? raw['origin'] : 'mobile'

  /* 墓碑先写、再删行。顺序反了的话，中途失败会留下
   * 「行没了但没有墓碑」——那条会在下次上行时被重新插回来。 */
  deps.db.run(
    `INSERT INTO mobile_tombstones (item_id, local_item_id, deleted_at_ms, origin, last_known_type)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(item_id) DO UPDATE SET deleted_at_ms = MAX(deleted_at_ms, excluded.deleted_at_ms)`,
    id, id, deletedMs, origin, lastType,
  )
  const r = deps.db.run('DELETE FROM items WHERE id = ?', id)
  if (Number(r.changes) > 0) stats.tombstoned++
}

/* ── 对端关系 ────────────────────────────────────────────────── */

/**
 * 登记「这条本地记录对应手机上的哪一条」。
 *
 * 契约把它单列一行是有原因的：**它要撑过 outbox 的 30 日修剪**。
 * outbox 修剪之后，没有这张表就再也不知道某条本地记录在手机上的 id，
 * 后续的删除、闭环都会找不到对象。
 */
function upsertCounterpart(deps: IngestDeps, mobileId: string, stats: IngestStats): void {
  deps.db.run(
    `INSERT INTO mobile_counterparts (local_item_id, mobile_item_id, observed_at_ms, source)
     VALUES (?, ?, ?, 'uplink')
     ON CONFLICT(local_item_id) DO UPDATE SET observed_at_ms = excluded.observed_at_ms`,
    mobileId, mobileId, deps.nowMs(),
  )
  stats.counterparts++
}

const strOrNull = (v: unknown): string | null =>
  typeof v === 'string' && v !== '' ? v : null

/**
 * 线上的 `due_at` 是 ISO 日期时间，**库里那列的口径是 `YYYY-MM-DD`**
 * （`core/schema/001-init.sql` 写明）。原样存进去会让往返把格式弄坏。
 *
 * 这个 bug 是端到端往返测出来的，**单向测试永远发现不了**：
 * 导出那边做了 日期 → ISO 的转换，摄取这边没做反向，
 * 各自看都对，合起来才错。金标的上行 fixture 里 `due_at` 只有空串，
 * 也覆盖不到。
 *
 * `remind_at` 不走这个——schema 里那列本来就是 ISO8601。
 */
const dueOrNull = (v: unknown): string | null => {
  const s = strOrNull(v)
  return s === null ? null : toDateKey(s)
}

function toDateKey(v: string): string {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(v)
  return m ? m[1]! : v
}

export type { UplinkEnvelope, Item, CanonicalStatus, CanonicalType }
