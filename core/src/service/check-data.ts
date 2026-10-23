import { openDb } from '../db.ts'
import type { Db } from '../db.ts'
import { parseReminderInstant } from '../domain/date.ts'
import { EXPECTED_SCHEMA_VERSION } from '../open-app-db.ts'
import { existsSync, lstatSync, realpathSync, readdirSync, openSync, fstatSync, readSync, closeSync, constants } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseNoteTemplate } from '../notes/template-parse.ts'
import { isValidDeliveryId } from '../sync/protocol.ts'
import type { StampDiagnostics } from './stamp-repair.ts'

export interface DataIssue {
  table: string
  rowId: string | null
  itemId: string | null
  field: string
  value: string
  reason: string
}
export interface DataCheckResult {
  ok: boolean
  totalIssues: number
  issues: DataIssue[]
  /** 提示不计入 totalIssues，不改变 ok；旧版持久化检查记录可能没有这两个字段。 */
  totalWarnings?: number
  warnings?: DataIssue[]
  /** 本机 data.check 由 main 附带的只读历史共享戳诊断。 */
  stampDiagnostics?: StampDiagnostics
}
export interface DataCheckOptions { maxIssues?: number; immutable?: boolean; templateRoot?: string; nowMs?: () => number }
type Row = Record<string, unknown>
const object = (v: unknown): v is Row => typeof v === 'object' && v !== null && !Array.isArray(v)
const strings = (v: unknown): boolean => Array.isArray(v) && v.every(x => typeof x === 'string')
const oneOf = (v: unknown, values: readonly unknown[]): boolean => values.includes(v)
const types = ['SITE_ISSUE', 'WORK_TASK', 'WORK_NOTE']
const statuses = ['OPEN', 'FOLLOW_UP', 'DONE']
const categories = ['安全', '质量', '进度', '协调']
const actors = ['pc', 'sj']
const integer = (v: unknown): boolean => Number.isSafeInteger(v) && Number(v) >= 0
type Shape = (v: unknown) => boolean
const text: Shape = v => typeof v === 'string'
const bool: Shape = v => typeof v === 'boolean'
const finite: Shape = v => typeof v === 'number' && Number.isFinite(v)
const optionalFields = (v: unknown, fields: Record<string, Shape>): boolean => object(v) && Object.entries(fields).every(([key, check]) => !Object.hasOwn(v, key) || check(v[key]))
const nullable = (shape: Shape): Shape => v => v === null || shape(v)
const array = (shape: Shape): Shape => v => Array.isArray(v) && v.every(shape)
const map = (shape: Shape): Shape => v => object(v) && Object.values(v).every(shape)
const featureList: Shape = v => Array.isArray(v) && v.every(x => oneOf(x, ['domain_v1', 'my_day_date_v1']))
const eventShape: Shape = v => object(v) && text(v.event) && text(v.item_id) && object(v.payload) && optionalFields(v, { event_id: text })
const downlink: Shape = v => object(v) && text(v.schema_version) && text(v.protocol_version) && text(v.generated_at) && array(eventShape)(v.events) && optionalFields(v, { delivery_id: text, sync_session_id: text, features: featureList })
const outcome: Shape = v => oneOf(v, ['APPLIED', 'IDEMPOTENT', 'STALE', 'REJECTED', 'MALFORMED', 'RETRYABLE_ERROR'])
const resultShape: Shape = v => object(v) && outcome(v.outcome) && optionalFields(v, { item_id: text, event_id: text, event: text, section: text, entry_index: integer, event_index: integer, reason: text, conflict_resolved: bool, field_results: array(x => object(x) && text(x.field) && outcome(x.outcome) && optionalFields(x, { reason: text, conflict_resolved: bool })) })
const receipt: Shape = v => object(v) && array(resultShape)(v.results) && optionalFields(v, { snapshot_id: text, delivery_id: text, sync_session_id: text })
const pending: Shape = v => object(v) && oneOf(v.version, [1, 2]) && text(v.deliveryId) && array(integer)(v.rowIds) && downlink(v.envelope) && integer(v.createdAtMs) && integer(v.successfulPuts) && integer(v.lastPutAtMs)
const backupRecord: Shape = v => object(v) && integer(v.lastSuccessAtMs) && text(v.relativePath) && optionalFields(v, { businessDate: validCalendarDate, generationSequence: integer, recheckedAtMs: integer, check: x => object(x) && bool(x.ok) && integer(x.checkedAtMs) && integer(x.totalIssues) && array(object)(x.issues) })
const snoozeOption: Shape = v => object(v) && (v.kind === 'minutes' ? Number.isSafeInteger(v.minutes) && Number(v.minutes) > 0 : oneOf(v.kind, ['todayAt', 'tomorrowAt']) && integer(v.hour) && Number(v.hour) < 24 && integer(v.minute) && Number(v.minute) < 60)
const modelRef: Shape = v => object(v) && text(v.providerId) && text(v.model)
const capability: Shape = v => optionalFields(v, { ok: bool, latencyMs: nullable(finite), structured: bool, vision: bool, stream: bool, checkedAt: x => text(x) && parseReminderInstant(String(x)) !== null, error: text })
const metaJson: Record<string, (v: unknown) => boolean> = {
  backup_status_v1: v => optionalFields(v, { automatic: nullable(backupRecord), manual: nullable(backupRecord), lastError: nullable(text), warnings: array(text), lastAttempt: nullable(v2 => object(v2) && integer(v2.atMs) && oneOf(v2.kind, ['automatic', 'manual']) && bool(v2.ok) && optionalFields(v2, { seq: integer })), automaticChecks: array(backupRecord), checksTrusted: bool, historyWarning: nullable(text), lastGenerationSequence: integer, legacyFiles: nullable(array(text)) }),
  sync_settings: v => optionalFields(v, { forceLegacy11: bool, enabled: bool, baseUrl: text, dir: text, user: text, intervalMinutes: integer, dryRunOnly: bool }),
  sync_pending_downlink_v1: pending,
  sync_v2_state: v => object(v) && oneOf(v.state, ['INACTIVE', 'OFFER_SAVED', 'ACCEPT_SAVED', 'ACTIVE_WAIT_UPLINK', 'ACTIVE']) && (v.offerId === null || typeof v.offerId === 'string') && featureList(v.offered) && featureList(v.features) && strings(v.revoked),
  sync_force_legacy_1_1: v => typeof v === 'boolean',
  reminder_settings: v => optionalFields(v, { renotifyEveryMin: x => integer(x) && Number(x) > 0, renotifyMax: x => integer(x) && Number(x) > 0, snooze: array(snoozeOption), morningOn: bool, morningAt: x => text(x) && /^([01]\d|2[0-3]):[0-5]\d$/.test(String(x)), osNotify: bool }),
  reminder_pending: v => Array.isArray(v) && v.every(x => object(x) && typeof x.itemId === 'string' && typeof x.remindAt === 'string' && parseReminderInstant(x.remindAt) !== null && integer(x.shown) && integer(x.nextAtMs)),
  reminder_snoozed: v => object(v) && Object.values(v).every(x => object(x) && typeof x.itemId === 'string' && integer(x.untilMs) && typeof x.remindAt === 'string' && parseReminderInstant(x.remindAt) !== null),
  reminder_unanswered: v => object(v) && Object.values(v).every(x => typeof x === 'string' && parseReminderInstant(x) !== null),
  remote_settings: v => optionalFields(v, { enabled: bool, port: x => integer(x) && Number(x) > 0 && Number(x) <= 65_535, passwordHash: text }),
  templates: v => Array.isArray(v) && v.every(x => object(x) && typeof x.id === 'string' && typeof x.name === 'string' && Array.isArray(x.rows) && x.rows.every(r => object(r) && oneOf(r.type, types) && typeof r.text === 'string' && (r.category === undefined || oneOf(r.category, categories)))),
  capture_settings: v => object(v) && oneOf(v.defaultSide, ['follow', 'work', 'daily']),
  capture_state: object, capture_batches: strings,
  widget_prefs: v => optionalFields(v, { view: x => oneOf(x, ['quad', 'month']), domain: x => oneOf(x, ['work', 'daily', 'all']), pinned: bool, open: bool, bounds: x => object(x) && finite(x.x) && finite(x.y) && finite(x.width) && Number(x.width) > 0 && finite(x.height) && Number(x.height) > 0 }),
  ai_settings: v => optionalFields(v, { enabled: bool, providers: array(x => object(x) && text(x.id) && text(x.name) && oneOf(x.format, ['openai', 'anthropic']) && text(x.baseUrl) && strings(x.models) && optionalFields(x, { presetId: nullable(text) })), routes: x => optionalFields(x, { fast: nullable(modelRef), deep: nullable(modelRef), vision: nullable(modelRef) }), capabilities: map(map(capability)), content: x => optionalFields(x, { title: bool, steps: bool, note: bool, timeline: bool }) }),
}
const jsonShapes: Record<string, (v: unknown) => boolean> = {
  'items.photos': strings, 'items.tags': strings,
  'items.next_steps': v => Array.isArray(v) && v.every(x => object(x) && typeof x.id === 'string' && typeof x.text === 'string' && typeof x.done === 'boolean'),
  'items.repeat_rule': v => object(v) && (oneOf(v.kind, ['daily', 'weekly', 'monthly', 'yearly']) || (v.kind === 'custom' && Number.isSafeInteger(v.everyDays) && Number(v.everyDays) > 0)),
  'saved_filters.filter': v => object(v) && Object.entries(v).every(([k, x]) => {
    if (k === 'types' || k === 'statuses' || k === 'categories' || k === 'severities') return Array.isArray(x) && x.every(e => oneOf(e, k === 'types' ? types : k === 'statuses' ? statuses : k === 'categories' ? categories : ['high', 'mid', 'low']))
    if (k === 'priority') return oneOf(x, ['high', 'normal'])
    if (k === 'due') return oneOf(x, ['has', 'none', 'overdue'])
    if (k === 'tag') return typeof x === 'string'
    return false
  }),
  'sync_outbox.payload': object,
  'sync_v2_snapshots.content': v => object(v) && Array.isArray(v.items) && Array.isArray(v.recent_closed) && Array.isArray(v.tombstones),
  // 摄取开始时先持久化空回执占位，未处理完的快照也是合法可恢复状态。
  'sync_v2_snapshots.receipt': v => object(v) && (Object.keys(v).length === 0 || receipt(v)),
  'sync_v2_entries.result': resultShape, 'sync_v2_events.content': v => eventShape(v) && object(v) && text(v.event_id),
  'sync_v2_deliveries.content': downlink, 'sync_v2_deliveries.receipt': receipt,
  'sync_v2_paused.pending': pending, 'sync_v2_rejections.evidence': object,
  'sync_v2_conflicts.evidence': object, 'sync_v2_projection.mapping': v => Array.isArray(v) && v.every(x => object(x) && integer(x.projected_event_index) && typeof x.source_event_id === 'string'),
  'edit_log.result': v => object(v) && text(v.provider) && text(v.model),
}
const enums: Record<string, readonly unknown[]> = {
  'items.canonical_type': types, 'items.canonical_status': statuses, 'items.sj_last_status': statuses,
  'items.created_by': actors, 'items.closed_by': actors,
  'items.domain_updated_by': actors, 'items.my_day_updated_by': actors,
  'items.domain': ['work', 'daily'], 'items.priority': ['high'], 'items.severity': ['high', 'mid', 'low'], 'items.category': categories,
  'timeline.action': ['create', 'status', 'note', 'append_photo', 'due', 'remind', 'delay'],
  'sync_outbox.event': ['create', 'due', 'close', 'status', 'promote', 'remind', 'delete', 'domain', 'my_day'],
  'edit_log.source': ['ui', 'sync', 'import', 'maintenance', 'ai'],
  'mobile_tombstones.last_known_type': types,
  'sync_v2_entries.section': ['items', 'recent_closed', 'tombstones'],
}
const booleanColumns = new Set(['archived', 'delivered', 'domain_asserted', 'my_day_asserted', 'my_day_outbound_paused', 'manual_urgent', 'settled', 'handled'])

/** 严格公历日期；Date.parse 会把 2 月 31 日自动滚到 3 月，不能用来判日期。 */
export function validCalendarDate(v: unknown): boolean {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false
  const [year, month, day] = v.split('-').map(Number) as [number, number, number]
  if (year < 1 || month < 1 || month > 12 || day < 1) return false
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  return day <= [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]!
}
function preview(v: unknown): string {
  const s = typeof v === 'string' ? v : String(v)
  return s.length > 200 ? s.slice(0, 200) + '…' : s
}
const quote = (s: string): string => '"' + s.replaceAll('"', '""') + '"'

/** 直接只读扫描，不初始化模板库；坏模板保留解析器能识别的 ID。 */
function currentTemplateIds(root: string): Set<string> {
  const ids = new Set<string>(), path = resolve(root)
  let rootStat
  try { rootStat = lstatSync(path) }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ids; throw error }
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) throw new Error('模板根不是普通目录')
  const rootReal = realpathSync(path)
  for (const name of readdirSync(path).toSorted()) {
    const file = join(path, name), expected = lstatSync(file)
    if (!/\.md$/i.test(name) || !expected.isFile() || expected.isSymbolicLink() || expected.nlink > 1) continue
    const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    try {
      const opened = fstatSync(fd)
      if (!opened.isFile() || opened.dev !== expected.dev || opened.ino !== expected.ino || opened.nlink > 1) throw new Error('模板句柄身份改变')
      const buffer = Buffer.alloc(64 * 1024 + 1), length = readSync(fd, buffer, 0, buffer.length, 0)
      const after = lstatSync(file)
      if (lstatSync(path).isSymbolicLink() || realpathSync(path) !== rootReal || after.isSymbolicLink() || after.ino !== opened.ino || after.dev !== opened.dev || after.nlink > 1) throw new Error('模板路径归属改变')
      const id = parseNoteTemplate(buffer.subarray(0, length).toString('utf8'), name).id
      if (id) ids.add(id)
    } finally { closeSync(fd) }
  }
  return ids
}

/** 只读连接及一致读事务；不会走 mapper，坏 JSON 的原文因此仍可定位。 */
export function checkDataFile(path: string, options: DataCheckOptions = {}): DataCheckResult {
  const limit = options.maxIssues ?? 50
  if (!Number.isSafeInteger(limit) || limit < 0) throw new RangeError('问题条数上限必须为非负整数')
  const issues: DataIssue[] = []; let totalIssues = 0
  const warnings: DataIssue[] = []; let totalWarnings = 0
  const add = (table: string, row: Row, field: string, value: unknown, reason: string, warning = false) => {
    const list = warning ? warnings : issues
    if (warning) totalWarnings++; else totalIssues++
    if (list.length < limit) list.push({ table, rowId: row.id == null ? (row.checkRowId == null ? null : String(row.checkRowId)) : String(row.id), itemId: row.item_id == null ? (table === 'items' ? String(row.id) : null) : String(row.item_id), field, value: preview(value), reason })
  }
  let db: Db | undefined
  let began = false
  try {
    // 无 WAL 时避免只读连接创建伴随文件；有 WAL 时必须读取已提交内容。
    db = openDb(path, { readonly: true, immutable: options.immutable === true || !existsSync(`${path}-wal`) })
    db.exec('BEGIN'); began = true
    for (const r of db.all<{ integrity_check: string }>('PRAGMA integrity_check')) if (r.integrity_check !== 'ok') add('sqlite', {}, 'integrity_check', r.integrity_check, '数据库完整性检查未通过')
    const schema = db.get<{ v: string }>("SELECT v FROM meta WHERE k='schema_version'")?.v
    if (schema !== String(EXPECTED_SCHEMA_VERSION)) add('meta', {}, 'schema_version', schema, '数据库版本不符')
    const tables = new Set(db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table'").map(row => row.name))
    for (const name of ['projects', 'item_projects', 'note_template_snapshots', 'notes', 'note_links', 'note_edit_log', 'op_batches', 'request_keys']) {
      if (!tables.has(name)) add(name, {}, 'table', null, '数据库缺少必需表')
    }
    const explicitReferences = new Set<string>()
    for (const [table, field, parent, key, reason] of [
      ['notes', 'def_hash', 'note_template_snapshots', 'def_hash', '笔记引用的模板快照不存在'],
      ['notes', 'project_id', 'projects', 'id', '笔记引用的工程不存在'],
      ['item_projects', 'item_id', 'items', 'id', '工程关联的事项不存在'],
      ['item_projects', 'project_id', 'projects', 'id', '事项引用的工程不存在'],
      ['note_links', 'note_id', 'notes', 'id', '关系来源笔记不存在'],
      ['note_links', 'item_id', 'items', 'id', '关系目标事项不存在'],
      ['note_links', 'target_note_id', 'notes', 'id', '关系目标笔记不存在'],
    ] as const) {
      if (!tables.has(table) || !tables.has(parent)) continue
      explicitReferences.add(`${table}.${field}`)
      for (const row of db.all<Row>(`SELECT rowid AS checkRowId,* FROM ${quote(table)} AS source WHERE ${quote(field)} IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ${quote(parent)} AS target WHERE target.${quote(key)}=source.${quote(field)})`)) {
        add(table, row, field, row[field], `${reason}（引用表：${parent}）`)
      }
    }
    if (tables.has('note_links')) {
      for (const row of db.all<Row>("SELECT * FROM note_links WHERE (item_id IS NULL) = (target_note_id IS NULL)")) add('note_links', row, 'target', '', '关系必须恰有一个目标')
      for (const row of db.all<Row>("SELECT * FROM note_links WHERE rel='action'")) {
        if (typeof row.source_block_id !== 'string' || !/^t-[a-z0-9]{8}$/.test(row.source_block_id)) add('note_links', row, 'source_block_id', row.source_block_id, '待办关系缺少合法块 ID')
      }
    }
    if (tables.has('notes')) {
      const expired = db.get<{ n: number }>('SELECT count(*) n FROM notes WHERE trashed_at_ms IS NOT NULL AND purge_after_ms < ?', (options.nowMs ?? Date.now)())!.n
      if (expired) add('notes', {}, 'purge_after_ms', expired, '回收站有已过期笔记，等待清理；检查数据不会删除笔记', true)
      if (options.templateRoot === undefined) add('notes', {}, 'template_id_check', '', '未提供模板文件夹路径，已跳过当前模板缺失检查', true)
      else {
        try {
          const ids = currentTemplateIds(options.templateRoot)
          for (const { template_id } of db.all<{ template_id: string }>('SELECT DISTINCT template_id FROM notes ORDER BY template_id')) {
            if (!ids.has(template_id)) add('notes', {}, 'template_id', template_id, '当前模板文件夹找不到此模板 ID，旧笔记仍可由数据库快照解释', true)
          }
        } catch (error) {
          console.error('检查模板文件夹原始诊断：', error)
          add('notes', {}, 'template_id_check', '', '模板文件夹无法安全读取，已跳过当前模板缺失检查', true)
        }
      }
    }
    for (const fk of db.all<{ table: string; rowid: number; parent: string; fkid: number }>('PRAGMA foreign_key_check')) {
      const row = db.get<Row>(`SELECT rowid AS checkRowId,* FROM ${quote(fk.table)} WHERE rowid=?`, fk.rowid) ?? {}
      const field = db.all<{ id: number; from: string }>(`PRAGMA foreign_key_list(${quote(fk.table)})`).find(x => x.id === fk.fkid)?.from ?? 'foreign_key'
      if (!explicitReferences.has(`${fk.table}.${field}`)) add(fk.table, row, field, row[field], `关联记录不存在：${fk.parent}`)
    }
    for (const { name } of db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")) {
      // 有界分页，避免 5 万条长备注一起驻留；所有当前物理表都有 rowid。
      let after: number | null = null
      while (true) {
        const rows: Row[] = after === null
          ? db.all<Row>(`SELECT rowid AS checkRowId,* FROM ${quote(name)} ORDER BY rowid LIMIT 500`)
          : db.all<Row>(`SELECT rowid AS checkRowId,* FROM ${quote(name)} WHERE rowid>? ORDER BY rowid LIMIT 500`, after)
        if (!rows.length) break
        for (const row of rows) for (const [field, value] of Object.entries(row)) {
          if (value === null || field === 'checkRowId') continue
          const key = `${name}.${field}`
          if (['business_date', 'due_at', 'my_day_date'].includes(field) && !validCalendarDate(value)) add(name, row, field, value, '日期格式或日历日期不合法')
          if (field === 'remind_at' && (typeof value !== 'string' || parseReminderInstant(value) === null)) add(name, row, field, value, '提醒时间无法解析')
          if ((field.endsWith('_ms') || ['due_updated_at_ms', 'remind_updated_at_ms', 'remind_version', 'snoozed_until'].includes(field)) && (!Number.isSafeInteger(value) || Number(value) < 0)) add(name, row, field, value, '毫秒时间必须为非负安全整数')
          if (enums[key] && !oneOf(value, enums[key]!)) add(name, row, field, value, '枚举取值不合法')
          if (booleanColumns.has(field) && !oneOf(value, [0, 1])) add(name, row, field, value, '标记必须为 0 或 1')
          if (name === 'items' && field === 'domain' && row.canonical_type === 'SITE_ISSUE' && value !== 'work') add(name, row, field, value, '问题必须归属工程')
          let jsonShape = jsonShapes[key]
          if (name === 'meta' && field === 'v') jsonShape = metaJson[String(row.k)] ?? (String(row.k).startsWith('ai.undo:') ? object : undefined)
          if (name === 'meta' && field === 'v' && row.k === 'sync_last_acked_delivery_v1') {
            let valid = false
            if (typeof value === 'string') {
              try {
                const parsed: unknown = JSON.parse(value)
                valid = typeof parsed === 'string' ? isValidDeliveryId(parsed)
                  : Array.isArray(parsed) && parsed.every(x => typeof x === 'string' && isValidDeliveryId(x))
              } catch { valid = !/^[ [{"\s]/.test(value) && isValidDeliveryId(value) }
            }
            if (!valid) add(name, row, String(row.k), value, '交付 ID 必须为字符串 ID 数组、旧 JSON 字符串或裸 ID')
          }
          if (name === 'meta' && field === 'v' && row.k === 'reminder_morning_last' && !validCalendarDate(value)) add(name, row, String(row.k), value, '业务日期不合法')
          if (name === 'timeline' && field === 'content' && row.action === 'delay') jsonShape = v => object(v) && (v.fromDue == null || validCalendarDate(v.fromDue)) && (v.toDue === null || validCalendarDate(v.toDue)) && (v.reason === null || typeof v.reason === 'string') && typeof v.note === 'string' && oneOf(v.trigger, ['due', 'plan'])
          if (jsonShape) {
            const location = name === 'meta' ? String(row.k) : field
            try { if (typeof value !== 'string' || !jsonShape(JSON.parse(value))) add(name, row, location, value, 'JSON 结构不符数据字典') }
            catch { add(name, row, location, value, 'JSON 无法解析') }
          }
        }
        after = Number(rows.at(-1)!.checkRowId)
      }
    }
  } catch (error) {
    /* 原始异常（SQLITE_*、路径、英文诊断）只进日志；界面拿固定中文句（C2B-R1-I01）。 */
    console.error('数据完整性检查原始诊断：', error)
    add('sqlite', {}, 'database', '', '无法打开或读取数据库，检查没有完成')
  } finally {
    if (db) { try { if (began) db.exec('ROLLBACK') } finally { db.close() } }
  }
  return { ok: totalIssues === 0, totalIssues, issues, totalWarnings, warnings }
}
