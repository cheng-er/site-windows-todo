import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import type { Db } from '../src/db.ts'
import { migrateTablesDb, migrateTablesFile } from './add-local-tables.ts'

/** 契约 §三的 DDL；与 001-init.sql 逐字一致，由测试钉住。 */
export const V5_TABLES_SQL = `
CREATE TABLE projects (
  id              TEXT PRIMARY KEY,
  name            TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 60),
  name_key        TEXT NOT NULL,         -- trim + 小写，用于重名判断
  sort_order      INTEGER NOT NULL DEFAULT 0,
  created_at_ms   INTEGER NOT NULL,
  updated_at_ms   INTEGER NOT NULL,
  archived_at_ms  INTEGER
);
CREATE UNIQUE INDEX uq_projects_name_active ON projects (name_key) WHERE archived_at_ms IS NULL;

-- 每条事项零或一个工程；事项删除时关系随之删除；工程有引用时不能硬删
CREATE TABLE item_projects (
  item_id        TEXT PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
  project_id     TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  updated_at_ms  INTEGER NOT NULL
);
CREATE INDEX idx_item_projects_project ON item_projects (project_id);
`
const step = { from: '4', to: '5', ddl: V5_TABLES_SQL,
  newTables: ['projects', 'item_projects'] } as const

/** 调用方必须先完成可恢复备份；生产文件入口同时在事务内对拍旧数据。 */
export function migrateV4Db(db: Db): void { migrateTablesDb(db, step) }
export function migrateV4File(path: string, backupPath: string) { return migrateTablesFile(path, backupPath, step) }

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [path, backupPath] = process.argv.slice(2)
  if (!path || !backupPath) { console.error('用法：npm run db:migrate:v5 -- <schema4库> <全新备份路径>'); process.exitCode = 2 }
  else migrateV4File(path, backupPath).then(r => {
    console.log(`迁移成功；备份：${r.backupPath}`)
    for (const t of r.tables) console.log(`${t.name}：${t.before ?? '新表'} → ${t.after}`)
    console.log(`旧表旧列完整值对拍通过；schema_version：4 → ${r.schemaVersion}`)
  }).catch(e => { console.error(e); process.exitCode = 1 })
}
