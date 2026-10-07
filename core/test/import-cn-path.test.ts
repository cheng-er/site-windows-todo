import { testTempDir as mkdtempSync } from './temp-dir-node.ts'
/* 导入器在含中文字符的路径下能跑（P1 批次 2 顺手修的已知问题）
 *
 * 旧写法 `new URL(import.meta.url).pathname` 拿到的是**百分号编码**的路径
 * （`/C:/…/%E5%B7%A5…`），不解码直接交给 `resolve` → `readFileSync` 找不到
 * `001-init.sql`。项目本身放在纯英文路径下时这个 bug 永远不出现，所以要专门造一个
 * 中文目录，把导入器和建表脚本按项目结构复制进去再跑。
 *
 * 旧库用一份**合成的最小 schema 2.4 形态**，不碰任何真实库。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openDb } from '../src/db.ts'
import { EXPECTED_SCHEMA_VERSION } from '../src/open-app-db.ts'

const REPO = fileURLToPath(new URL('../..', import.meta.url))

/** 导入器会 `SELECT *` 的几张旧表。只放导入器真的会读的列，缺的列它按空值处理。 */
const LEGACY_SCHEMA = `
CREATE TABLE items (
  id TEXT PRIMARY KEY, canonical_type TEXT, canonical_status TEXT, text TEXT,
  business_date TEXT, created_at TEXT, created_by TEXT,
  created_at_ms INTEGER, updated_at_ms INTEGER, status_updated_at_ms INTEGER,
  due_at TEXT, category TEXT, severity TEXT, priority TEXT,
  photos TEXT, tags TEXT, next_steps TEXT, result TEXT, closed_at_ms INTEGER, closed_by TEXT
);
CREATE TABLE timeline (id INTEGER PRIMARY KEY, item_id TEXT, at TEXT, action TEXT, content TEXT, event_id TEXT);
CREATE TABLE mobile_counterparts (local_item_id TEXT, mobile_item_id TEXT, observed_at_ms INTEGER, source TEXT);
CREATE TABLE mobile_tombstones (item_id TEXT, local_item_id TEXT, deleted_at_ms INTEGER, origin TEXT, last_known_type TEXT);
CREATE TABLE sync_outbox (id INTEGER PRIMARY KEY, at TEXT, event TEXT, item_id TEXT, payload TEXT, delivered INTEGER);
`

function makeLegacyDb(path: string): void {
  const db = openDb(path)
  try {
    db.exec(LEGACY_SCHEMA)
    const ins = (id: string, type: string, status: string, text: string, extra: Record<string, string | number | null> = {}) =>
      db.run(
        `INSERT INTO items (id, canonical_type, canonical_status, text, business_date, created_at, created_by,
           created_at_ms, updated_at_ms, status_updated_at_ms, due_at, category, severity, priority,
           photos, tags, next_steps, result, closed_at_ms, closed_by)
         VALUES (?,?,?,?, '2026-08-01', '2026-08-01T09:00:00+08:00', 'pc', 1785546000000, 1785546000000, 1785546000000,
           ?,?,?,?, ?,?,?, ?,?,?)`,
        id, type, status, text,
        extra['due_at'] ?? null, extra['category'] ?? null, extra['severity'] ?? null, extra['priority'] ?? null,
        extra['photos'] ?? '[]', extra['tags'] ?? '[]', extra['next_steps'] ?? '[]',
        extra['result'] ?? null, extra['closed_at_ms'] ?? null, extra['closed_by'] ?? null,
      )
    ins('old-issue', 'SITE_ISSUE', 'OPEN', '脚手架连墙件缺失', { category: '安全', severity: '较大', priority: '督办' })
    ins('old-task', 'WORK_TASK', 'DONE', '复核混凝土记录', {
      due_at: '2026-08-05', next_steps: JSON.stringify([{ text: '找监理', done: 1 }]),
      result: '已复核', closed_at_ms: 1785632400000, closed_by: 'pc',
    })
    ins('old-note', 'WORK_NOTE', 'OPEN', '今日浇筑三层顶板')
    db.run("INSERT INTO timeline (item_id, at, action, content) VALUES ('old-task', '2026-08-01T09:00:00+08:00', 'create', '创建')")
  } finally {
    db.close()
  }
}

test('导入器放在中文目录下也能找到 001-init.sql 并导入成功', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gj-导入-'))
  try {
    /* 按项目结构摆：<根>/core/import/import.mjs 通过 ../schema/001-init.sql 找建表脚本。 */
    const root = join(dir, '工程记录 中文目录')
    mkdirSync(join(root, 'core', 'import'), { recursive: true })
    mkdirSync(join(root, 'core', 'schema'), { recursive: true })
    copyFileSync(join(REPO, 'core', 'import', 'import.mjs'), join(root, 'core', 'import', 'import.mjs'))
    /* 导入器与 verify 共用的规则（返工 r1 抽出），导入器 import 它，必须一起摆过去 */
    copyFileSync(join(REPO, 'core', 'import', 'rules.mjs'), join(root, 'core', 'import', 'rules.mjs'))
    copyFileSync(join(REPO, 'core', 'schema', '001-init.sql'), join(root, 'core', 'schema', '001-init.sql'))
    assert.ok([...root].some(ch => ch.codePointAt(0)! > 0x7f), '前提：路径里必须有非 ASCII 字符，否则复现不了')

    const oldDb = join(dir, '旧库.db')
    const newDb = join(dir, '新库.db')
    makeLegacyDb(oldDb)

    const r = spawnSync(process.execPath, [join(root, 'core', 'import', 'import.mjs'), oldDb, newDb], {
      cwd: root, encoding: 'utf8',
    })
    assert.equal(r.status, 0, `导入器应成功退出，实际退出码 ${r.status}\nstderr:\n${r.stderr}`)

    const db = openDb(newDb, { readonly: true })
    try {
      assert.equal(
        db.get<{ v: string }>("SELECT v FROM meta WHERE k = 'schema_version'")?.v,
        String(EXPECTED_SCHEMA_VERSION),
        '导入器从当前 001-init.sql 建库，版本跟着走',
      )
      assert.equal(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM items')?.n, 3)
      assert.deepEqual(
        db.all<{ domain: string }>('SELECT DISTINCT domain FROM items').map(x => x.domain),
        ['work'],
        '导入器 INSERT 用明确的 31 列，新列取默认值',
      )
    } finally {
      db.close()
    }
  } finally {
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* 临时目录，清不掉交给系统 */ }
  }
})
