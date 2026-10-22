-- ============================================================
-- 工程记录 · schema v6
-- 2026-08-22 ｜ 阶段 1 建立 v1
-- 2026-09-28 ｜ P1 批次 2 升到 v2
-- 2026-10-02 ｜ P4-2 电脑同步协议 v2 升到本地 schema v3（items 39 列）
-- 2026-10-15 ｜ 四象限手动「紧急」标记升到 v4（items 40 列）
--
-- 从旧库 schema 2.4 收敛而来。旧库 items 有 47 列，v1 收敛到 31 列，v2 为 32 列。
-- （早先估的"26 列"偏乐观：协议要求的 promote 四件套、同步用的
--   sync_rev / sj_last_status、以及原型新增的 note / my_day_date /
--   repeat_rule 都得占位，实际收敛到 31。数字以本文件为准。）
--
-- v2 相对 v1 只加了一列：items.domain（归属：'work' 工程 / 'daily' 日常），
-- 在 1.1 下归属留本地；问题（SITE_ISSUE）一律归工程，由列级 CHECK 兜底。
-- 已有的 v1 库不会被自动升级：程序打开时版本不对就拒开，
-- 要用 `npm run db:migrate -- <库路径> [--dry-run]` 单独迁移（core/migrate/v1-to-v2.ts）。
-- v1→v2 永久使用 002-frozen-v2.sql；该步完成后仍需独立升级到 v3。
-- v3 新增归属/安排日独立版本、作者与主张，及会话/回执/暂停/拒绝等存储。
-- schema 2 用 `npm run db:migrate:v3 -- <库路径> <全新备份路径>`，先备份，事务内迁移与对拍。
-- 新字段仅在协商激活的 2.0 会话发送；本地 schema 号与线协议号独立。
-- v3 结构冻结在 003-frozen-v3.sql。v4 只加一列 items.manual_urgent（电脑本地，不同步），
-- schema 3 用 `npm run db:migrate:v4 -- <库路径> <全新备份路径>`，同样先备份、事务内迁移与对拍；
-- 迁移用 ALTER TABLE ADD COLUMN 追加到表尾，列定义与下面那一行逐字一致（core/migrate/v3-to-v4.ts）。
--
-- 上位约束：site-windows-r2\设计\契约\02-数据字典（现行）.md、03-同步协议（现行）.md
-- 凡标「协议」的列，取值与语义由契约决定，不得自行改动。
-- ============================================================

PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

-- ── 事项 ────────────────────────────────────────────────────
CREATE TABLE items (
  id                    TEXT PRIMARY KEY,

  -- 协议：三类型 / 三状态，CR-099 永久定版
  canonical_type        TEXT NOT NULL CHECK (canonical_type IN ('SITE_ISSUE','WORK_TASK','WORK_NOTE')),
  canonical_status      TEXT NOT NULL CHECK (canonical_status IN ('OPEN','FOLLOW_UP','DONE')),
  -- 旧库另存了 item_type / status 两列 legacy 投影。
  -- 这里不存：契约写明三类三状态与 legacy 1:1 双向可逆，导出时现算即可，
  -- 存两份只会给"两列不一致"留后门。
  text                  TEXT NOT NULL DEFAULT '',
  business_date         TEXT NOT NULL,               -- YYYY-MM-DD
  created_by            TEXT NOT NULL DEFAULT 'pc',  -- 'pc' | 'sj'

  -- 协议：时间戳一律只存毫秒。旧库同时存 ISO 文本与 ms 两份，
  -- ISO 可由 ms + 时区现算，存两份同样是给不一致留后门。
  created_at_ms         INTEGER NOT NULL,
  updated_at_ms         INTEGER NOT NULL,
  status_updated_at_ms  INTEGER NOT NULL,            -- 生命周期版本，独立于 updated_at_ms

  -- 协议：截止与提醒，各自带独立版本戳（字段级 LWW）
  due_at                TEXT,                        -- YYYY-MM-DD
  due_updated_at_ms     INTEGER,
  remind_at             TEXT,                        -- ISO8601
  remind_updated_at_ms  INTEGER,

  -- 协议：照片。JSON 数组。
  -- 注意历史数据有两种形态：`附件/历史/xxx.jpg`（19 条）与
  -- `{业务日}/原图/{recordId}/{file}`（62 条，契约规范形态）。
  -- 导入时原样保留，不强行规范化——那些老文件确实躺在老路径上。
  photos                TEXT NOT NULL DEFAULT '[]',

  -- 协议：问题分类，SITE_ISSUE 必填且只能是四值之一
  category              TEXT CHECK (category IS NULL OR category IN ('安全','质量','进度','协调')),

  -- 协议：闭环
  result                TEXT,
  closed_at_ms          INTEGER,
  closed_by             TEXT,

  -- 协议：升格。生产库里 4 列全空、从未使用过，但 promote 是协议的下行事件之一，
  -- 实现必须支持，所以留列。UI 不给入口。
  promoted_to           TEXT,
  promoted_from         TEXT,
  origin_ref            TEXT,
  archived              INTEGER NOT NULL DEFAULT 0,

  -- 同步内部
  sync_rev              INTEGER NOT NULL DEFAULT 0,
  sj_last_status        TEXT,                        -- 对端状态镜像，判断要不要下发

  -- ── 以下为电脑本地字段，不进同步，可自由改设计 ──
  severity              TEXT CHECK (severity IS NULL OR severity IN ('high','mid','low')),
  priority              TEXT CHECK (priority IS NULL OR priority IN ('high')),
  tags                  TEXT NOT NULL DEFAULT '[]',  -- JSON 数组
  next_steps            TEXT NOT NULL DEFAULT '[]',  -- JSON [{id,text,done}]
  note                  TEXT,                        -- 备注
  my_day_date           TEXT,                        -- 安排日（哪天做这件事）；普通日期，不自动失效
  repeat_rule           TEXT,                        -- JSON，如 {"kind":"weekly"}；不同步
  -- 归属（v2 新增）：'work' 工程 / 'daily' 日常，界面再显示成中文。问题一律归工程。
  domain                TEXT NOT NULL DEFAULT 'work' CHECK (domain IN ('work','daily') AND (canonical_type <> 'SITE_ISSUE' OR domain = 'work')),
  domain_updated_at_ms INTEGER NOT NULL DEFAULT 0 CHECK (domain_updated_at_ms BETWEEN 0 AND 9007199254740991),
  domain_updated_by TEXT NOT NULL DEFAULT 'pc' CHECK (domain_updated_by IN ('pc','sj')),
  domain_asserted INTEGER NOT NULL DEFAULT 0 CHECK (domain_asserted IN (0,1)),
  my_day_updated_at_ms INTEGER NOT NULL DEFAULT 0 CHECK (my_day_updated_at_ms BETWEEN 0 AND 9007199254740991),
  my_day_updated_by TEXT NOT NULL DEFAULT 'pc' CHECK (my_day_updated_by IN ('pc','sj')),
  my_day_asserted INTEGER NOT NULL DEFAULT 0 CHECK (my_day_asserted IN (0,1)),
  my_day_outbound_paused INTEGER NOT NULL DEFAULT 0 CHECK (my_day_outbound_paused IN (0,1)),
  -- 手动标紧急（v4 新增）：四象限里截止日之外的另一条紧急来源；不改截止日、不同步、不抬任何戳
  manual_urgent INTEGER NOT NULL DEFAULT 0 CHECK (manual_urgent IN (0,1))
);

CREATE INDEX idx_items_type_status ON items (canonical_type, canonical_status);
CREATE INDEX idx_items_due         ON items (due_at) WHERE due_at IS NOT NULL;
CREATE INDEX idx_items_business    ON items (business_date);
CREATE INDEX idx_items_myday       ON items (my_day_date) WHERE my_day_date IS NOT NULL;
CREATE INDEX idx_items_updated     ON items (updated_at_ms);

-- ── 时间线（事项流水，取证用） ──────────────────────────────
CREATE TABLE timeline (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id   TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  at_ms     INTEGER NOT NULL,
  action    TEXT NOT NULL,      -- create | status | note | append_photo | due | remind | delay
  content   TEXT NOT NULL DEFAULT '',
  event_id  TEXT                -- 同步事件去重用
);
CREATE INDEX idx_timeline_item ON timeline (item_id, at_ms);

-- ── 同步发件箱 ──────────────────────────────────────────────
CREATE TABLE sync_outbox (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  at_ms      INTEGER NOT NULL,
  event      TEXT NOT NULL,      -- create|due|close|status|promote|remind|delete
  item_id    TEXT NOT NULL,
  payload    TEXT NOT NULL,      -- JSON
  delivered  INTEGER NOT NULL DEFAULT 0,
  event_id TEXT
);
CREATE INDEX idx_outbox_pending ON sync_outbox (delivered, at_ms);

-- ── 对端关系与墓碑（协议要求，撑过 outbox 修剪） ────────────
CREATE TABLE mobile_counterparts (
  local_item_id   TEXT PRIMARY KEY,
  mobile_item_id  TEXT NOT NULL,
  observed_at_ms  INTEGER NOT NULL,
  source          TEXT
);

CREATE TABLE mobile_tombstones (
  item_id          TEXT PRIMARY KEY,
  local_item_id    TEXT,
  deleted_at_ms    INTEGER NOT NULL,
  origin           TEXT,
  last_known_type  TEXT
);

-- ── 提醒触发账本（不同步，各端各记） ────────────────────────
CREATE TABLE reminder_fired (
  item_id    TEXT NOT NULL,
  remind_at  TEXT NOT NULL,
  fired_ms   INTEGER NOT NULL,
  PRIMARY KEY (item_id, remind_at)
);

-- ── 保存的筛选（本地，不同步） ──────────────────────────────
CREATE TABLE saved_filters (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  filter      TEXT NOT NULL,      -- JSON
  sort_order  INTEGER NOT NULL DEFAULT 0
);

-- ── 审计：每一次字段级改动 ──────────────────────────────────
CREATE TABLE edit_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  at_ms      INTEGER NOT NULL,
  source     TEXT NOT NULL,       -- ui | sync | import | maintenance
  item_id    TEXT,
  field      TEXT,
  op         TEXT,
  old_value  TEXT,
  new_value  TEXT,
  result     TEXT,
  batch_id   TEXT
);
CREATE INDEX idx_editlog_item ON edit_log (item_id, at_ms);
CREATE INDEX idx_editlog_at   ON edit_log (at_ms);

-- ── 元数据 ──────────────────────────────────────────────────
CREATE TABLE meta (
  k TEXT PRIMARY KEY,
  v TEXT NOT NULL
);

INSERT INTO meta (k, v) VALUES
  ('schema_version',   '6'),
  ('protocol_version', '1.1'),
  ('contract_version', '2');

-- ── 全文搜索：没有 ────────────────────────────────────────────
--
-- 曾经这里有一张 FTS5 虚表（tokenize='trigram'）加 3 个触发器。**已删除。**
--
-- 原因（2026-08-22 实测，Node 24.15 / SQLite 3.51.3，96 条真实数据）：
--   trigram 要求 ≥3 字符，2 字中文一律搜不到。
--
--     查询       FTS5    LIKE
--     安全隐患     2       2
--     安全         0       3
--     质量         0       6      ← 「安全/质量/进度/协调」正是四个 category 值
--     整改         0       5
--     未           0      14
--
--   而 2 字是中文查询里最常见的长度。这不是调参能解决的，是 tokenizer 的硬下限。
--
-- 代价对比：
--   LIKE '%x%' 全表扫 96 条 → 1000 次查询共 20 ms（0.02 ms/次）。
--   十年后几千条仍是微秒级。
--   而 FTS5 的影子表 + 3 个触发器是整份 schema 里最容易变脏的部分——
--   触发器与主表失同步是 SQLite FTS5 的经典故障，不好肉眼定位、不好手改。
--
-- 退路：将来数据量真涨到 LIKE 慢了，FTS5 可以从现有 items 表重建，不丢数据。
--       现在删是最便宜的时点——schema 还没上过生产。
--
-- 搜索实现：core/service 里一句
--   SELECT … FROM items WHERE text LIKE '%'||?||'%' OR COALESCE(note,'') LIKE '%'||?||'%'
-- 注意：LIKE '%x%' 用不上任何索引，这是有意接受的，不要为它加索引（加了也不生效）。

CREATE UNIQUE INDEX idx_outbox_event_id ON sync_outbox(event_id);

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
CREATE TABLE sync_local_snooze (item_id TEXT NOT NULL, occurrence_ms INTEGER NOT NULL,
  remind_version INTEGER NOT NULL, snoozed_until INTEGER NOT NULL, PRIMARY KEY(item_id, occurrence_ms));
CREATE TABLE sync_v2_hold (row_id INTEGER PRIMARY KEY);

-- 工程（本地表，不进同步）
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

-- 笔记（本地表，不进同步；依赖工程表）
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
