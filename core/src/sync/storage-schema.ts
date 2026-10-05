/** 本地 schema 3；线协议的版本与它无关。新建和增量迁移使用相同定义。 */
export const V3_COLUMNS: Record<string, string> = {
  domain_updated_at_ms: 'INTEGER NOT NULL DEFAULT 0 CHECK (domain_updated_at_ms BETWEEN 0 AND 9007199254740991)',
  domain_updated_by: "TEXT NOT NULL DEFAULT 'pc' CHECK (domain_updated_by IN ('pc','sj'))",
  domain_asserted: 'INTEGER NOT NULL DEFAULT 0 CHECK (domain_asserted IN (0,1))',
  my_day_updated_at_ms: 'INTEGER NOT NULL DEFAULT 0 CHECK (my_day_updated_at_ms BETWEEN 0 AND 9007199254740991)',
  my_day_updated_by: "TEXT NOT NULL DEFAULT 'pc' CHECK (my_day_updated_by IN ('pc','sj'))",
  my_day_asserted: 'INTEGER NOT NULL DEFAULT 0 CHECK (my_day_asserted IN (0,1))',
  my_day_outbound_paused: 'INTEGER NOT NULL DEFAULT 0 CHECK (my_day_outbound_paused IN (0,1))',
}

export const V3_TABLES_SQL = `
CREATE TABLE sync_v2_snapshots (snapshot_id TEXT PRIMARY KEY, content TEXT NOT NULL, receipt TEXT NOT NULL);
CREATE TABLE sync_v2_entries (snapshot_id TEXT NOT NULL, section TEXT NOT NULL, entry_index INTEGER NOT NULL,
  result TEXT NOT NULL, PRIMARY KEY(snapshot_id, section, entry_index));
CREATE TABLE sync_v2_events (event_id TEXT PRIMARY KEY, content TEXT NOT NULL);
CREATE TABLE sync_v2_deliveries (delivery_id TEXT PRIMARY KEY, session_id TEXT NOT NULL,
  content TEXT NOT NULL, receipt TEXT, settled INTEGER NOT NULL DEFAULT 0);
CREATE TABLE sync_v2_paused (delivery_id TEXT PRIMARY KEY, pending TEXT NOT NULL, reason TEXT NOT NULL,
  resumed_delivery_id TEXT);
CREATE TABLE sync_v2_rejections (identity TEXT PRIMARY KEY, item_id TEXT NOT NULL, field TEXT,
  reason TEXT NOT NULL, evidence TEXT NOT NULL, handled INTEGER NOT NULL DEFAULT 0);
CREATE TABLE sync_v2_conflicts (identity TEXT PRIMARY KEY, item_id TEXT NOT NULL, field TEXT NOT NULL,
  evidence TEXT NOT NULL, handled INTEGER NOT NULL DEFAULT 0);
CREATE TABLE sync_v2_projection (delivery_id TEXT PRIMARY KEY, source_delivery_id TEXT NOT NULL, mapping TEXT NOT NULL);
CREATE TABLE sync_v2_hold (row_id INTEGER PRIMARY KEY);
CREATE TABLE sync_local_snooze (item_id TEXT NOT NULL, occurrence_ms INTEGER NOT NULL,
  remind_version INTEGER NOT NULL, snoozed_until INTEGER NOT NULL, PRIMARY KEY(item_id, occurrence_ms));
`
