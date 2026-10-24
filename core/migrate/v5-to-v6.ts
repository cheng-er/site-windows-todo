import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import type { Db } from '../src/db.ts'
import { migrateTablesDb, migrateTablesFile } from './add-local-tables.ts'

/** 契约 §三的 DDL；与 001-init.sql 逐字一致，由测试钉住。 */
export const V6_TABLES_SQL = `
-- 模板定义快照：按「规范化定义」哈希去重；笔记靠它解释旧字段，模板文件丢了也能显示
CREATE TABLE note_template_snapshots (
  def_hash        TEXT PRIMARY KEY CHECK (length(def_hash) = 64),
  template_id     TEXT NOT NULL,
  format          INTEGER NOT NULL CHECK (format >= 1),
  name            TEXT NOT NULL,
  definition      TEXT NOT NULL CHECK (json_valid(definition) AND json_type(definition) = 'object'),
  captured_at_ms  INTEGER NOT NULL
);

CREATE TABLE notes (
  id              TEXT PRIMARY KEY,
  template_id     TEXT NOT NULL,
  def_hash        TEXT NOT NULL REFERENCES note_template_snapshots(def_hash) ON DELETE RESTRICT,
  title           TEXT NOT NULL DEFAULT '' CHECK (length(title) <= 200),
  body            TEXT NOT NULL DEFAULT '' CHECK (length(body) <= 200000),
  props           TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(props) AND json_type(props) = 'object'),
  domain          TEXT NOT NULL DEFAULT 'work' CHECK (domain IN ('work','daily')),
  project_id      TEXT REFERENCES projects(id) ON DELETE RESTRICT,
  business_date   TEXT NOT NULL CHECK (business_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  revision        INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at_ms   INTEGER NOT NULL,
  updated_at_ms   INTEGER NOT NULL,
  created_by      TEXT NOT NULL CHECK (created_by IN ('ui','ai')),
  trashed_at_ms   INTEGER,
  purge_after_ms  INTEGER,
  CHECK ((trashed_at_ms IS NULL) = (purge_after_ms IS NULL))
);
CREATE INDEX idx_notes_tpl_updated ON notes (template_id, updated_at_ms DESC, id) WHERE trashed_at_ms IS NULL;
CREATE INDEX idx_notes_business    ON notes (business_date, id) WHERE trashed_at_ms IS NULL;
CREATE INDEX idx_notes_project     ON notes (project_id, updated_at_ms DESC) WHERE trashed_at_ms IS NULL AND project_id IS NOT NULL;
CREATE INDEX idx_notes_purge       ON notes (purge_after_ms) WHERE trashed_at_ms IS NOT NULL;

-- 关系：一条关系一行，双向展示由同一行推导；目标恰有一个
CREATE TABLE note_links (
  id               TEXT PRIMARY KEY,
  note_id          TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  rel              TEXT NOT NULL CHECK (rel IN ('action','about')),
  item_id          TEXT REFERENCES items(id) ON DELETE CASCADE,
  target_note_id   TEXT REFERENCES notes(id) ON DELETE CASCADE,
  source_block_id  TEXT CHECK (source_block_id IS NULL OR source_block_id GLOB 't-[a-z0-9][a-z0-9][a-z0-9][a-z0-9][a-z0-9][a-z0-9][a-z0-9][a-z0-9]'),
  created_at_ms    INTEGER NOT NULL,
  created_by       TEXT NOT NULL CHECK (created_by IN ('ui','ai')),
  batch_id         TEXT NOT NULL,
  CHECK ((item_id IS NULL) <> (target_note_id IS NULL)),
  CHECK (rel <> 'action' OR (item_id IS NOT NULL AND source_block_id IS NOT NULL)),
  CHECK (rel = 'action' OR source_block_id IS NULL),
  CHECK (target_note_id IS NULL OR target_note_id <> note_id)
);
CREATE UNIQUE INDEX uq_note_links_block ON note_links (note_id, source_block_id) WHERE source_block_id IS NOT NULL;
CREATE UNIQUE INDEX uq_note_links_item  ON note_links (note_id, rel, item_id) WHERE item_id IS NOT NULL;
CREATE UNIQUE INDEX uq_note_links_note  ON note_links (note_id, rel, target_note_id) WHERE target_note_id IS NOT NULL;
CREATE INDEX idx_note_links_item   ON note_links (item_id) WHERE item_id IS NOT NULL;
CREATE INDEX idx_note_links_target ON note_links (target_note_id) WHERE target_note_id IS NOT NULL;
CREATE INDEX idx_note_links_batch  ON note_links (batch_id);

-- 笔记审计：id 即操作顺序；与业务变更同一事务写入
CREATE TABLE note_edit_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  at_ms       INTEGER NOT NULL,
  source      TEXT NOT NULL CHECK (source IN ('ui','ai','maintenance')),
  batch_id    TEXT NOT NULL,
  op          TEXT NOT NULL CHECK (op IN ('create','update','trash','restore','purge',
                'template_adopt','template_switch','link_add','link_remove')),
  note_id     TEXT NOT NULL,             -- 不设外键：清理后仍留一行 purge 墓碑
  link_id     TEXT,                      -- link_add / link_remove 时必填
  field       TEXT,                      -- update 时必填：title | body | domain | projectId | businessDate | props.<key>
  old_value   TEXT,                      -- JSON 编码；生命周期操作为 NULL
  new_value   TEXT,
  rev_before  INTEGER,
  rev_after   INTEGER,
  session_id  TEXT,                      -- UI 编辑会话；用于合并自动保存
  meta        TEXT CHECK (meta IS NULL OR json_valid(meta)),   -- AI 的 provider / model 等
  CHECK (op NOT IN ('link_add','link_remove') OR link_id IS NOT NULL),
  CHECK (op <> 'update' OR field IS NOT NULL)
);
CREATE INDEX idx_note_editlog_note  ON note_edit_log (note_id, id);
CREATE INDEX idx_note_editlog_batch ON note_edit_log (batch_id, id);
CREATE INDEX idx_note_editlog_at    ON note_edit_log (at_ms);

-- 批次登记：UI 拆分与所有新路径的 AI 批次在这里登记，撤销协调器以此为准
CREATE TABLE op_batches (
  id              TEXT PRIMARY KEY,
  source          TEXT NOT NULL CHECK (source IN ('ui','ai')),
  kind            TEXT NOT NULL CHECK (kind IN ('note.split','ai')),
  at_ms           INTEGER NOT NULL,
  meta            TEXT CHECK (meta IS NULL OR json_valid(meta)),
  undone_at_ms    INTEGER,
  undo_batch_id   TEXT
);

-- 请求幂等：同键同内容返回原结果；同键异内容报错
CREATE TABLE request_keys (
  key           TEXT PRIMARY KEY CHECK (length(key) BETWEEN 8 AND 128),
  scope         TEXT NOT NULL,           -- 如 notes.create / notes.update / notes.split.commit
  request_hash  TEXT NOT NULL CHECK (length(request_hash) = 64),
  result        TEXT NOT NULL CHECK (json_valid(result)),
  batch_id      TEXT,
  at_ms         INTEGER NOT NULL
);
CREATE INDEX idx_request_keys_at ON request_keys (at_ms);
`
const step = { from: '5', to: '6', ddl: V6_TABLES_SQL,
  newTables: ['note_template_snapshots', 'notes', 'note_links', 'note_edit_log', 'op_batches', 'request_keys'] } as const

/** 调用方必须先完成可恢复备份；生产文件入口同时在事务内对拍旧数据。 */
export function migrateV5Db(db: Db): void { migrateTablesDb(db, step) }
export function migrateV5File(path: string, backupPath: string) { return migrateTablesFile(path, backupPath, step) }

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [path, backupPath] = process.argv.slice(2)
  if (!path || !backupPath) { console.error('用法：npm run db:migrate:v6 -- <schema5库> <全新备份路径>'); process.exitCode = 2 }
  else migrateV5File(path, backupPath).then(r => {
    console.log(`迁移成功；备份：${r.backupPath}`)
    for (const t of r.tables) console.log(`${t.name}：${t.before ?? '新表'} → ${t.after}`)
    console.log(`旧表旧列完整值对拍通过；schema_version：5 → ${r.schemaVersion}`)
  }).catch(e => { console.error(e); process.exitCode = 1 })
}
