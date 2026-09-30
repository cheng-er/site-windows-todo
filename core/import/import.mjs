/* 一次性导入：旧库 schema 2.4 → 新库 schema v1
 *
 *   node core/import/import.mjs <旧库路径> <新库路径> [--soak]
 *
 * `--soak` 是**阶段 6 浸泡对拍**专用的模式，见文件末尾 soakOutbox() 的长注释。
 * 不带它就是切换用的正常导入。两者的差别只有一处：未投递的 outbox 搬不搬。
 *
 * 红线：
 *   · 旧库以 read-only 打开，全程只读，一个字节都不改
 *   · 新库必须不存在；已存在就报错退出，不覆盖
 *   · 每一条有损或有歧义的映射都写进报告，不静默吞掉
 *
 * 运行时用的是 Node 内置 node:sqlite（Node 22.5+）。
 * 产品里主进程用 better-sqlite3——那边要跟 Electron 的 Node 版本走，
 * 这个脚本是开发期工具，不进包。
 */

import { DatabaseSync } from 'node:sqlite'
import { readFileSync, existsSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const argv = process.argv.slice(2)
const SOAK = argv.includes('--soak')
const [OLD_PATH, NEW_PATH] = argv.filter(a => !a.startsWith('--'))
if (!OLD_PATH || !NEW_PATH) {
  console.error('用法: node core/import/import.mjs <旧库> <新库> [--soak]')
  console.error('  --soak  浸泡对拍模式：连未投递的 outbox 一起搬，并把新库永久钉成只试跑')
  process.exit(2)
}
if (existsSync(NEW_PATH)) {
  console.error(`新库已存在，拒绝覆盖：${NEW_PATH}`)
  console.error('导入是一次性动作。要重来请先手工删掉它。')
  process.exit(2)
}

/* 用 fileURLToPath，不用 `new URL(import.meta.url).pathname`：后者是百分号编码的，
 * 项目放在含中文字符的路径下时会找不到建表脚本。写法与 build/seed-fixture.mjs 一致。 */
const SCHEMA = resolve(dirname(fileURLToPath(import.meta.url)), '../schema/001-init.sql')

/* ════════════════════════════════════════════════════════════
 * 映射表 —— 全部来自对旧库 96 条真实数据的普查，不是猜的
 * ════════════════════════════════════════════════════════════ */

/** 问题分类。契约只认四值；旧库里有 7 条 `待确认`，不在契约内。 */
const CATEGORY = {
  '安全': '安全', '质量': '质量', '进度': '进度', '协调': '协调',
  // ⚠ 越界值：待确认 不是契约分类。归到「协调」——它的实质是"还没跟人对齐"。
  //   原值不丢：会追加到备注里，并在报告里逐条列出来等你确认。
  '待确认': '协调',
}

/** 严重度（本地字段）。旧库用中文档位，新设计用 high/mid/low。 */
const SEVERITY = { '较大': 'high', '一般': 'mid', '轻微': 'low' }

/** 优先级（本地字段）。旧库三档，新设计只有「高」与「普通」（普通 = NULL）。 */
const PRIORITY = { '督办': 'high', '跟进': null, '记录': null }

const TYPES = new Set(['SITE_ISSUE', 'WORK_TASK', 'WORK_NOTE'])
const STATUSES = new Set(['OPEN', 'FOLLOW_UP', 'DONE'])
/** 契约的兼容读取：只读不写，老数据可能带这些 */
const TYPE_ALIAS = { DAILY_REMINDER: 'WORK_TASK', SITE_FACT: 'WORK_NOTE' }
const STATUS_ALIAS = { IN_PROGRESS: 'FOLLOW_UP', WAITING: 'FOLLOW_UP', CANCELLED: 'DONE' }

const report = { moved: [], lossy: [], attention: [], counts: {} }
const note = (bucket, msg) => report[bucket].push(msg)

const blank = v => v === null || v === undefined || v === ''
const jsonOr = (v, fallback) => {
  if (blank(v)) return fallback
  try { return JSON.parse(v) } catch { return fallback }
}

/* ════════════════════════════════════════════════════════════ */

const oldDb = new DatabaseSync(`file:${OLD_PATH.replace(/\\/g, '/')}?mode=ro`, { open: true })
mkdirSync(dirname(resolve(NEW_PATH)), { recursive: true })
const newDb = new DatabaseSync(NEW_PATH)
newDb.exec(readFileSync(SCHEMA, 'utf8'))

const oldItems = oldDb.prepare('SELECT * FROM items').all()
const IMPORT_MS = Date.now()
const BATCH = `import-${IMPORT_MS}`

const insItem = newDb.prepare(`INSERT INTO items (
  id, canonical_type, canonical_status, text, business_date, created_by,
  created_at_ms, updated_at_ms, status_updated_at_ms,
  due_at, due_updated_at_ms, remind_at, remind_updated_at_ms,
  photos, category, result, closed_at_ms, closed_by,
  promoted_to, promoted_from, origin_ref, archived,
  sync_rev, sj_last_status,
  severity, priority, tags, next_steps, note, my_day_date, repeat_rule
) VALUES (?,?,?,?,?,?, ?,?,?, ?,?,?,?, ?,?,?,?,?, ?,?,?,?, ?,?, ?,?,?,?,?,?,?)`)

const insEdit = newDb.prepare(
  `INSERT INTO edit_log (at_ms, source, item_id, field, op, old_value, new_value, result, batch_id)
   VALUES (?,'import',?,?,?,?,?,?,?)`)

/** 旧库的日期列既有 'YYYY-MM-DD' 也有完整 ISO，统一切成业务日 */
const toDay = v => (blank(v) ? null : String(v).slice(0, 10))

newDb.exec('BEGIN')

for (const o of oldItems) {
  const carry = []          // 无处安放但不能丢的东西，最后并进备注

  // ── 类型与状态（协议） ──
  let type = o.canonical_type
  if (TYPE_ALIAS[type]) { note('moved', `${o.id} 类型 ${type} → ${TYPE_ALIAS[type]}（契约兼容读取）`); type = TYPE_ALIAS[type] }
  if (!TYPES.has(type)) throw new Error(`${o.id} 类型越界且无别名: ${type}`)

  let status = o.canonical_status
  if (STATUS_ALIAS[status]) { note('moved', `${o.id} 状态 ${status} → ${STATUS_ALIAS[status]}（契约兼容读取）`); status = STATUS_ALIAS[status] }
  if (!STATUSES.has(status)) throw new Error(`${o.id} 状态越界且无别名: ${status}`)

  // ── 问题分类（协议，四值封闭） ──
  let category = null
  if (type === 'SITE_ISSUE') {
    const raw = blank(o.category) ? null : o.category
    if (raw === null) {
      category = '协调'
      note('attention', `${o.id} 问题无分类，契约要求必填 → 暂置「协调」`)
    } else if (CATEGORY[raw]) {
      if (CATEGORY[raw] !== raw) {
        category = CATEGORY[raw]
        carry.push(`原分类：${raw}`)
        note('attention', `${o.id} 分类「${raw}」不在契约四值内 → 归为「${CATEGORY[raw]}」，原值已存进备注`)
      } else category = raw
    } else {
      category = '协调'
      carry.push(`原分类：${raw}`)
      note('attention', `${o.id} 分类「${raw}」无法识别 → 归为「协调」，原值已存进备注`)
    }
  } else if (!blank(o.category)) {
    carry.push(`原分类：${o.category}`)
    note('lossy', `${o.id} 非问题类却带分类「${o.category}」→ 清空并存进备注`)
  }

  // ── 严重度 / 优先级（本地字段） ──
  let severity = null
  if (!blank(o.severity)) {
    severity = SEVERITY[o.severity] ?? null
    if (severity === null) { carry.push(`原严重度：${o.severity}`); note('lossy', `${o.id} 严重度「${o.severity}」不认识 → 清空并存进备注`) }
  }
  let priority = null
  if (!blank(o.priority)) {
    if (!(o.priority in PRIORITY)) { carry.push(`原优先级：${o.priority}`); note('lossy', `${o.id} 优先级「${o.priority}」不认识 → 清空并存进备注`) }
    else priority = PRIORITY[o.priority]
  }

  // ── 新设计里没有的列：不丢，并进备注 ──
  for (const [col, label] of [['owner', '负责人'], ['assigner', '交办人'], ['biz_type', '业务类型'],
                              ['site_area', '部位'], ['next_action', '下一步（旧）'], ['planned_date', '计划日期']]) {
    if (!blank(o[col])) {
      carry.push(`${label}：${o[col]}`)
      note('lossy', `${o.id} 旧列 ${col}=「${o[col]}」新设计已无此字段 → 并进备注`)
    }
  }

  // ── 步骤：旧格式 {text,done:0|1,done_at} → 新格式 {id,text,done:bool} ──
  const steps = jsonOr(o.next_steps, []).map((s, i) => ({
    id: `s${i + 1}`, text: String(s.text ?? ''), done: !!s.done,
  }))

  // ── 照片：原样保留。两种路径形态并存是事实，强行规范化会把文件指丢 ──
  const photos = jsonOr(o.photos, [])

  const noteText = carry.length ? carry.join('\n') : null

  insItem.run(
    o.id, type, status, o.text ?? '', toDay(o.business_date) ?? toDay(o.created_at), o.created_by || 'pc',
    o.created_at_ms, o.updated_at_ms ?? o.created_at_ms, o.status_updated_at_ms ?? o.created_at_ms,
    toDay(o.due_at), o.due_updated_at_ms ?? null, blank(o.remind_at) ? null : o.remind_at, o.remind_updated_at_ms ?? null,
    JSON.stringify(photos), category, blank(o.result) ? null : o.result, o.closed_at_ms ?? null, blank(o.closed_by) ? null : o.closed_by,
    blank(o.promoted_to) ? null : o.promoted_to, blank(o.promoted_from) ? null : o.promoted_from,
    blank(o.origin_ref) ? null : o.origin_ref, o.archived ? 1 : 0,
    o.sync_rev ?? 0, blank(o.sj_last_status) ? null : o.sj_last_status,
    severity, priority, o.tags && o.tags !== '' ? o.tags : '[]', JSON.stringify(steps),
    noteText, null, null,
  )

  if (carry.length) insEdit.run(IMPORT_MS, o.id, 'note', 'carry', null, noteText, 'ok', BATCH)
}

// ── 时间线 ──
const insTl = newDb.prepare(
  'INSERT INTO timeline (item_id, at_ms, action, content, event_id) VALUES (?,?,?,?,?)')
let tlSkipped = 0
for (const t of oldDb.prepare('SELECT * FROM timeline ORDER BY id').all()) {
  const exists = newDb.prepare('SELECT 1 FROM items WHERE id = ?').get(t.item_id)
  if (!exists) { tlSkipped++; continue }
  const ms = Date.parse(t.at)
  insTl.run(t.item_id, Number.isNaN(ms) ? IMPORT_MS : ms, t.action ?? '', t.content ?? '', t.event_id ?? null)
}
if (tlSkipped) note('attention', `时间线有 ${tlSkipped} 条挂在已不存在的事项上 → 丢弃`)

// ── 对端关系与手机墓碑：同步要用，原样搬 ──
for (const r of oldDb.prepare('SELECT * FROM mobile_counterparts').all()) {
  newDb.prepare('INSERT OR REPLACE INTO mobile_counterparts VALUES (?,?,?,?)')
    .run(r.local_item_id, r.mobile_item_id, r.observed_at_ms, r.source ?? null)
}
for (const r of oldDb.prepare('SELECT * FROM mobile_tombstones').all()) {
  newDb.prepare('INSERT OR REPLACE INTO mobile_tombstones VALUES (?,?,?,?,?)')
    .run(r.item_id, r.local_item_id ?? null, r.deleted_at_ms, r.origin ?? null, r.last_known_type ?? null)
}

// ── 未投递的 outbox ──────────────────────────────────────────
const pending = oldDb.prepare('SELECT COUNT(*) n FROM sync_outbox WHERE delivered = 0').get().n
if (SOAK) soakOutbox()
else if (pending) {
  /* 切换用的正常导入：**不搬**。旧版仍在跑，它的发件箱归它管；
   * 新库从零开始攒自己的。搬过来会导致同一批事件被两边各发一次。 */
  note('attention', `旧库 outbox 还有 ${pending} 条未投递 —— 故意不搬，避免同一事件双发。切换前应让旧版把它们发完`)
}

/* 正常导入写下切换标记。`--soak` 仍然只写 soak_import_at_ms，两个不要同时写。
 * loadSettings 见到 cutover_import_at_ms 才允许按配置关闸；
 * 没这个标记的库（空库、浸泡期从手机拉的库）一律强制只试跑。 */
if (!SOAK) {
  newDb.exec(`INSERT INTO meta (k,v) VALUES ('cutover_import_at_ms','${IMPORT_MS}')`)
}

newDb.exec(`INSERT INTO meta (k,v) VALUES ('imported_at_ms','${IMPORT_MS}')`)
newDb.exec(`INSERT INTO meta (k,v) VALUES ('imported_from','${OLD_PATH.replace(/'/g, "''")}')`)
newDb.exec('COMMIT')

report.counts = {
  事项: newDb.prepare('SELECT COUNT(*) n FROM items').get().n,
  时间线: newDb.prepare('SELECT COUNT(*) n FROM timeline').get().n,
  对端关系: newDb.prepare('SELECT COUNT(*) n FROM mobile_counterparts').get().n,
  手机墓碑: newDb.prepare('SELECT COUNT(*) n FROM mobile_tombstones').get().n,
}

/**
 * 浸泡对拍模式：把未投递的 outbox 一起搬过来。
 *
 * ## 为什么正常导入不搬，浸泡导入要搬
 *
 * 正常导入（切换用）不搬，理由写在上面：旧版仍在跑，搬过来会双发。
 * **那个理由在写下它的时候完全正确，但现在不成立了**——
 * `dryRunOnly` 写闸让新版根本没有 `put` 可调，双发在结构上不可能发生。
 *
 * 而不搬的代价，是浸泡对拍**根本没有东西可比**：
 * 浸泡期人在旧版里干活，新库的 outbox 一直是空的，
 * 「本该写什么」恒为空，比对脚本只会一天天打印「两边都空」。
 * 两边都空地「一致」一个月，什么也没证明。
 *
 * 搬过来之后，两版拿到**同一批待发变更**，
 * 新版的试跑下行 vs 旧版实际写的下行 —— 比的才是导出逻辑本身，
 * 那正是阶段 6 该验的东西。
 *
 * ## 列名要转
 *
 * 旧库 `at` 是 ISO 带时区的字符串，新库 `at_ms` 是毫秒整数。
 * 这类转换在这个项目里踩过一次（导出转了、摄取没转，只有真跑一圈才发现），
 * 所以**转不出来的行宁可丢掉并记进报告，也不塞一个 NaN 进去**。
 *
 * ## 新库会被永久钉成只试跑
 *
 * 带着一份重复 outbox 的库**永远不该写云盘**——写了就是双发。
 * 所以这里写一个 `soak_import_at_ms` 标记，
 * `main/src/sync-settings.ts` 见到它就强制 `dryRunOnly`，**无视配置里存的值**。
 * 这是结构保证不是提醒：想解开必须先把标记删掉，
 * 而那个动作等同于「这库不再是浸泡库了」——到那一步本来就该重新导一次。
 */
function soakOutbox() {
  const rows = oldDb.prepare('SELECT * FROM sync_outbox WHERE delivered = 0 ORDER BY id').all()
  const ins = newDb.prepare(
    'INSERT INTO sync_outbox (at_ms, event, item_id, payload, delivered) VALUES (?,?,?,?,0)')
  let moved = 0
  for (const r of rows) {
    const ms = Date.parse(r.at)
    if (!Number.isFinite(ms)) {
      note('lossy', `outbox #${r.id} 的时间「${r.at}」解不出毫秒 → 丢弃（不塞 NaN 进库）`)
      continue
    }
    ins.run(ms, r.event, r.item_id, r.payload)
    moved++
  }
  newDb.exec(`INSERT INTO meta (k,v) VALUES ('soak_import_at_ms','${IMPORT_MS}')`)
  note('attention',
    `浸泡模式：搬入 ${moved}/${rows.length} 条未投递 outbox。`
    + '新库已打上 soak_import 标记 —— **它将被永久钉成只试跑，写不了云盘**')
}

const line = s => console.log(s)
line('')
line('══ 导入完成 ══')
for (const [k, v] of Object.entries(report.counts)) line(`  ${k}: ${v}`)
line('')
if (report.attention.length) {
  line(`⚠ 需要你确认（${report.attention.length} 条）`)
  report.attention.forEach(m => line('   · ' + m))
  line('')
}
if (report.lossy.length) {
  line(`有损映射，原值已并进备注（${report.lossy.length} 条）`)
  report.lossy.slice(0, 12).forEach(m => line('   · ' + m))
  if (report.lossy.length > 12) line(`   … 另有 ${report.lossy.length - 12} 条`)
  line('')
}
if (report.moved.length) {
  line(`契约兼容读取（${report.moved.length} 条）`)
  report.moved.forEach(m => line('   · ' + m))
  line('')
}
line('下一步：node core/import/verify.mjs <旧库> <新库>')

oldDb.close()
newDb.close()
