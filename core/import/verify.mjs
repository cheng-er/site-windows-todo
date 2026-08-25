/* 对拍：旧库 vs 新库
 *
 *   node core/import/verify.mjs <旧库> <新库>
 *
 * 阶段 1 的出口验收就是这个脚本零差异。
 * 两库都以 read-only 打开。
 *
 * 口径：只比"应该原样保住"的东西。有意的映射（分类归并、严重度转码、
 * 旧列并进备注）不算差异——但它们必须能被反向解释，所以每一项都单独校验。
 */

import { DatabaseSync } from 'node:sqlite'

const [, , OLD_PATH, NEW_PATH] = process.argv
if (!OLD_PATH || !NEW_PATH) {
  console.error('用法: node core/import/verify.mjs <旧库> <新库>')
  process.exit(2)
}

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

/* 时间线：旧库里可能挂着孤儿行，导入时按外键丢弃了，所以比"有主的那部分" */
check('时间线条数（有主的）',
  oldDb.prepare('SELECT COUNT(*) n FROM timeline t WHERE EXISTS (SELECT 1 FROM items i WHERE i.id = t.item_id)').get().n,
  newDb.prepare('SELECT COUNT(*) n FROM timeline').get().n)

/* ── 2. 分布 ─────────────────────────────────────────────── */
check('类型分布',
  groupCount(oldDb, 'SELECT canonical_type k, COUNT(*) n FROM items GROUP BY 1 ORDER BY 1'),
  groupCount(newDb, 'SELECT canonical_type k, COUNT(*) n FROM items GROUP BY 1 ORDER BY 1'))

check('状态分布',
  groupCount(oldDb, 'SELECT canonical_status k, COUNT(*) n FROM items GROUP BY 1 ORDER BY 1'),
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
  if (o.canonical_status !== n.canonical_status) bump('canonical_status', id)
  if (o.created_at_ms !== n.created_at_ms) bump('created_at_ms', id)
  if ((o.status_updated_at_ms ?? o.created_at_ms) !== n.status_updated_at_ms) bump('status_updated_at_ms', id)
  if (jarr(o.photos) !== jarr(n.photos)) bump('photos', id)
  if (jarr(o.tags) !== jarr(n.tags)) bump('tags', id)
  if (norm(o.result) !== norm(n.result)) bump('result', id)
  if (norm(o.closed_at_ms) !== norm(n.closed_at_ms)) bump('closed_at_ms', id)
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

/* ── 输出 ────────────────────────────────────────────────── */
console.log('')
console.log('══ 对拍 ══')
oks.forEach(m => console.log('  [一致] ' + m))
if (warns.length) {
  console.log('')
  warns.forEach(m => console.log('  [有意转码] ' + m))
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
