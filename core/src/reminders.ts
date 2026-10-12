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
import type { MissedReminder, MorningCarried, MorningSummary, CardItemView } from './reminder-card.ts'
/* 卡片视图契约放在 reminder-card.ts——那是渲染层的叶子（不碰 db），
 * 卡片窗从那里拿类型，这里转发给 main 侧。 */
export type { MissedReminder, MorningCarried, MorningSummary, CardItemView, ReminderCardView } from './reminder-card.ts'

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
  }).toSorted((a, b) => a.remindMs - b.remindMs)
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

/* ══════════════════════════════════════════════════════════════════
 * 批次 6：提醒卡片调度 —— 全部账本都在 `meta` 键值里，本机、不同步。
 *
 * 为什么是 meta 而不是新表：
 *   任务单 §3.2/§3.6 写明「只存在本机，放在 meta 表的键值里」；
 *   行数本来就小（pending 最多等于没答完的卡数，snooze 是用户点的次数），
 *   JSON 一行装得下，不值得为它动 schema。
 *
 * 四本账：
 *   reminder_settings    设置（间隔/上限/稍后选项/早上汇总/系统通知开关）
 *   reminder_pending     正在响的卡：{itemId, remindAt, shown, nextAtMs}
 *                        shown=0 表示「已入队还没显示」——重启后按它重弹
 *   reminder_snoozed     「稍后」账本：{itemId → {untilMs, remindAt}}
 *   reminder_unanswered  「没回应」标记：{itemId → remindAt}
 *   reminder_morning_last 早上汇总上次弹过的业务日（YYYY-MM-DD）
 *
 * 读一律不删账：失效行（事项没了 / remind_at 变了 / 已闭环）在读取时过滤，
 * 由 advancePending / clearUnanswered / dueSnoozes 这些写路径顺手清。
 * 这样「读设置」「读标记」永远是纯读，不会在查询里藏副作用。
 * ══════════════════════════════════════════════════════════════════ */

import { inDayTodo, inDayCarried, type DayItem } from './domain/day-pools.ts'
import { addDays, businessDateTimeParts, localInstant, todayKey } from './domain/date.ts'
import type { CanonicalStatus, CanonicalType } from './types.ts'
import { closable } from './types.ts'

const META_SETTINGS = 'reminder_settings'
const META_PENDING = 'reminder_pending'
const META_SNOOZED = 'reminder_snoozed'
const META_UNANSWERED = 'reminder_unanswered'
const META_MORNING_LAST = 'reminder_morning_last'

/** 开机补弹窗口：7 天。取代原来「只补最近一天」的口径（任务单 §3.3）。 */
export const MISSED_WINDOW_MS = 7 * 24 * 3600 * 1000
/** 错过提醒里「超过 24 小时」小标的界限。 */
export const OVER_24H_MS = 24 * 3600 * 1000
/** 早上汇总「到点那一刻」的判定冗余——轮询周期内到点都算到点。 */
export const MORNING_SLACK_MS = 120_000

/* ── 设置 ────────────────────────────────────────────────────────── */

export type SnoozeOption =
  | { kind: 'minutes'; minutes: number }
  | { kind: 'todayAt'; hour: number; minute: number }
  | { kind: 'tomorrowAt'; hour: number; minute: number }

export interface ReminderSettings {
  /** 没理会的话隔几分钟再响 */
  renotifyEveryMin: number
  /** 一共响几次（含第一次）。响满还没理会 → 标「没回应」 */
  renotifyMax: number
  /** 卡片上的「稍后」选项，顺序就是数字键 1～5 */
  snooze: SnoozeOption[]
  /** 早上汇总开关 */
  morningOn: boolean
  /** 早上汇总时刻 'HH:MM'（业务日表面时刻） */
  morningAt: string
  /** 弹卡片的同时发不发 Windows 系统通知（附加，不是主体） */
  osNotify: boolean
}

export const DEFAULT_REMINDER_SETTINGS: ReminderSettings = {
  renotifyEveryMin: 5,
  renotifyMax: 3,
  snooze: [
    { kind: 'minutes', minutes: 10 },
    { kind: 'minutes', minutes: 30 },
    { kind: 'minutes', minutes: 60 },
    { kind: 'todayAt', hour: 20, minute: 0 },
    { kind: 'tomorrowAt', hour: 9, minute: 0 },
  ],
  morningOn: true,
  morningAt: '08:00',
  osNotify: true,
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/
const clampInt = (v: unknown, lo: number, hi: number, fallback: number): number =>
  (typeof v === 'number' && Number.isInteger(v))
    ? Math.min(hi, Math.max(lo, v))
    : fallback

function parseSnoozeOption(raw: unknown): SnoozeOption | null {
  if (typeof raw !== 'object' || raw === null) return null
  const o = raw as Record<string, unknown>
  if (o['kind'] === 'minutes') {
    const m = o['minutes']
    if (typeof m !== 'number' || !Number.isInteger(m) || m < 1 || m > 43200) return null
    return { kind: 'minutes', minutes: m }
  }
  if (o['kind'] === 'todayAt' || o['kind'] === 'tomorrowAt') {
    const hour = o['hour'], minute = o['minute']
    if (typeof hour !== 'number' || !Number.isInteger(hour) || hour < 0 || hour > 23) return null
    if (typeof minute !== 'number' || !Number.isInteger(minute) || minute < 0 || minute > 59) return null
    return { kind: o['kind'], hour, minute }
  }
  return null
}

function parseSnoozeList(raw: unknown): SnoozeOption[] | null {
  if (!Array.isArray(raw)) return null
  const out = raw.map(parseSnoozeOption).filter((o): o is SnoozeOption => o !== null)
  /* 卡片按数组顺序画 1～5 个键位，空列表等于没可选的——回默认 */
  return out.length >= 1 && out.length <= 8 ? out : null
}

/** 读设置。坏了回默认——设置不该把应用卡死（同 sync-settings 的口径）。 */
export function loadReminderSettings(db: Db): ReminderSettings {
  const row = db.get<{ v: string }>('SELECT v FROM meta WHERE k = ?', META_SETTINGS)
  const base = structuredClone(DEFAULT_REMINDER_SETTINGS)
  if (!row) return base
  let parsed: unknown
  try { parsed = JSON.parse(row.v) } catch { return base }
  if (typeof parsed !== 'object' || parsed === null) return base
  const p = parsed as Record<string, unknown>
  return {
    renotifyEveryMin: clampInt(p['renotifyEveryMin'], 1, 1440, base.renotifyEveryMin),
    renotifyMax: clampInt(p['renotifyMax'], 1, 10, base.renotifyMax),
    snooze: parseSnoozeList(p['snooze']) ?? base.snooze,
    morningOn: typeof p['morningOn'] === 'boolean' ? p['morningOn'] : base.morningOn,
    morningAt: typeof p['morningAt'] === 'string' && HHMM.test(p['morningAt']) ? p['morningAt'] : base.morningAt,
    osNotify: typeof p['osNotify'] === 'boolean' ? p['osNotify'] : base.osNotify,
  }
}

/** 白名单合并写入。返回值是写后的权威设置，界面直接拿它刷新。 */
export function saveReminderSettings(db: Db, patch: Partial<ReminderSettings>): ReminderSettings {
  const cur = loadReminderSettings(db)
  const next: ReminderSettings = {
    renotifyEveryMin: patch.renotifyEveryMin !== undefined
      ? clampInt(patch.renotifyEveryMin, 1, 1440, cur.renotifyEveryMin) : cur.renotifyEveryMin,
    renotifyMax: patch.renotifyMax !== undefined
      ? clampInt(patch.renotifyMax, 1, 10, cur.renotifyMax) : cur.renotifyMax,
    snooze: patch.snooze !== undefined
      ? (parseSnoozeList(patch.snooze) ?? cur.snooze) : cur.snooze,
    morningOn: patch.morningOn ?? cur.morningOn,
    morningAt: typeof patch.morningAt === 'string' && HHMM.test(patch.morningAt)
      ? patch.morningAt : cur.morningAt,
    osNotify: patch.osNotify ?? cur.osNotify,
  }
  db.run('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v',
    META_SETTINGS, JSON.stringify(next))
  return next
}

const hm = (h: number, m: number): string => `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`

/** 稍后选项的卡片文案。`nowMs` 是当下时刻——todayAt 的钟点过了，
 *  实际目标已经推到明天（resolveSnooze 同一口径），标签跟着换「明晚/明天/明早」。 */
export function snoozeLabel(o: SnoozeOption, nowMs: number = Date.now()): string {
  if (o.kind === 'minutes') {
    if (o.minutes % 60 === 0) return `${o.minutes / 60} 小时`
    return `${o.minutes} 分钟`
  }
  /* 标签跟 v3 稿走：小时不补零（「明早 9:00」，不是「明早 09:00」） */
  const t = `${o.hour}:${String(o.minute).padStart(2, '0')}`
  if (o.kind === 'todayAt') {
    const at = localInstant(todayKey(nowMs), o.hour, o.minute)
    if (at <= nowMs) {
      return o.hour >= 17 ? `明晚 ${t}` : o.hour < 12 ? `明早 ${t}` : `明天 ${t}`
    }
    return o.hour >= 17 ? `今晚 ${t}` : `今天 ${t}`
  }
  return o.hour < 12 ? `明早 ${t}` : `明天 ${t}`
}

/**
 * 算出「稍后」要响的时刻（毫秒）。
 *
 * **按本机时区的业务日和钟点算**（1.4.5 起），与「今天」同一口径。
 * 不能拼无偏移串交给 parseReminderInstant——那条兜底是线上锚点 +08:00，
 * 会变成「今天是本机的、钟点是北京的」。夏令时不存在的钟点往后推，见 domain/date.ts。
 */
export function resolveSnooze(o: SnoozeOption, nowMs: number): number {
  if (o.kind === 'minutes') return nowMs + o.minutes * 60_000
  const day = todayKey(nowMs)
  if (o.kind === 'todayAt') {
    const at = localInstant(day, o.hour, o.minute)
    /* 那个钟点已经过了 → 推到明天，不然「稍后」等于立刻响 */
    return at > nowMs ? at : localInstant(addDays(day, 1), o.hour, o.minute)
  }
  return localInstant(addDays(day, 1), o.hour, o.minute)
}

/* ── 「稍后」账本 ────────────────────────────────────────────────── */

export interface SnoozeEntry {
  itemId: string
  /** 要再响的毫秒时刻 */
  untilMs: number
  /** 记这一条时的 remind_at——改了提醒这条就作废（懒剔除） */
  remindAt: string
}

function loadSnoozeMap(db: Db): Record<string, SnoozeEntry> {
  const row = db.get<{ v: string }>('SELECT v FROM meta WHERE k = ?', META_SNOOZED)
  if (!row) return {}
  try {
    const p = JSON.parse(row.v) as Record<string, SnoozeEntry>
    return typeof p === 'object' && p !== null ? p : {}
  } catch { return {} }
}

function saveSnoozeMap(db: Db, map: Record<string, SnoozeEntry>): void {
  db.run('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v',
    META_SNOOZED, JSON.stringify(map))
}

export function addSnooze(db: Db, e: SnoozeEntry): void {
  const map = loadSnoozeMap(db)
  map[e.itemId] = e
  saveSnoozeMap(db, map)
}

export function removeSnooze(db: Db, itemId: string): void {
  const map = loadSnoozeMap(db)
  if (!(itemId in map)) return
  delete map[itemId]
  saveSnoozeMap(db, map)
}

/**
 * 此刻该再响的「稍后」。失效条目（事项没了 / 提醒改了 / 已闭环）
 * 不进结果，并且顺手从账本里删掉——这一步在轮询的写路径里调，删除无害。
 */
export function dueSnoozes(db: Db, nowMs: number): SnoozeEntry[] {
  const map = loadSnoozeMap(db)
  const due: SnoozeEntry[] = []
  let dirty = false
  for (const e of Object.values(map)) {
    const it = db.get<{ remind_at: string | null; canonical_status: string }>(
      'SELECT remind_at, canonical_status FROM items WHERE id = ?', e.itemId)
    if (!it || it.remind_at !== e.remindAt || it.canonical_status === 'DONE') {
      delete map[e.itemId]
      dirty = true
      continue
    }
    if (e.untilMs <= nowMs) due.push(e)
  }
  if (dirty) saveSnoozeMap(db, map)
  return due.toSorted((a, b) => a.untilMs - b.untilMs)
}

/* ── 「再响」账本 ────────────────────────────────────────────────── */

export interface PendingReminder {
  itemId: string
  remindAt: string
  /** 已显示次数。0 = 已入队还没显示（重启后按它重弹） */
  shown: number
  /** 下一次该再响的时刻。shown=0 时无意义，填 0 */
  nextAtMs: number
}

export function loadPendingReminders(db: Db): PendingReminder[] {
  const row = db.get<{ v: string }>('SELECT v FROM meta WHERE k = ?', META_PENDING)
  if (!row) return []
  try {
    const p = JSON.parse(row.v) as PendingReminder[]
    return Array.isArray(p) ? p : []
  } catch { return [] }
}

function savePendingList(db: Db, list: PendingReminder[]): void {
  db.run('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v',
    META_PENDING, JSON.stringify(list))
}

export function putPending(db: Db, p: PendingReminder): void {
  const list = loadPendingReminders(db).filter(x => x.itemId !== p.itemId)
  list.push(p)
  savePendingList(db, list)
}

export function dropPending(db: Db, itemId: string, remindAt?: string): void {
  const list = loadPendingReminders(db)
    .filter(x => !(x.itemId === itemId && (remindAt === undefined || x.remindAt === remindAt)))
  savePendingList(db, list)
}

export interface AdvanceResult {
  /** 到点且没响满 → 该重弹的（shown/nextAtMs 已推进并落账） */
  ring: PendingReminder[]
  /** 响满还没理会 → 已清账并入「没回应」 */
  unanswered: { itemId: string; remindAt: string }[]
  /** 失效清账（事项没了 / 改了提醒 / 做完了）——卡片若正在显示要收掉 */
  stale: string[]
}

/**
 * 再响推进器，每个轮询周期调一次。
 *
 * 「没理会」的判据不在代码里找「用户看没看见」——那测不到——
 * 而是账本事实：弹出后记下 nextAtMs，到点还没动作（动作会 dropPending）
 * 就算没理会，重弹或转标记。
 */
export function advancePending(
  db: Db, nowMs: number, everyMin: number, maxTimes: number,
): AdvanceResult {
  const out: AdvanceResult = { ring: [], unanswered: [], stale: [] }
  const list = loadPendingReminders(db)
  for (const p of list) {
    const it = db.get<{ remind_at: string | null; canonical_status: string }>(
      'SELECT remind_at, canonical_status FROM items WHERE id = ?', p.itemId)
    if (!it || it.remind_at !== p.remindAt || it.canonical_status === 'DONE') {
      dropPending(db, p.itemId, p.remindAt)
      out.stale.push(p.itemId)
      continue
    }
    if (p.shown === 0 || p.nextAtMs > nowMs) continue    // 还在队列里 / 没到再响点
    if (p.shown >= maxTimes) {
      dropPending(db, p.itemId, p.remindAt)
      addUnanswered(db, p.itemId, p.remindAt)
      out.unanswered.push({ itemId: p.itemId, remindAt: p.remindAt })
    } else {
      const next: PendingReminder = { ...p, shown: p.shown + 1, nextAtMs: nowMs + everyMin * 60_000 }
      putPending(db, next)
      out.ring.push(next)
    }
  }
  return out
}

/* ── 「没回应」标记 ────────────────────────────────────────────────
 * 形状：meta['reminder_unanswered'] = { itemId: remindAt }。
 * remindAt 是标记时的提醒时刻——「改了提醒就清掉」靠比对它实现，
 * 不用在 patch 写路径里加钩子（写路径少一处耦合）。
 */

function loadUnansweredMap(db: Db): Record<string, string> {
  const row = db.get<{ v: string }>('SELECT v FROM meta WHERE k = ?', META_UNANSWERED)
  if (!row) return {}
  try {
    const p = JSON.parse(row.v) as Record<string, string>
    return typeof p === 'object' && p !== null ? p : {}
  } catch { return {} }
}

function saveUnansweredMap(db: Db, map: Record<string, string>): void {
  db.run('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v',
    META_UNANSWERED, JSON.stringify(map))
}

export function addUnanswered(db: Db, itemId: string, remindAt: string): void {
  const map = loadUnansweredMap(db)
  map[itemId] = remindAt
  saveUnansweredMap(db, map)
}

/**
 * 现在还带着「没回应」标记的 itemId。
 * 失效的不算：事项删了、提醒改了（remind_at 变了）、已闭环——
 * **纯读不删账**，失效行留给写路径慢慢清，界面上反正不显示。
 */
export function unansweredIds(db: Db): string[] {
  const map = loadUnansweredMap(db)
  const out: string[] = []
  for (const [itemId, remindAt] of Object.entries(map)) {
    const it = db.get<{ remind_at: string | null; canonical_status: string }>(
      'SELECT remind_at, canonical_status FROM items WHERE id = ?', itemId)
    if (!it || it.remind_at !== remindAt || it.canonical_status === 'DONE') continue
    out.push(itemId)
  }
  return out
}

/** 把失效的「没回应」标记从账上真删掉，返回被清的 itemId。
 *  失效 = 事项没了 / remind_at 变了或清了 / 已闭环。
 *  调度轮询调它，好让托盘小点跟列表标记读同一份账一起清（返工 r2-D2）。 */
export function pruneUnanswered(db: Db): string[] {
  const map = loadUnansweredMap(db)
  const removed: string[] = []
  for (const [itemId, remindAt] of Object.entries(map)) {
    const it = db.get<{ remind_at: string | null; canonical_status: string }>(
      'SELECT remind_at, canonical_status FROM items WHERE id = ?', itemId)
    if (!it || it.remind_at !== remindAt || it.canonical_status === 'DONE') {
      delete map[itemId]
      removed.push(itemId)
    }
  }
  if (removed.length) saveUnansweredMap(db, map)
  return removed
}

/** 清标记。不传 ids = 全清（托盘「看没回应的提醒」那条路）。 */
export function clearUnanswered(db: Db, ids?: string[]): void {
  const map = loadUnansweredMap(db)
  if (ids === undefined) {
    if (Object.keys(map).length === 0) return
    saveUnansweredMap(db, {})
    return
  }
  let dirty = false
  for (const id of ids) {
    if (id in map) { delete map[id]; dirty = true }
  }
  if (dirty) saveUnansweredMap(db, map)
}

/* ── 开机补弹 ────────────────────────────────────────────────────── */

/**
 * 「错过了」的提醒：最近 7 天内到点、但从没弹过（不在 reminder_fired）。
 *
 * 与 findDueReminders 的差别：
 *   · 窗口是 7 天不是一天（§3.3）；
 *   · **包含已闭环的**——合并卡上有一行「已经做完了」，只给「知道了」；
 *   · 没弹过的判据同一份账本。
 */
export function findMissedReminders(
  db: Db, nowMs: number,
  opts: { windowMs?: number; onInvalid?: (itemId: string, raw: string) => void } = {},
): MissedReminder[] {
  const floorMs = nowMs - (opts.windowMs ?? MISSED_WINDOW_MS)
  return db.all<{
    id: string; text: string; remind_at: string
    canonical_status: CanonicalStatus; canonical_type: CanonicalType; domain: 'work' | 'daily'
  }>(
    `SELECT i.id, i.text, i.remind_at, i.canonical_status, i.canonical_type, i.domain
       FROM items i
      WHERE i.remind_at IS NOT NULL
        AND i.remind_at <> ''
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
    if (remindMs < floorMs || remindMs > nowMs) return []
    return [{
      itemId: r.id,
      text: r.text,
      remindAt: r.remind_at,
      remindMs,
      done: r.canonical_status === 'DONE',
      type: r.canonical_type,
      domain: r.domain,
      over24h: nowMs - remindMs > OVER_24H_MS,
    }]
  }).toSorted((a, b) => b.remindMs - a.remindMs)   // 最近的排前面
}

/* ── 早上汇总 ────────────────────────────────────────────────────── */

/**
 * 此刻该不该弹早上汇总。
 *
 * 规则（§3.4）：
 *   · 开关开着；
 *   · 今天没弹过（meta 记上次弹的业务日）；
 *   · 现在 ≥ 当天的设定时刻；
 *   · 现在 ≤ max(当天中午 12 点, 设定时刻 + 轮询冗余)——
 *     过了中午不补；设定在下午的，到点那一次照常弹。
 */
export function morningDue(db: Db, nowMs: number): boolean {
  const s = loadReminderSettings(db)
  if (!s.morningOn) return false
  const day = todayKey(nowMs)
  const last = db.get<{ v: string }>('SELECT v FROM meta WHERE k = ?', META_MORNING_LAST)?.v
  if (last === day) return false
  /* 设定时刻与中午都按本机时区（1.4.5）。morningAt 已由 HHMM 校验过。 */
  const [hh, mm] = s.morningAt.split(':').map(Number) as [number, number]
  const atMs = localInstant(day, hh, mm)
  const noonMs = localInstant(day, 12, 0)
  const deadline = Math.max(noonMs, atMs + MORNING_SLACK_MS)
  return nowMs >= atMs && nowMs <= deadline
}

/** 记下今天已经弹过汇总。 */
export function markMorningShown(db: Db, nowMs: number): void {
  db.run('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v',
    META_MORNING_LAST, todayKey(nowMs))
}

export function morningSummary(db: Db, nowMs: number): MorningSummary {
  const day = todayKey(nowMs)
  const rows = db.all<DayItem & { id: string; text: string; remind_at: string | null }>(
    `SELECT id, text, remind_at, canonical_type AS type, canonical_status AS status,
            due_at AS dueAt, my_day_date AS myDayDate FROM items`,
  )
  let todayCount = 0
  let dueTodayCount = 0
  let overdueCount = 0
  const times = new Set<string>()
  const carried: MorningCarried[] = []
  for (const r of rows) {
    if (r.type === 'WORK_NOTE' || r.status === 'DONE') continue
    if (inDayTodo(r, day, day)) {
      todayCount++
      if (r.dueAt === day) dueTodayCount++
      if (r.dueAt && r.dueAt < day) overdueCount++
    }
    if (inDayCarried(r, day)) {
      carried.push({ itemId: r.id, text: r.text, dueAt: r.dueAt ?? null })
    }
    if (r.remind_at) {
      const inst = parseReminderInstant(r.remind_at)
      if (inst !== null) {
        const p = businessDateTimeParts(inst)
        if (p.date === day) times.add(hm(p.hour, p.minute))
      }
    }
  }
  return {
    todayCount,
    dueTodayCount,
    overdueCount,
    remindTimes: [...times].toSorted(),
    carried: carried.toSorted((a, b) => a.itemId.localeCompare(b.itemId)),
  }
}

/* ── 卡片渲染数据（main ↔ 卡片窗的契约） ────────────────────────── */

/** 弹一张提醒卡要渲染的字段。没了/失效 → null，服务按清账处理。 */
export function cardItem(db: Db, itemId: string): CardItemView | null {
  const r = db.get<{
    id: string; text: string; canonical_type: CanonicalType; canonical_status: CanonicalStatus
    domain: 'work' | 'daily'; my_day_date: string | null; due_at: string | null; remind_at: string | null
  }>(
    `SELECT id, text, canonical_type, canonical_status, domain, my_day_date, due_at, remind_at
       FROM items WHERE id = ?`, itemId)
  if (!r) return null
  return {
    itemId: r.id,
    text: r.text,
    type: r.canonical_type,
    domain: r.domain,
    status: r.canonical_status,
    planDate: r.my_day_date,
    dueAt: r.due_at,
    remindAt: r.remind_at ?? '',
    remindMs: r.remind_at ? parseReminderInstant(r.remind_at) : null,
    closable: closable(r.canonical_type),
  }
}



