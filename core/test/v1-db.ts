/* 测试脚手架：schema v1 的库 ＋ domain 约束的共用断言
 *
 * v1 的库用**冻结的 v1 建表脚本**建（`fixtures/schema-v1-001-init.sql`，
 * 来自 `git show 787b09b:core/schema/001-init.sql`），不从当前的 001-init.sql 倒推——
 * 那份已经是 v2 了。数据挑有代表性的：三种类型都有；问题带分类、严重度；
 * 有备注、步骤、照片（两种路径形态）、标签、截止 / 提醒 / 我的一天、重复规则、已闭环的；
 * 其余各表也都放几行，好让「其他表行数一致」有东西可比。
 *
 * 本文件不以 `.test.ts` 结尾，不会被 `node --test core/test/*.test.ts` 当成测试跑。
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { openDb, type Db } from '../src/db.ts'

export const V1_SCHEMA = readFileSync(
  fileURLToPath(new URL('./fixtures/schema-v1-001-init.sql', import.meta.url)), 'utf8',
)
export const V2_SCHEMA = readFileSync(
  fileURLToPath(new URL('../schema/002-frozen-v2.sql', import.meta.url)), 'utf8',
)

type Val = string | number | null

function insert(db: Db, table: string, row: Record<string, Val>): void {
  const cols = Object.keys(row)
  db.run(
    `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
    ...cols.map(c => row[c] as Val),
  )
}

const T0 = 1_788_200_000_000   // 2026-09-01 前后

/** v1 库里的事项 id，测试里按名字点用。 */
export const V1_IDS = {
  issueOpen: 'v1-issue-open',
  issueClosed: 'v1-issue-closed',
  taskRepeat: 'v1-task-repeat',
  taskDone: 'v1-task-done',
  note: 'v1-note',
  noteArchived: 'v1-note-archived',
} as const

/** 在 `path` 建一个 v1 的库并放入代表性数据，然后关闭（干净关闭，不留 -wal）。 */
export function makeV1Db(path: string): void {
  const db = openDb(path)
  try {
    db.exec(V1_SCHEMA)
    db.tx(() => {
      const base = {
        created_by: 'pc', created_at_ms: T0, updated_at_ms: T0 + 1000, status_updated_at_ms: T0,
      }
      insert(db, 'items', {
        ...base, id: V1_IDS.issueOpen, canonical_type: 'SITE_ISSUE', canonical_status: 'OPEN',
        text: '三层脚手架连墙件缺失，东侧 2 处', business_date: '2026-09-01',
        due_at: '2026-09-05', due_updated_at_ms: T0 + 500,
        remind_at: '2026-09-04T09:00:00+08:00', remind_updated_at_ms: T0 + 600,
        photos: JSON.stringify(['2026-09-01/原图/v1-issue-open/a.jpg', '附件/历史/b.jpg']),
        category: '安全', severity: 'high', priority: 'high',
        tags: JSON.stringify(['东区', '脚手架']),
        note: '已口头通知架子班，明日复查。\n第二行：带 \'单引号\' 和 "双引号"',
        my_day_date: '2026-09-01', sync_rev: 2, sj_last_status: '未处理',
      })
      insert(db, 'items', {
        ...base, id: V1_IDS.issueClosed, canonical_type: 'SITE_ISSUE', canonical_status: 'DONE',
        created_by: 'sj', text: 'B 区柱混凝土蜂窝，需凿除重浇', business_date: '2026-08-28',
        photos: JSON.stringify(['2026-08-28/原图/v1-issue-closed/c.jpg']),
        category: '质量', severity: 'mid',
        result: '已凿除重浇，监理复查通过', closed_at_ms: T0 + 86_400_000, closed_by: 'sj',
        status_updated_at_ms: T0 + 86_400_000, sj_last_status: '已闭环',
      })
      insert(db, 'items', {
        ...base, id: V1_IDS.taskRepeat, canonical_type: 'WORK_TASK', canonical_status: 'FOLLOW_UP',
        text: '每周例会纪要整理', business_date: '2026-09-01',
        due_at: '2026-09-07', due_updated_at_ms: T0 + 700, my_day_date: '2026-09-01',
        tags: JSON.stringify(['例会']),
        next_steps: JSON.stringify([{ id: 's1', text: '找监理签字', done: true }, { id: 's2', text: '归档', done: false }]),
        repeat_rule: JSON.stringify({ kind: 'weekly' }),
      })
      insert(db, 'items', {
        ...base, id: V1_IDS.taskDone, canonical_type: 'WORK_TASK', canonical_status: 'DONE',
        text: '复核三层顶板浇筑记录', business_date: '2026-08-30',
        repeat_rule: JSON.stringify({ kind: 'custom', everyDays: 3 }),
        result: '已复核', closed_at_ms: T0 + 3_600_000, closed_by: 'pc',
        status_updated_at_ms: T0 + 3_600_000,
      })
      insert(db, 'items', {
        ...base, id: V1_IDS.note, canonical_type: 'WORK_NOTE', canonical_status: 'OPEN',
        text: "今日浇筑三层顶板，'C30' 混凝土 120 方", business_date: '2026-09-01',
        photos: JSON.stringify(['附件/历史/d.jpg']), note: '天气晴',
      })
      insert(db, 'items', {
        ...base, id: V1_IDS.noteArchived, canonical_type: 'WORK_NOTE', canonical_status: 'DONE',
        text: '旧记录（已升格）', business_date: '2026-08-20',
        promoted_to: 'v1-task-done', promoted_from: null, origin_ref: 'legacy-17', archived: 1,
      })

      for (const [i, id] of Object.values(V1_IDS).entries()) {
        insert(db, 'timeline', { item_id: id, at_ms: T0 + i, action: 'create', content: '创建', event_id: null })
      }
      insert(db, 'timeline', { item_id: V1_IDS.issueClosed, at_ms: T0 + 86_400_000, action: 'status', content: '闭环', event_id: 'ev-1' })
      insert(db, 'sync_outbox', { at_ms: T0, event: 'create', item_id: V1_IDS.note, payload: '{"reason":"new"}', delivered: 1 })
      insert(db, 'sync_outbox', { at_ms: T0 + 1, event: 'due', item_id: V1_IDS.taskRepeat, payload: '{}', delivered: 0 })
      insert(db, 'mobile_counterparts', { local_item_id: V1_IDS.issueClosed, mobile_item_id: 'sj-8f2', observed_at_ms: T0, source: 'uplink' })
      insert(db, 'mobile_tombstones', { item_id: 'sj-gone', local_item_id: null, deleted_at_ms: T0, origin: 'sj', last_known_type: 'WORK_TASK' })
      insert(db, 'reminder_fired', { item_id: V1_IDS.issueOpen, remind_at: '2026-09-04T09:00:00+08:00', fired_ms: T0 + 2000 })
      insert(db, 'saved_filters', { id: 'f-1', name: '东区问题', filter: '{"type":"SITE_ISSUE","tag":"东区"}', sort_order: 0 })
      insert(db, 'edit_log', { at_ms: T0, source: 'ui', item_id: V1_IDS.issueOpen, field: 'severity', op: 'set', old_value: 'mid', new_value: 'high', result: 'ok', batch_id: 'b-1' })
      insert(db, 'edit_log', { at_ms: T0, source: 'import', item_id: null, field: null, op: 'create', old_value: null, new_value: null, result: null, batch_id: null })
      insert(db, 'meta', { k: 'backup_status_v1', v: '{"automatic":null,"manual":null,"lastError":null}' })
      insert(db, 'meta', { k: 'cutover_import_at_ms', v: String(T0) })
    })
  } finally {
    db.close()
  }
}

/**
 * items 某些列的逐行快照，**无损**：每个值记成「存储类型:内容」。
 *   - TEXT / BLOB：完整字节的十六进制（U+0000 之后的部分也在）；
 *   - INTEGER：十进制文本（64 位整数原样）；
 *   - REAL：取回双精度原值，再用 JS 的最短往返表示（能唯一还原同一个双精度数）；
 *   - NULL：空。
 * 不用 `quote()`：它遇到文本里的 U+0000 会截断（终验 D2）。也不经过 JS 字符串取 TEXT：
 * node:sqlite 把 TEXT 转成 JS 字符串时同样会在 U+0000 处截断。REAL 不经过 CAST / hex。
 */
export function dumpItems(db: Db, cols: readonly string[]): string[] {
  const sel = cols.map((c, i) =>
    `typeof(${c}) AS t${i}, ` +
    `CASE typeof(${c}) WHEN 'text' THEN hex(CAST(${c} AS BLOB)) WHEN 'blob' THEN hex(${c}) ` +
    `WHEN 'integer' THEN CAST(${c} AS TEXT) END AS s${i}, ` +
    `CASE WHEN typeof(${c}) = 'real' THEN ${c} END AS r${i}`,
  ).join(', ')
  return db.all<Record<string, string | number | null>>(`SELECT ${sel} FROM items ORDER BY id`).map(r =>
    cols.map((_, i) => {
      const t = r[`t${i}`] as string
      return `${t}:${t === 'real' ? String(r[`r${i}`]) : (r[`s${i}`] ?? '')}`
    }).join('|'))
}

export function tableCounts(db: Db): Record<string, number> {
  const out: Record<string, number> = {}
  for (const { name } of db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")) {
    out[name] = db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM "${name}"`)!.n
  }
  return out
}

export interface ColumnInfo { cid: number; name: string; type: string; notnull: number; dflt_value: string | null; pk: number }

export const itemsTableInfo = (db: Db): ColumnInfo[] =>
  db.all<ColumnInfo>('PRAGMA table_info(items)').map(c => ({ ...c }))

/** 从 sqlite_master 的建表原文里抠出 domain 那一列的定义，空白归一。
 *  **只比这一列**——整段原文新建与迁移本来就不同（加列是追加在末尾的）。 */
export function domainColumnDef(db: Db): string {
  const sql = db.get<{ sql: string }>("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'items'")!.sql
  const at = sql.search(/[\s,(]domain\s+TEXT\b/)
  assert.ok(at >= 0, 'items 建表原文里找不到 domain 列')
  return sql.slice(at + 1)
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\)\s*$/, '')      // 去掉 CREATE TABLE 自己的右括号
    .trim()
}

/**
 * 列级 CHECK 的行为断言。新建的库和迁移后的库都要跑这一套。
 * 插进去的探针行最后删掉，不影响调用方的数据。
 */
export function assertDomainConstraints(db: Db): void {
  let n = 0
  const ins = (type: string, domain: string | null): string => {
    const id = `probe-${++n}`
    db.run(
      `INSERT INTO items (id, canonical_type, canonical_status, text, business_date,
         created_at_ms, updated_at_ms, status_updated_at_ms, category, domain)
       VALUES (?, ?, 'OPEN', '约束探针', '2026-09-28', 1, 1, 1, ?, ?)`,
      id, type, type === 'SITE_ISSUE' ? '安全' : null, domain,
    )
    return id
  }
  try {
    assert.throws(() => ins('SITE_ISSUE', 'daily'), /CHECK constraint failed/, '问题 + 日常必须被库拒绝')
    for (const bad of ['home', 'WORK', 'Daily', '', '工程']) {
      assert.throws(() => ins('WORK_TASK', bad), /CHECK constraint failed/, `domain = ${JSON.stringify(bad)} 必须被拒`)
    }
    assert.throws(() => ins('WORK_NOTE', null), /NOT NULL constraint failed/, 'domain 不能是 NULL')

    ins('SITE_ISSUE', 'work')
    const dailyTask = ins('WORK_TASK', 'daily')
    ins('WORK_NOTE', 'daily')
    ins('WORK_TASK', 'work')
    ins('WORK_NOTE', 'work')

    /* 不写 domain → 默认 'work'。问题也能这样插进去。 */
    db.run(
      `INSERT INTO items (id, canonical_type, canonical_status, text, business_date,
         created_at_ms, updated_at_ms, status_updated_at_ms, category)
       VALUES ('probe-default', 'SITE_ISSUE', 'OPEN', '约束探针', '2026-09-28', 1, 1, 1, '安全')`,
    )
    assert.equal(db.get<{ d: string }>("SELECT domain AS d FROM items WHERE id = 'probe-default'")?.d, 'work')

    /* UPDATE 一样守着：问题改成日常、日常待办改成问题，都拒。 */
    assert.throws(() => db.run("UPDATE items SET domain = 'daily' WHERE id = 'probe-default'"), /CHECK constraint failed/)
    assert.throws(
      () => db.run("UPDATE items SET canonical_type = 'SITE_ISSUE', category = '安全' WHERE id = ?", dailyTask),
      /CHECK constraint failed/,
    )
  } finally {
    db.run("DELETE FROM items WHERE id LIKE 'probe-%'")
  }
}
