/* 对拍：旧库 vs 新库
 *
 *   node core/import/verify.mjs <旧库> <新库> [--archive]
 *
 * 阶段 1 的出口验收就是这个脚本零差异。
 * 两库都以 read-only 打开。
 *
 * 口径：只比"应该原样保住"的东西。有意的映射（分类归并、严重度转码、
 * 旧列并进备注）不算差异——但它们必须能被反向解释，所以每一项都单独校验。
 *
 * `--archive`：新库是 `import.mjs --archive` 导出的。此时状态差异必须**逐条**
 * 解释为「归档改动」才放过：旧值是没做完的问题/任务、新值 DONE、四个版本戳原样、
 * 时间线恰有一条归档留痕、闭环时刻与留痕时刻**等于**导入规则算出的值（rules.mjs）；
 * 反过来，旧库里每条该归档的都必须真的归档了。outbox 逐行核对：只允许 --soak 按同一规则
 * 搬入的旧未投递行，事件 / item_id / payload / 时间一一对应。
 * 其余检查一条不放宽。不带这个参数时口径与参数处理都与原来完全相同。
 */

import { DatabaseSync } from 'node:sqlite'
import {
  TYPE_ALIAS, STATUS_ALIAS, ARCHIVE_TRACE, ARCHIVE_CLOSED_BY, isArchiveTarget as archiveRule,
  archiveClosedAtMs, archiveTraceText, planSoakOutbox,
} from './rules.mjs'

/* 参数处理：不带 --archive 时与 HEAD 逐字相同（位置参数取第 1、2 个，其余忽略）。
 * 带 --archive 时只是先把这一个参数拿掉（返工 r1 · F3）。 */
const ARCHIVE = process.argv.includes('--archive')
const [, , OLD_PATH, NEW_PATH] = process.argv.filter(a => a !== '--archive')
if (!OLD_PATH || !NEW_PATH) {
  console.error('用法: node core/import/verify.mjs <旧库> <新库>')
  process.exit(2)
}

/* 导入器先做契约兼容读取再判归档，这里照同一顺序；规则本身都在 rules.mjs */
const isArchiveTarget = o => ARCHIVE && archiveRule(
  TYPE_ALIAS[o.canonical_type] ?? o.canonical_type,
  STATUS_ALIAS[o.canonical_status] ?? o.canonical_status)

const ro = p => new DatabaseSync(`file:${p.replace(/\\/g, '/')}?mode=ro`, { open: true })
const oldDb = ro(OLD_PATH)
const newDb = ro(NEW_PATH)

const fails = []
const warns = []
const oks = []

const check = (name, expected, actual) => {
  const a = JSON.stringify(expected), b = JSON.stringify(actual)
  if (a === b) oks.push(`${name}：${a}`)
  else fails.push(`${name}\n      旧 ${a}\n      新 ${b}`)
}

const groupCount = (db, sql) =>
  Object.fromEntries(db.prepare(sql).all().map(r => [r.k ?? '(空)', r.n]))

/* ── 1. 条数 ─────────────────────────────────────────────── */
check('事项条数',
  oldDb.prepare('SELECT COUNT(*) n FROM items').get().n,
  newDb.prepare('SELECT COUNT(*) n FROM items').get().n)

check('对端关系条数',
  oldDb.prepare('SELECT COUNT(*) n FROM mobile_counterparts').get().n,
  newDb.prepare('SELECT COUNT(*) n FROM mobile_counterparts').get().n)

/* 归档模式下该被闭环的旧事项（不带 --archive 时恒为空） */
const archiveTargets = oldDb.prepare('SELECT * FROM items ORDER BY id').all().filter(isArchiveTarget)
const archiveIds = new Set(archiveTargets.map(o => o.id))

/* 时间线：旧库里可能挂着孤儿行，导入时按外键丢弃了，所以比"有主的那部分"。
 * 归档模式每条被闭环的事项多一条留痕，下面第 8 节逐条核对。 */
check(ARCHIVE ? '时间线条数（有主的 ＋ 归档留痕）' : '时间线条数（有主的）',
  oldDb.prepare('SELECT COUNT(*) n FROM timeline t WHERE EXISTS (SELECT 1 FROM items i WHERE i.id = t.item_id)').get().n
    + archiveIds.size,
  newDb.prepare('SELECT COUNT(*) n FROM timeline').get().n)

/* ── 2. 分布 ─────────────────────────────────────────────── */
check('类型分布',
  groupCount(oldDb, 'SELECT canonical_type k, COUNT(*) n FROM items GROUP BY 1 ORDER BY 1'),
  groupCount(newDb, 'SELECT canonical_type k, COUNT(*) n FROM items GROUP BY 1 ORDER BY 1'))

/* 归档模式：旧分布里被归档的那几条挪进 DONE 之后，必须和新分布完全相同 */
const oldStatusDist = groupCount(oldDb, 'SELECT canonical_status k, COUNT(*) n FROM items GROUP BY 1 ORDER BY 1')
for (const o of archiveTargets) {
  oldStatusDist[o.canonical_status] -= 1
  if (oldStatusDist[o.canonical_status] === 0) delete oldStatusDist[o.canonical_status]
  oldStatusDist['DONE'] = (oldStatusDist['DONE'] ?? 0) + 1
}
check(ARCHIVE ? '状态分布（旧分布按归档挪入 DONE 后）' : '状态分布',
  Object.fromEntries(Object.entries(oldStatusDist).toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
  groupCount(newDb, 'SELECT canonical_status k, COUNT(*) n FROM items GROUP BY 1 ORDER BY 1'))

check('来源分布',
  groupCount(oldDb, "SELECT COALESCE(NULLIF(created_by,''),'(空)') k, COUNT(*) n FROM items GROUP BY 1 ORDER BY 1"),
  groupCount(newDb, 'SELECT created_by k, COUNT(*) n FROM items GROUP BY 1 ORDER BY 1'))

/* ── 3. id 一一对应 ──────────────────────────────────────── */
const oldIds = new Set(oldDb.prepare('SELECT id FROM items').all().map(r => r.id))
const newIds = new Set(newDb.prepare('SELECT id FROM items').all().map(r => r.id))
const missing = [...oldIds].filter(x => !newIds.has(x))
const extra = [...newIds].filter(x => !oldIds.has(x))
if (missing.length) fails.push(`新库缺 ${missing.length} 条：${missing.slice(0, 5).join(', ')}`)
if (extra.length) fails.push(`新库多 ${extra.length} 条：${extra.slice(0, 5).join(', ')}`)
if (!missing.length && !extra.length) oks.push(`id 一一对应：${oldIds.size} 条`)

/* ── 4. 逐条比字段（应当原样保住的） ─────────────────────── */
const oldRows = new Map(oldDb.prepare('SELECT * FROM items').all().map(r => [r.id, r]))
const newRows = new Map(newDb.prepare('SELECT * FROM items').all().map(r => [r.id, r]))

const norm = v => (v === null || v === undefined || v === '' ? null : v)
const jarr = v => { try { return JSON.stringify(JSON.parse(v || '[]')) } catch { return '[]' } }

const fieldDiffs = new Map()
const bump = (f, id) => {
  if (!fieldDiffs.has(f)) fieldDiffs.set(f, [])
  fieldDiffs.get(f).push(id)
}

for (const [id, o] of oldRows) {
  const n = newRows.get(id)
  if (!n) continue
  if (norm(o.text) !== norm(n.text)) bump('text', id)
  if (o.canonical_type !== n.canonical_type) bump('canonical_type', id)
  /* 归档的那几条：状态与闭环时刻在第 8 节按「归档改动」逐条核对，这里不比 */
  if (!archiveIds.has(id) && o.canonical_status !== n.canonical_status) bump('canonical_status', id)
  if (o.created_at_ms !== n.created_at_ms) bump('created_at_ms', id)
  if ((o.status_updated_at_ms ?? o.created_at_ms) !== n.status_updated_at_ms) bump('status_updated_at_ms', id)
  if (jarr(o.photos) !== jarr(n.photos)) bump('photos', id)
  if (jarr(o.tags) !== jarr(n.tags)) bump('tags', id)
  if (norm(o.result) !== norm(n.result)) bump('result', id)
  if (!archiveIds.has(id) && norm(o.closed_at_ms) !== norm(n.closed_at_ms)) bump('closed_at_ms', id)
  if (norm(o.sj_last_status) !== norm(n.sj_last_status)) bump('sj_last_status', id)
  if (String(o.business_date).slice(0, 10) !== n.business_date) bump('business_date', id)
}
if (fieldDiffs.size) {
  for (const [f, ids] of fieldDiffs) fails.push(`字段 ${f} 有 ${ids.length} 条不一致：${ids.slice(0, 3).join(', ')}`)
} else {
  oks.push('逐条字段比对：text / 类型 / 状态 / 各时间戳 / 照片 / 标签 / 闭环 / 业务日 全部一致')
}

/* ── 5. 照片：总张数与路径集合必须完全相同 ───────────────── */
const photoSet = db => {
  const out = []
  for (const r of db.prepare("SELECT photos FROM items WHERE photos IS NOT NULL AND photos <> '' AND photos <> '[]'").all()) {
    try { out.push(...JSON.parse(r.photos)) } catch { /* 忽略坏 JSON，下面条数会对不上 */ }
  }
  return out.sort()
}
const po = photoSet(oldDb), pn = photoSet(newDb)
check('照片总张数', po.length, pn.length)
if (JSON.stringify(po) !== JSON.stringify(pn)) fails.push('照片路径集合不一致')
else oks.push(`照片路径集合一致：${po.length} 张`)

/* ── 6. 有意映射的反向校验（这些"不一样"是对的，但必须解释得通） ── */
const cat = groupCount(newDb, 'SELECT COALESCE(category,\'(空)\') k, COUNT(*) n FROM items GROUP BY 1 ORDER BY 1')
const badCat = newDb.prepare(
  "SELECT COUNT(*) n FROM items WHERE canonical_type='SITE_ISSUE' AND (category IS NULL OR category NOT IN ('安全','质量','进度','协调'))").get().n
if (badCat) fails.push(`有 ${badCat} 条问题的分类不在契约四值内 —— 同步引擎会发出非法分类`)
else oks.push(`问题分类全部落在契约四值内：${JSON.stringify(cat)}`)

const noteCarry = newDb.prepare("SELECT COUNT(*) n FROM items WHERE note IS NOT NULL AND note <> ''").get().n
const oldHadExtra = oldDb.prepare(
  `SELECT COUNT(*) n FROM items WHERE
     COALESCE(NULLIF(owner,''),NULLIF(assigner,''),NULLIF(biz_type,''),
              NULLIF(site_area,''),NULLIF(next_action,''),NULLIF(planned_date,'')) IS NOT NULL
     OR (canonical_type='SITE_ISSUE' AND category NOT IN ('安全','质量','进度','协调'))`).get().n
check('旧列并进备注的条数', oldHadExtra, noteCarry)

const sev = groupCount(newDb, "SELECT COALESCE(severity,'(空)') k, COUNT(*) n FROM items GROUP BY 1 ORDER BY 1")
const oldSev = groupCount(oldDb, "SELECT COALESCE(NULLIF(severity,''),'(空)') k, COUNT(*) n FROM items GROUP BY 1 ORDER BY 1")
warns.push(`严重度转码：旧 ${JSON.stringify(oldSev)} → 新 ${JSON.stringify(sev)}`)

const pri = groupCount(newDb, "SELECT COALESCE(priority,'普通') k, COUNT(*) n FROM items GROUP BY 1 ORDER BY 1")
const oldPri = groupCount(oldDb, "SELECT COALESCE(NULLIF(priority,''),'(空)') k, COUNT(*) n FROM items GROUP BY 1 ORDER BY 1")
warns.push(`优先级转码：旧 ${JSON.stringify(oldPri)} → 新 ${JSON.stringify(pri)}`)

/* ── 7. 新库自身的完整性 ─────────────────────────────────── */
const fk = newDb.prepare('PRAGMA foreign_key_check').all()
if (fk.length) fails.push(`外键检查有 ${fk.length} 条违反`)
else oks.push('外键检查通过')

const integrity = newDb.prepare('PRAGMA integrity_check').get()
if (integrity.integrity_check !== 'ok') fails.push(`完整性检查：${integrity.integrity_check}`)
else oks.push('完整性检查通过')

/* 曾经这里比 items_fts 的条数。FTS5 已于 2026-08-22 从 schema 删除
 * （trigram 搜不到 2 字中文，见 001-init.sql 末段），所以改成反向断言：
 * 库里不该再有任何 FTS 残留——否则说明用的是旧 schema 建的库。 */
const leftover = newDb.prepare(
  "SELECT COUNT(*) n FROM sqlite_master WHERE name LIKE 'items_fts%' OR name LIKE '%_fts_a%'").get().n
if (leftover) fails.push(`新库里还有 ${leftover} 个 FTS 残留对象 —— 大概率是用旧 schema 建的`)
else oks.push('无 FTS5 残留（已按新 schema 建库）')

/* ── 8. 归档改动（只在 --archive 下）──────────────────────────
 * 每条状态差异都要解释得通；解释不通的照样算差异。 */
const archiveNotes = []
if (ARCHIVE) {
  const archiveFails = []
  const traceRows = newDb.prepare('SELECT item_id, at_ms, action, content, event_id FROM timeline WHERE content LIKE ?')
    .all(`${ARCHIVE_TRACE}%`)
  const tracesByItem = new Map()
  for (const t of traceRows) {
    if (!tracesByItem.has(t.item_id)) tracesByItem.set(t.item_id, [])
    tracesByItem.get(t.item_id).push(t)
  }
  for (const id of tracesByItem.keys()) {
    if (!archiveIds.has(id)) archiveFails.push(`${id} 不该归档却有归档留痕`)
  }

  for (const o of archiveTargets) {
    const n = newRows.get(o.id)
    if (!n) continue                                   // 缺条已在第 3 节报过
    const why = []
    /* 闭环时刻与留痕时刻必须**等于**导入规则算出的值，差 1 毫秒也算差异（返工 r1 · F1） */
    const expectMs = archiveClosedAtMs(o)
    const fromStatus = STATUS_ALIAS[o.canonical_status] ?? o.canonical_status
    if (n.canonical_status !== 'DONE') why.push(`状态应为 DONE，实际 ${n.canonical_status}`)
    if (n.status_updated_at_ms !== (o.status_updated_at_ms ?? o.created_at_ms)) why.push('status_updated_at_ms 被改动')
    if (n.updated_at_ms !== (o.updated_at_ms ?? o.created_at_ms)) why.push('updated_at_ms 被改动')
    if (norm(n.due_updated_at_ms) !== norm(o.due_updated_at_ms)) why.push('due_updated_at_ms 被改动')
    if (norm(n.remind_updated_at_ms) !== norm(o.remind_updated_at_ms)) why.push('remind_updated_at_ms 被改动')
    if (expectMs === null) why.push('旧数据没有可用时间戳，导入器本应拒绝导入')
    if (n.closed_at_ms !== expectMs) why.push(`closed_at_ms 应为 ${expectMs}，实际 ${n.closed_at_ms}`)
    if (n.closed_by !== ARCHIVE_CLOSED_BY) why.push(`closed_by 应为 ${ARCHIVE_CLOSED_BY}，实际 ${n.closed_by}`)
    const traces = tracesByItem.get(o.id) ?? []
    if (traces.length !== 1) why.push(`归档留痕应恰有 1 条，实际 ${traces.length}`)
    else {
      const t = traces[0]
      if (t.action !== 'status') why.push(`留痕 action 应为 status，实际 ${t.action}`)
      if (t.at_ms !== expectMs) why.push(`留痕时刻应为 ${expectMs}，实际 ${t.at_ms}`)
      if (t.content !== archiveTraceText(fromStatus)) why.push(`留痕正文应为「${archiveTraceText(fromStatus)}」，实际「${t.content}」`)
      if (t.event_id !== null) why.push('留痕不该带 event_id')
    }
    if (why.length) archiveFails.push(`${o.id}：${why.join('；')}`)
    else archiveNotes.push(`${o.id} ${o.canonical_type} ${o.canonical_status} → DONE（closed_at_ms ${n.closed_at_ms}，版本戳原样）`)
  }

  /* outbox 逐行核对（返工 r1 · F2 / F4）：
   * 归档本身一行都不写；有 soak 标记时，只允许按导入器同一规则（rules.mjs 的 planSoakOutbox，
   * 解析不出时间的行丢弃）从旧库未投递行搬来的那几行，按 id 顺序一一对应。 */
  const soak = newDb.prepare("SELECT 1 FROM meta WHERE k = 'soak_import_at_ms'").get()
  const expectRows = soak
    ? planSoakOutbox(oldDb.prepare('SELECT * FROM sync_outbox WHERE delivered = 0 ORDER BY id').all()).move
    : []
  const gotRows = newDb.prepare('SELECT at_ms, event, item_id, payload, delivered FROM sync_outbox ORDER BY id').all()
  if (gotRows.length !== expectRows.length) {
    archiveFails.push(`outbox 应为 ${expectRows.length} 行（${soak ? '仅 --soak 按规则搬入的旧未投递行' : '归档不写 outbox'}），实际 ${gotRows.length}`)
  }
  for (let i = 0; i < Math.min(gotRows.length, expectRows.length); i++) {
    const e = expectRows[i], g = gotRows[i]
    const bad = ['at_ms', 'event', 'item_id', 'payload', 'delivered'].filter(k => e[k] !== g[k])
    if (bad.length) {
      archiveFails.push(`outbox：soak 队列第 ${i + 1} 行不一致：${bad.map(k => `${k} 应为 ${JSON.stringify(e[k])}，实际 ${JSON.stringify(g[k])}`).join('；')}`)
    }
  }
  const gotOutbox = gotRows.length

  if (archiveFails.length) archiveFails.forEach(m => fails.push('归档改动解释不通：' + m))
  else oks.push(`归档改动逐条解释通过：${archiveTargets.length} 条，outbox ${gotOutbox} 行${soak ? '（逐行等于 --soak 按规则搬入的旧行）' : ''}`)
}

/* ── 输出 ────────────────────────────────────────────────── */
console.log('')
console.log('══ 对拍 ══')
oks.forEach(m => console.log('  [一致] ' + m))
if (warns.length) {
  console.log('')
  warns.forEach(m => console.log('  [有意转码] ' + m))
}
if (archiveNotes.length) {
  console.log('')
  archiveNotes.forEach(m => console.log('  [归档改动] ' + m))
}
if (fails.length) {
  console.log('')
  fails.forEach(m => console.log('  [差异] ' + m))
  console.log('')
  console.log(`✗ ${fails.length} 处差异 —— 阶段 1 不通过`)
  process.exit(1)
}
console.log('')
console.log('✓ 零差异 —— 阶段 1 出口验收通过')

oldDb.close()
newDb.close()
