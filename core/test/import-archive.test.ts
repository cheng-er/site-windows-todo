import { testTempDir as mkdtempSync } from './temp-dir-node.ts'
/* 切换 · 旧库归档导入（`import.mjs --archive`）
 *
 * 任务单：docs/history/cutover/切换-旧库归档导入-任务单.md
 *
 * 要守住的只有一件事，其余都是它的推论：
 *   **归档闭环不能在同步里赢过手机。**
 *   - 版本戳（status / updated / due / remind 四个）原样沿用旧库，不盖「现在」；
 *   - 不往 sync_outbox 写任何东西，切换后不会往手机发 close。
 *
 * 旧库用一份**合成的 schema 2.4 形态**，不碰任何真实库。
 * 时间戳全部是写死的常量，不读真实时间，也不依赖今天的日期。
 *
 * `IMPORT_DIR` 环境变量只用来把同一组测试指向别的导入器副本
 * （交付时用它证明：这组测试对改动前的导入器是失败的）。默认就是本仓库的 core/import。
 */

import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openDb, type Db } from '../src/db.ts'
import { ingestUplink } from '../src/sync/ingest.ts'
import { buildDownlink } from '../src/sync/export.ts'
import type { PeerCapabilities } from '../src/sync/protocol.ts'
import {
  lockedDryRunOnly, META_CUTOVER_IMPORT_AT_MS, META_SOAK_IMPORT_AT_MS,
} from '../src/sync/write-gate.ts'

const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const IMPORT_DIR = process.env['IMPORT_DIR'] ?? join(ROOT, 'core', 'import')
const IMPORTER = join(IMPORT_DIR, 'import.mjs')
const VERIFIER = join(IMPORT_DIR, 'verify.mjs')

/* ── 合成旧库 ──────────────────────────────────────────────── */

/** 旧库 8 月中旬的某一刻。所有旧时间戳都在它附近。 */
const T0 = 1_787_000_000_000

const LEGACY_SCHEMA = `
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

interface LegacyItem {
  id: string
  type: string
  status: string
  text: string
  created: number
  updated: number
  statusMs: number
  dueAt?: string
  dueMs?: number
  remindAt?: string
  remindMs?: number
  category?: string
  result?: string
  closedAt?: number
  closedBy?: string
  createdBy?: string
}

/** 每种情况一条。`created/updated/statusMs` 故意不同，才看得出用的是哪个戳。 */
const LEGACY: LegacyItem[] = [
  /* 开着的问题：状态戳 < 修改戳；截止、提醒各有自己的戳 */
  { id: 'iss-open', type: 'SITE_ISSUE', status: 'OPEN', text: '脚手架连墙件缺失', category: '安全',
    created: T0, updated: T0 + 5_000, statusMs: T0,
    dueAt: '2026-08-25', dueMs: T0 + 3_000, remindAt: '2026-08-24T01:00:00.000Z', remindMs: T0 + 3_000,
    createdBy: 'sj' },
  /* 跟进中的问题 */
  { id: 'iss-follow', type: 'SITE_ISSUE', status: 'FOLLOW_UP', text: '二衬渗水跟进', category: '质量',
    created: T0 + 10_000, updated: T0 + 20_000, statusMs: T0 + 20_000 },
  /* 开着的任务：三个戳相等（和真实旧库里那 4 条手机问题同形） */
  { id: 'task-open', type: 'WORK_TASK', status: 'OPEN', text: '督促工区报开工申请',
    created: T0 + 30_000, updated: T0 + 30_000, statusMs: T0 + 30_000, createdBy: 'sj' },
  /* 已完成的任务 / 问题：必须原样 */
  { id: 'task-done', type: 'WORK_TASK', status: 'DONE', text: '复核混凝土记录',
    created: T0 + 40_000, updated: T0 + 45_000, statusMs: T0 + 45_000,
    result: '已复核', closedAt: T0 + 45_000, closedBy: 'pc' },
  { id: 'iss-done', type: 'SITE_ISSUE', status: 'DONE', text: '安全网破损', category: '安全',
    created: T0 + 50_000, updated: T0 + 55_000, statusMs: T0 + 55_000,
    result: '已更换', closedAt: T0 + 55_000, closedBy: 'sj', createdBy: 'sj' },
  /* 记录：没有闭环的概念，状态戳是 0（真实旧库里就有这种） */
  { id: 'note-open', type: 'WORK_NOTE', status: 'OPEN', text: '今日浇筑三层顶板',
    created: T0 + 60_000, updated: T0 + 61_000, statusMs: 0 },
]

const ARCHIVE_IDS = ['iss-follow', 'iss-open', 'task-open']
const legacyOf = (id: string): LegacyItem => LEGACY.find(i => i.id === id)!
/** 旧时间线的两条时刻（ISO，和旧库同形） */
const OLD_TL_AT = ['2026-08-18T09:00:00+08:00', '2026-08-18T09:10:00+08:00']
/** 旧库里最晚的时间戳（事项各戳 ＋ 旧时间线）——「不得晚于旧库数据」的全局上界 */
const OLD_MAX_MS = Math.max(
  ...LEGACY.flatMap(i => [i.created, i.updated, i.statusMs, i.dueMs ?? 0, i.remindMs ?? 0, i.closedAt ?? 0]),
  ...OLD_TL_AT.map(s => Date.parse(s)),
)

function makeLegacyDb(path: string): void {
  const db = openDb(path)
  try {
    db.exec(LEGACY_SCHEMA)
    for (const i of LEGACY) {
      db.run(
        `INSERT INTO items (id, canonical_type, canonical_status, text, business_date, created_at, created_by,
           created_at_ms, updated_at_ms, status_updated_at_ms,
           due_at, due_updated_at_ms, remind_at, remind_updated_at_ms,
           category, severity, priority, photos, tags, next_steps, result, closed_at_ms, closed_by,
           sync_rev, sj_last_status, owner, assigner, biz_type, site_area, next_action, planned_date)
         VALUES (?,?,?,?, '2026-08-18', '2026-08-18T09:00:00+08:00', ?,
           ?,?,?, ?,?,?,?, ?, '', '', '[]', '[]', '[]', ?, ?, ?, 1, '未处理', '', '', '', '', '', '')`,
        i.id, i.type, i.status, i.text, i.createdBy ?? 'pc',
        i.created, i.updated, i.statusMs,
        i.dueAt ?? '', i.dueMs ?? 0, i.remindAt ?? '', i.remindMs ?? 0,
        i.category ?? '', i.result ?? '', i.closedAt ?? 0, i.closedBy ?? '',
      )
    }
    db.run("INSERT INTO timeline (item_id, at, action, content) VALUES ('iss-open', ?, 'create', '创建')", OLD_TL_AT[0])
    db.run("INSERT INTO timeline (item_id, at, action, content) VALUES ('task-done', ?, 'status', '闭环')", OLD_TL_AT[1])
    db.run("INSERT INTO mobile_counterparts VALUES ('iss-open', 'iss-open', ?, 'uplink')", T0)
    db.run("INSERT INTO mobile_counterparts VALUES ('task-open', 'task-open', ?, 'uplink')", T0 + 30_000)
    /* 一条已投递、一条未投递：--soak 只搬后者 */
    db.run(`INSERT INTO sync_outbox (at, event, item_id, payload, delivered)
            VALUES ('2026-08-18T09:10:00.000+08:00', 'close', 'task-done', '{"closed_by":"pc"}', 1)`)
    db.run(`INSERT INTO sync_outbox (at, event, item_id, payload, delivered)
            VALUES ('2026-08-18T09:11:56.708+08:00', 'close', 'task-done', '{"closed_by":"pc","n":2}', 0)`)
    /* 返工 r1 · F4：时间解析不出来的未投递行。导入器的既有规则是丢弃并记进报告，
     * verify 的「应搬入」必须照同一规则算，否则 --archive --soak 会误报。 */
    db.run(`INSERT INTO sync_outbox (at, event, item_id, payload, delivered)
            VALUES ('不是时间', 'close', 'iss-done', '{"closed_by":"sj"}', 0)`)
  } finally {
    db.close()
  }
}

/* ── 运行导入器 / 对拍 ─────────────────────────────────────── */

let DIR = ''
let OLD = ''

interface Run { status: number | null; stdout: string; stderr: string }

function run(script: string, args: string[]): Run {
  const r = spawnSync(process.execPath, [script, ...args], { cwd: DIR, encoding: 'utf8' })
  return { status: r.status, stdout: r.stdout, stderr: r.stderr }
}

/** 导一次，返回新库路径。导入失败直接让测试挂，带上 stderr。 */
function importAs(name: string, flags: string[]): { path: string; out: string } {
  const path = join(DIR, `${name}.db`)
  const r = run(IMPORTER, [OLD, path, ...flags])
  assert.equal(r.status, 0, `导入 ${flags.join(' ') || '(正常)'} 应成功，实际 ${r.status}\n${r.stderr}`)
  return { path, out: r.stdout }
}

type Row = Record<string, unknown>

function withDb<T>(path: string, fn: (db: Db) => T, readonly = true): T {
  const db = openDb(path, { readonly })
  try { return fn(db) } finally { db.close() }
}

const itemsById = (path: string): Map<string, Row> =>
  withDb(path, db => new Map(db.all<Row>('SELECT * FROM items ORDER BY id').map(r => [r['id'] as string, r])))

const outboxCount = (db: Db): number => db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sync_outbox')!.n

before(() => {
  DIR = mkdtempSync(join(tmpdir(), 'archive-import-'))
  OLD = join(DIR, 'old.db')
  makeLegacyDb(OLD)
})

after(() => {
  try { rmSync(DIR, { recursive: true, force: true }) } catch { /* 临时目录，清不掉交给系统 */ }
})

/* ── 1. 闭环与时间戳 ───────────────────────────────────────── */

describe('归档导入：开着的问题和任务被闭环', () => {
  test('A1 开着/跟进中的问题、开着的任务 → DONE；四个版本戳与旧库逐个相等', () => {
    const { path } = importAs('a1', ['--archive'])
    const rows = itemsById(path)
    for (const id of ARCHIVE_IDS) {
      const n = rows.get(id)!
      const o = LEGACY.find(i => i.id === id)!
      assert.equal(n['canonical_status'], 'DONE', `${id} 应被归档闭环`)
      assert.equal(n['status_updated_at_ms'], o.statusMs, `${id} status_updated_at_ms 必须沿用旧值`)
      assert.equal(n['updated_at_ms'], o.updated, `${id} updated_at_ms 必须沿用旧值`)
      assert.equal(n['due_updated_at_ms'], o.dueMs ?? 0, `${id} due_updated_at_ms 必须沿用旧值`)
      assert.equal(n['remind_updated_at_ms'], o.remindMs ?? 0, `${id} remind_updated_at_ms 必须沿用旧值`)
      assert.equal(n['closed_by'], 'pc')
    }
  })

  test('A2 closed_at_ms 取这条旧数据最后修改的时刻，不晚于旧值', () => {
    const { path } = importAs('a2', ['--archive'])
    const rows = itemsById(path)
    for (const id of ARCHIVE_IDS) {
      const o = LEGACY.find(i => i.id === id)!
      const last = Math.max(o.created, o.updated, o.statusMs)
      assert.equal(rows.get(id)!['closed_at_ms'], last, `${id} closed_at_ms`)
    }
  })

  test('A3 items 和 timeline 里没有任何时间戳晚于旧库数据（不盖「现在」）', () => {
    const { path } = importAs('a3', ['--archive'])
    withDb(path, db => {
      const cols = ['created_at_ms', 'updated_at_ms', 'status_updated_at_ms',
        'due_updated_at_ms', 'remind_updated_at_ms', 'closed_at_ms']
      for (const c of cols) {
        const max = db.get<{ m: number | null }>(`SELECT MAX(${c}) AS m FROM items`)!.m ?? 0
        assert.ok(max <= OLD_MAX_MS, `items.${c} 最大值 ${max} 晚于旧库数据 ${OLD_MAX_MS}`)
      }
      const tl = db.get<{ m: number }>('SELECT MAX(at_ms) AS m FROM timeline')!.m
      assert.ok(tl <= OLD_MAX_MS, `timeline.at_ms 最大值 ${tl} 晚于旧库数据 ${OLD_MAX_MS}`)
    })
  })

  test('A4 sync_outbox 为空（不往手机发 close）', () => {
    const { path } = importAs('a4', ['--archive'])
    withDb(path, db => assert.equal(outboxCount(db), 0))
  })
})

/* ── 2. 其余不变 ────────────────────────────────────────────── */

describe('归档导入：已完成的和记录原样', () => {
  test('B1 非归档事项逐列等于正常导入；归档事项只差 状态 / closed_at_ms / closed_by 三列', () => {
    const normal = itemsById(importAs('b1-normal', []).path)
    const arch = itemsById(importAs('b1-archive', ['--archive']).path)
    assert.deepEqual([...arch.keys()], [...normal.keys()])
    for (const [id, n] of normal) {
      const a = arch.get(id)!
      const diff = Object.keys(n).filter(k => n[k] !== a[k]).toSorted()
      if (ARCHIVE_IDS.includes(id)) {
        assert.deepEqual(diff, ['canonical_status', 'closed_at_ms', 'closed_by'], `${id} 只该差这三列`)
      } else {
        assert.deepEqual(diff, [], `${id} 不该有任何差别`)
      }
    }
  })

  test('B2 已完成的保持原结果与闭环时刻；记录保持 OPEN', () => {
    const rows = itemsById(importAs('b2', ['--archive']).path)
    assert.equal(rows.get('task-done')!['canonical_status'], 'DONE')
    assert.equal(rows.get('task-done')!['result'], '已复核')
    assert.equal(rows.get('task-done')!['closed_at_ms'], T0 + 45_000)
    assert.equal(rows.get('iss-done')!['closed_by'], 'sj')
    assert.equal(rows.get('note-open')!['canonical_status'], 'OPEN', '记录不参与闭环')
    assert.equal(rows.get('note-open')!['closed_at_ms'], 0)
  })
})

/* ── 3. 留痕与报告 ──────────────────────────────────────────── */

describe('归档导入：留痕', () => {
  test('C1 每条归档事项时间线恰多一条「切换归档：自动闭环」，写清原状态，时刻 = closed_at_ms', () => {
    const { path } = importAs('c1', ['--archive'])
    withDb(path, db => {
      const traces = db.all<{ item_id: string; at_ms: number; action: string; content: string }>(
        "SELECT item_id, at_ms, action, content FROM timeline WHERE content LIKE '切换归档：自动闭环%' ORDER BY item_id")
      assert.deepEqual(traces.map(t => t.item_id), ARCHIVE_IDS)
      for (const t of traces) {
        const o = LEGACY.find(i => i.id === t.item_id)!
        const closed = db.get<{ c: number }>('SELECT closed_at_ms AS c FROM items WHERE id = ?', t.item_id)!.c
        assert.equal(t.action, 'status')
        assert.equal(t.at_ms, closed)
        assert.ok(t.content.includes(o.status), `留痕要写原状态 ${o.status}：${t.content}`)
      }
      assert.equal(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM timeline')!.n, 2 + ARCHIVE_IDS.length,
        '旧时间线 2 条原样 ＋ 归档留痕 3 条')
    })
  })

  test('C2 导入报告全量列出被闭环的事项', () => {
    const { out } = importAs('c2', ['--archive'])
    assert.match(out, /归档闭环清单（3 条/)
    for (const id of ARCHIVE_IDS) assert.ok(out.includes(id), `报告里缺 ${id}`)
    for (const id of ['task-done', 'iss-done', 'note-open']) {
      assert.ok(!new RegExp(`· ${id} \\|`).test(out), `${id} 不该出现在归档清单里`)
    }
  })
})

/* ── 4. 其他行为照旧 ────────────────────────────────────────── */

describe('归档导入：标记、覆盖保护、--soak', () => {
  test('D1 只写 cutover 标记，写闸可按配置关（与正常导入相同）', () => {
    const { path } = importAs('d1', ['--archive'])
    withDb(path, db => {
      assert.ok(db.get('SELECT v FROM meta WHERE k = ?', META_CUTOVER_IMPORT_AT_MS))
      assert.equal(db.get('SELECT v FROM meta WHERE k = ?', META_SOAK_IMPORT_AT_MS), undefined)
      assert.equal(lockedDryRunOnly(db, false), false)
    })
  })

  test('D2 新库已存在 → 拒绝覆盖，原文件一个字节不动', () => {
    const dest = join(DIR, 'd2-exists.db')
    writeFileSync(dest, 'keep-me')
    const r = run(IMPORTER, [OLD, dest, '--archive'])
    assert.equal(r.status, 2)
    assert.equal(readFileSync(dest, 'utf8'), 'keep-me')
  })

  /* 返工 r1 · F3：不认识的参数照 HEAD 原样忽略（设计方决定）。
   * 后果写明白：拼错 --archive 会得到一次**不归档**的正常导入——操作手册要提醒核对报告里的「归档闭环清单」。 */
  test('D3 不认识的参数照旧忽略：--unknown / 拼错的 --archiv 都按正常导入完成，结果与不带参数逐列相同', () => {
    const normal = itemsById(importAs('d3-normal', []).path)
    for (const flag of ['--unknown', '--archiv']) {
      const r = importAs(`d3-${flag.slice(2)}`, [flag])
      assert.deepEqual([...itemsById(r.path).entries()], [...normal.entries()], `${flag} 应等同正常导入`)
      assert.ok(!r.out.includes('归档闭环清单'), `${flag} 不该进入归档模式`)
    }
  })

  test('D6 缺参数时的用法提示与 HEAD 逐字相同（导入器与 verify）', () => {
    const imp = run(IMPORTER, [OLD])
    assert.equal(imp.status, 2)
    assert.equal(imp.stderr.trim(), [
      '用法: node core/import/import.mjs <旧库> <新库> [--soak]',
      '  --soak  浸泡对拍模式：连未投递的 outbox 一起搬，并把新库永久钉成只试跑',
    ].join('\n'))
    const ver = run(VERIFIER, [OLD])
    assert.equal(ver.status, 2)
    assert.equal(ver.stderr.trim(), '用法: node core/import/verify.mjs <旧库> <新库>')
  })

  test('D7 verify 末尾带不认识的参数 → 照旧忽略，正常导入库仍零差异', () => {
    const { path } = importAs('d7', [])
    const r = run(VERIFIER, [OLD, path, '--unknown'])
    assert.equal(r.status, 0, r.stdout + r.stderr)
  })

  test('D4 --archive --soak：闭环与单用 --archive 逐列相同；outbox 只有 soak 搬入的 1 条旧行；钉成只试跑', () => {
    const solo = itemsById(importAs('d4-solo', ['--archive']).path)
    const { path } = importAs('d4-soak', ['--archive', '--soak'])
    const both = itemsById(path)
    assert.deepEqual([...both.entries()], [...solo.entries()])
    withDb(path, db => {
      const rows = db.all<{ event: string; item_id: string; payload: string }>(
        'SELECT event, item_id, payload FROM sync_outbox ORDER BY id').map(r => ({ ...r }))
      assert.deepEqual(rows, [{ event: 'close', item_id: 'task-done', payload: '{"closed_by":"pc","n":2}' }],
        '只有旧库那条未投递行；归档的 3 条一行都没有')
      assert.ok(db.get('SELECT v FROM meta WHERE k = ?', META_SOAK_IMPORT_AT_MS))
      assert.equal(db.get('SELECT v FROM meta WHERE k = ?', META_CUTOVER_IMPORT_AT_MS), undefined)
      assert.equal(lockedDryRunOnly(db, false), true)
    })
  })

  test('D5 参数顺序无关（--soak --archive 同样生效）', () => {
    const rows = itemsById(importAs('d5', ['--soak', '--archive']).path)
    for (const id of ARCHIVE_IDS) assert.equal(rows.get(id)!['canonical_status'], 'DONE')
  })
})

/* ── 5. verify.mjs 对拍 ─────────────────────────────────────── */

describe('对拍：状态差异只能解释为归档改动', () => {
  test('E1 归档库 + verify --archive → 零差异，并逐条列出归档改动', () => {
    const { path } = importAs('e1', ['--archive'])
    const r = run(VERIFIER, [OLD, path, '--archive'])
    assert.equal(r.status, 0, r.stdout + r.stderr)
    for (const id of ARCHIVE_IDS) assert.match(r.stdout, new RegExp(`\\[归档改动\\] ${id} `))
  })

  test('E2 归档库 + 不带 --archive 的 verify → 报状态差异（原口径不放宽）', () => {
    const { path } = importAs('e2', ['--archive'])
    const r = run(VERIFIER, [OLD, path])
    assert.equal(r.status, 1)
    assert.match(r.stdout, /canonical_status/)
  })

  test('E3 正常导入 + verify --archive → 报差异（该归档的没归档）', () => {
    const { path } = importAs('e3', [])
    const r = run(VERIFIER, [OLD, path, '--archive'])
    assert.equal(r.status, 1)
    assert.match(r.stdout, /归档改动解释不通/)
  })

  test('E4 归档 + soak 库 + verify --archive → 零差异（outbox 只认 soak 搬入的旧行）', () => {
    const { path } = importAs('e4', ['--archive', '--soak'])
    const r = run(VERIFIER, [OLD, path, '--archive'])
    assert.equal(r.status, 0, r.stdout + r.stderr)
  })

  test('E5 归档库被人改了状态戳 → verify --archive 报出来', () => {
    const { path } = importAs('e5', ['--archive'])
    withDb(path, db => db.run('UPDATE items SET status_updated_at_ms = ? WHERE id = ?', OLD_MAX_MS + 1, 'iss-open'), false)
    const r = run(VERIFIER, [OLD, path, '--archive'])
    assert.equal(r.status, 1)
    assert.match(r.stdout, /iss-open/)
  })

  test('E6 归档库 outbox 多出一行 → verify --archive 报出来', () => {
    const { path } = importAs('e6', ['--archive'])
    withDb(path, db => db.run(
      "INSERT INTO sync_outbox (at_ms, event, item_id, payload, delivered) VALUES (?, 'close', 'iss-open', '{}', 0)", T0), false)
    const r = run(VERIFIER, [OLD, path, '--archive'])
    assert.equal(r.status, 1)
    assert.match(r.stdout, /outbox/)
  })

  /* 返工 r1 · F1：闭环时刻与留痕时间必须**等于**导入规则算出的值
   * （这条旧数据最后修改的时刻 = max(created, updated, status_updated)）。
   * 终验的四个篡改例子逐条钉住：留痕 0 / -1 / 差 1 毫秒，闭环时刻差 1 毫秒。 */
  const ISS_OPEN_CLOSED = Math.max(legacyOf('iss-open').created, legacyOf('iss-open').updated, legacyOf('iss-open').statusMs)
  const traceMutations: [string, string, number][] = [
    ['E7 留痕时间改成 0', 'UPDATE timeline SET at_ms = ? WHERE item_id = \'iss-open\' AND content LIKE \'切换归档%\'', 0],
    ['E8 留痕时间改成 -1', 'UPDATE timeline SET at_ms = ? WHERE item_id = \'iss-open\' AND content LIKE \'切换归档%\'', -1],
    ['E9 留痕时间早 1 毫秒', 'UPDATE timeline SET at_ms = ? WHERE item_id = \'iss-open\' AND content LIKE \'切换归档%\'', ISS_OPEN_CLOSED - 1],
    ['E10 闭环时刻早 1 毫秒', 'UPDATE items SET closed_at_ms = ? WHERE id = \'iss-open\'', ISS_OPEN_CLOSED - 1],
    ['E11 闭环时刻改成 0', 'UPDATE items SET closed_at_ms = ? WHERE id = \'iss-open\'', 0],
  ]
  for (const [name, sql, value] of traceMutations) {
    test(`${name} → verify --archive 报出来`, () => {
      const { path } = importAs(`m-${name.split(' ')[0]}`, ['--archive'])
      withDb(path, db => db.run(sql, value), false)
      const r = run(VERIFIER, [OLD, path, '--archive'])
      assert.equal(r.status, 1, `应报差异：\n${r.stdout}`)
      assert.match(r.stdout, /归档改动解释不通：iss-open/)
    })
  }

  /* 返工 r1 · F2：soak 队列逐行核对，不能只比条数。 */
  test('E12 soak 队列等量替换：把旧行的 item_id 换成归档事项 → verify --archive 报出来', () => {
    const { path } = importAs('e12', ['--archive', '--soak'])
    withDb(path, db => db.run("UPDATE sync_outbox SET item_id = 'iss-open'"), false)
    const r = run(VERIFIER, [OLD, path, '--archive'])
    assert.equal(r.status, 1, r.stdout)
    assert.match(r.stdout, /soak 队列第 1 行不一致：.*item_id/)
  })

  test('E13 soak 队列 payload 改成 {} → verify --archive 报出来', () => {
    const { path } = importAs('e13', ['--archive', '--soak'])
    withDb(path, db => db.run("UPDATE sync_outbox SET payload = '{}'"), false)
    const r = run(VERIFIER, [OLD, path, '--archive'])
    assert.equal(r.status, 1, r.stdout)
    assert.match(r.stdout, /soak 队列第 1 行不一致：.*payload/)
  })

  test('E14 soak 队列时间被改 / 事件被改 → verify --archive 报出来', () => {
    for (const [tag, sql] of [['at', 'UPDATE sync_outbox SET at_ms = at_ms + 1'], ['event', "UPDATE sync_outbox SET event = 'status'"]] as const) {
      const { path } = importAs(`e14-${tag}`, ['--archive', '--soak'])
      withDb(path, db => db.run(sql), false)
      const r = run(VERIFIER, [OLD, path, '--archive'])
      assert.equal(r.status, 1, `${tag}：${r.stdout}`)
      assert.match(r.stdout, new RegExp(`soak 队列第 1 行不一致：.*${tag === 'at' ? 'at_ms' : 'event'}`))
    }
  })

  /* 返工 r1 · F4：解析不出时间的未投递行，导入器按既有规则丢弃；verify 用同一规则算「应搬入」 */
  test('E15 时间坏掉的未投递行：--archive --soak 丢弃并记进报告，verify --archive 不误报', () => {
    const { path, out } = importAs('e15', ['--archive', '--soak'])
    assert.match(out, /搬入 1\/2 条未投递 outbox/)
    withDb(path, db => assert.equal(outboxCount(db), 1))
    const r = run(VERIFIER, [OLD, path, '--archive'])
    assert.equal(r.status, 0, r.stdout + r.stderr)
  })
})

/* ── 6. 同步合并：手机快照进来之后 ─────────────────────────── */

const CAPS: PeerCapabilities = {
  canonicalThreeTypes: true, canonicalThreeStatuses: true,
  fieldPresence: true, tombstones: true, downlinkAckV1: true, legacy: false,
}
/** 切换那天的本机时刻与业务日——固定值，不读真实时间 */
const CUTOVER_NOW = 1_790_000_000_000
const CUTOVER_DAY = '2026-09-22'

const uplink = (items: unknown[], recentClosed: unknown[] = []) => ({
  schema_version: '1.0',
  protocol_version: '1.1',
  capabilities: {
    canonical_three_types: true, canonical_three_statuses: true,
    field_presence: true, tombstones: true,
  },
  generated_at: '2026-09-22T12:00:00+08:00',
  items, recent_closed: recentClosed,
})

const phoneItem = (o: LegacyItem, patch: Record<string, unknown>) => ({
  id: o.id, canonical_type: o.type, canonical_status: o.status, text: o.text,
  business_date: '2026-08-18', created_by: o.createdBy ?? 'pc',
  created_at_ms: o.created, updated_at_ms: o.updated, status_updated_at_ms: o.statusMs,
  ...patch,
})

const legacy = (id: string): LegacyItem => LEGACY.find(i => i.id === id)!

function ingestInto(path: string, env: ReturnType<typeof uplink>) {
  return withDb(path, db => {
    const stats = ingestUplink({ db, nowMs: () => CUTOVER_NOW, today: () => CUTOVER_DAY }, env)
    const down = buildDownlink({ db, nowMs: () => CUTOVER_NOW, caps: CAPS })
    return { stats, outbox: outboxCount(db), events: down.envelope.events.length }
  }, false)
}

describe('同步合并：手机快照覆盖归档闭环', () => {
  test('F1 手机上同一事项「开着且更新」→ 以手机为准回到 OPEN，闭环字段清掉；不往手机发任何东西', () => {
    const { path } = importAs('f1', ['--archive'])
    const o = legacy('iss-open')
    const r = ingestInto(path, uplink([phoneItem(o, {
      canonical_status: 'OPEN', status_updated_at_ms: T0 + 9_000_000,
      text: '脚手架连墙件缺失（手机已补充）', updated_at_ms: T0 + 9_000_000,
    })]))
    assert.equal(r.stats.malformed.length, 0, JSON.stringify(r.stats.malformed))
    const n = itemsById(path).get('iss-open')!
    assert.equal(n['canonical_status'], 'OPEN')
    assert.equal(n['status_updated_at_ms'], T0 + 9_000_000)
    assert.equal(n['text'], '脚手架连墙件缺失（手机已补充）')
    assert.equal(n['closed_at_ms'], null)
    assert.equal(n['closed_by'], null)
    assert.equal(r.outbox, 0, 'outbox 仍为空')
    assert.equal(r.events, 0, '组装下行信封：没有任何事件')
  })

  test('F2 手机上改成「跟进中」且更新 → 手机赢', () => {
    const { path } = importAs('f2', ['--archive'])
    const o = legacy('task-open')
    const r = ingestInto(path, uplink([phoneItem(o, {
      canonical_status: 'FOLLOW_UP', status_updated_at_ms: o.statusMs + 1,
    })]))
    assert.equal(itemsById(path).get('task-open')!['canonical_status'], 'FOLLOW_UP')
    assert.equal(r.outbox, 0)
    assert.equal(r.events, 0)
  })

  test('F3 手机上已经没有的事项 → 保持归档闭环；手机有的已完成事项不受影响；不发任何东西', () => {
    const { path } = importAs('f3', ['--archive'])
    /* 快照里只有 iss-open（更新且开着），iss-follow / task-open 手机上都没了 */
    const r = ingestInto(path, uplink([phoneItem(legacy('iss-open'), {
      status_updated_at_ms: T0 + 9_000_000,
    })]))
    const rows = itemsById(path)
    assert.equal(rows.get('iss-follow')!['canonical_status'], 'DONE')
    assert.equal(rows.get('task-open')!['canonical_status'], 'DONE')
    assert.equal(rows.get('task-done')!['canonical_status'], 'DONE')
    assert.equal(rows.get('iss-open')!['canonical_status'], 'OPEN')
    assert.equal(r.outbox, 0)
    assert.equal(r.events, 0)
  })

  test('F4 手机上截止改得更新 → 截止跟手机走（due 的戳也没被归档抬高）', () => {
    const { path } = importAs('f4', ['--archive'])
    const o = legacy('iss-open')
    ingestInto(path, uplink([phoneItem(o, {
      due_at: '2026-09-30T00:00:00.000+08:00', due_updated_at_ms: o.dueMs! + 1,
    })]))
    const n = itemsById(path).get('iss-open')!
    assert.equal(n['due_at'], '2026-09-30')
    assert.equal(n['canonical_status'], 'DONE', '状态戳没变就不动状态')
  })

  test('F5 手机在 recent_closed 里给出更新的闭环 → 手机的闭环信息落地，不发任何东西', () => {
    const { path } = importAs('f5', ['--archive'])
    const o = legacy('iss-follow')
    const r = ingestInto(path, uplink([], [{
      id: o.id, status_updated_at_ms: o.statusMs + 60_000, closed_at_ms: o.statusMs + 60_000, result: '手机上处理完了',
    }]))
    const n = itemsById(path).get('iss-follow')!
    assert.equal(n['canonical_status'], 'DONE')
    assert.equal(n['result'], '手机上处理完了')
    assert.equal(n['closed_by'], 'sj')
    assert.equal(r.outbox, 0)
    assert.equal(r.events, 0)
  })

  /* 边界，**待设计方决定**（见交付说明「需要设计方决定」第 1 条）：
   * 手机上这条从旧库那天起没动过，状态戳与旧库相等。合并判据是「对端严格大于本地」，
   * 于是本地的归档闭环保留、手机仍是开着——两边不一致，而且归档不写 outbox，不会自己对齐。
   * 这里钉住的是**现行规则下的事实**，不是对这个结果的认可。 */
  test('F6 [边界·待定] 手机上同一事项开着、但状态戳与旧库相等 → 现行 LWW 下本地归档闭环保留', () => {
    const { path } = importAs('f6', ['--archive'])
    const o = legacy('task-open')
    const r = ingestInto(path, uplink([phoneItem(o, {})]))
    assert.equal(itemsById(path).get('task-open')!['canonical_status'], 'DONE')
    assert.equal(r.outbox, 0)
    assert.equal(r.events, 0)
  })
})
