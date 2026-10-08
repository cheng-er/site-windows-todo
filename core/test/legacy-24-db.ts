/* 旧应用 schema 2.4 形态的库——`db:import`（core/import/import.mjs）原本支持的格式。
 *
 * 形态依据（交付说明里也有写）：
 *   - import.mjs 实际读取的表与列：items 全列（`SELECT *`，其中 owner /
 *     assigner / biz_type / site_area / next_action / planned_date 会并进备注）、
 *     timeline(id,item_id,at 文本 ISO,action,content,event_id)、
 *     mobile_counterparts、mobile_tombstones、sync_outbox(at 文本,delivered)；
 *   - 代际标记的反面：没有 meta 表（也就没有 meta.schema_version）、
 *     items 没有 my_day_date——这两条是新代才有的，不能出现在 2.4 形态里；
 *   - 合成结构与 core/test/import-archive.test.ts 的 LEGACY_SCHEMA 一致
 *     （那份是预演时按真实旧库 96 条数据普查出来的列集合）。
 *
 * 本文件不以 `.test.ts` 结尾，不会被 `node --test core/test/*.test.ts` 当成测试跑。
 */

import { openDb } from '../src/db.ts'

export const LEGACY_24_SCHEMA = `
CREATE TABLE items (
  id TEXT PRIMARY KEY, canonical_type TEXT, canonical_status TEXT, text TEXT,
  business_date TEXT, created_at TEXT, created_by TEXT,
  created_at_ms INTEGER, updated_at_ms INTEGER, status_updated_at_ms INTEGER,
  due_at TEXT, due_updated_at_ms INTEGER, remind_at TEXT, remind_updated_at_ms INTEGER,
  category TEXT, severity TEXT, priority TEXT,
  photos TEXT, tags TEXT, next_steps TEXT, result TEXT, closed_at_ms INTEGER, closed_by TEXT,
  sync_rev INTEGER, sj_last_status TEXT,
  owner TEXT, assigner TEXT, biz_type TEXT, site_area TEXT, next_action TEXT, planned_date TEXT
);
CREATE TABLE timeline (id INTEGER PRIMARY KEY, item_id TEXT, at TEXT, action TEXT, content TEXT, event_id TEXT);
CREATE TABLE mobile_counterparts (local_item_id TEXT, mobile_item_id TEXT, observed_at_ms INTEGER, source TEXT);
CREATE TABLE mobile_tombstones (item_id TEXT, local_item_id TEXT, deleted_at_ms INTEGER, origin TEXT, last_known_type TEXT);
CREATE TABLE sync_outbox (id INTEGER PRIMARY KEY, at TEXT, event TEXT, item_id TEXT, payload TEXT, delivered INTEGER);
`

/** 在 `path` 建一个 schema 2.4 形态的旧库并放入最小代表数据，然后关闭。 */
export function makeLegacy24Db(path: string): void {
  const db = openDb(path)
  try {
    db.exec(LEGACY_24_SCHEMA)
    const t0 = 1_787_000_000_000
    db.run(
      `INSERT INTO items (id, canonical_type, canonical_status, text, business_date, created_at, created_by,
         created_at_ms, updated_at_ms, status_updated_at_ms,
         due_at, due_updated_at_ms, remind_at, remind_updated_at_ms,
         category, severity, priority, photos, tags, next_steps, result, closed_at_ms, closed_by,
         sync_rev, sj_last_status, owner, assigner, biz_type, site_area, next_action, planned_date)
       VALUES (?,?,?,?, '2026-08-18', '2026-08-18T09:00:00+08:00', ?,
         ?,?,?, ?,?,?,?, ?, ?, ?, '[]', '[]', '[]', ?, ?, ?, 1, '未处理', ?, '', '', '', ?, ?)`,
      /* 一条开着的问题（带旧专有列 owner/planned_date）、一条已闭环任务、一条记录 */
      'l24-issue', 'SITE_ISSUE', 'OPEN', '脚手架连墙件缺失', 'sj',
      t0, t0 + 5000, t0,
      '2026-08-25', t0 + 3000, '2026-08-24T01:00:00.000Z', t0 + 3000,
      '安全', '较大', '督办', '', 0, '',
      '张工', '明日复查', '2026-08-20',
    )
    db.run(
      `INSERT INTO items (id, canonical_type, canonical_status, text, business_date, created_at, created_by,
         created_at_ms, updated_at_ms, status_updated_at_ms, closed_at_ms, closed_by, sync_rev)
       VALUES ('l24-task', 'WORK_TASK', 'DONE', '复核混凝土记录', '2026-08-18',
         '2026-08-18T09:00:00+08:00', 'pc', ?, ?, ?, ?, 'sj', 1)`,
      t0 + 40000, t0 + 45000, t0 + 45000, t0 + 45000,
    )
    db.run(
      `INSERT INTO items (id, canonical_type, canonical_status, text, business_date, created_at,
         created_at_ms, updated_at_ms, status_updated_at_ms, sync_rev)
       VALUES ('l24-note', 'WORK_NOTE', 'OPEN', '今日浇筑三层顶板', '2026-08-18',
         '2026-08-18T09:00:00+08:00', ?, ?, 0, 1)`,
      t0 + 60000, t0 + 61000,
    )
    db.run("INSERT INTO timeline (item_id, at, action, content) VALUES ('l24-issue', '2026-08-18T09:00:00+08:00', 'create', '创建')")
    db.run("INSERT INTO mobile_counterparts VALUES ('l24-issue', 'sj-8f2', ?, 'uplink')", t0)
    db.run("INSERT INTO sync_outbox (at, event, item_id, payload, delivered) VALUES ('2026-08-18T09:10:00.000+08:00', 'close', 'l24-task', '{\"closed_by\":\"pc\"}', 1)")
  } finally {
    db.close()
  }
}
