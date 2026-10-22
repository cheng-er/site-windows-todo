/* schema 3 → 4（四象限手动紧急，core/migrate/v3-to-v4.ts）
 *
 * 照 v2→v3 的守则验：先备份、只加一列、改版本号、事务内对拍；
 * 新建与迁移出的 schema 逐项等价；任一故障整体回滚、原库不变、备份保留。
 * 一律用临时库，不碰真实数据。 */

import { testTempDir as mkdtempSync } from './temp-dir-node.ts'
import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openDb } from '../src/db.ts'
import { openAppDb } from '../src/open-app-db.ts'
import { migrateV3Db, migrateV3File, V4_MANUAL_URGENT_COLUMN } from '../migrate/v3-to-v4.ts'

const current = readFileSync(new URL('../schema/001-init.sql', import.meta.url), 'utf8')
const frozenV4 = readFileSync(new URL('../schema/004-frozen-v4.sql', import.meta.url), 'utf8')
const frozenV3 = readFileSync(new URL('../schema/003-frozen-v3.sql', import.meta.url), 'utf8')
const cli = fileURLToPath(new URL('../migrate/v3-to-v4.ts', import.meta.url))
const dirs = new Set<string>()
afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  dirs.clear()
})
const version = (db: ReturnType<typeof openDb>) => db.get<{ v: string }>("SELECT v FROM meta WHERE k='schema_version'")?.v

/** 一份有代表性的 v3 临时库：带 NUL 的正文、日常+安排日、闭环、时间线、发件箱、审计、v2 账本与自定义 meta。 */
function v3File(): { dir: string; path: string; backup: string } {
  const dir = mkdtempSync(join(tmpdir(), 'v4-migrate-')); dirs.add(dir)
  const path = join(dir, 'source.db'), backup = join(dir, 'source.db.before-v4.db')
  const db = openDb(path)
  try {
    db.exec(frozenV3)
    db.run(`INSERT INTO items(id,canonical_type,canonical_status,text,business_date,created_at_ms,updated_at_ms,status_updated_at_ms,
        due_at,due_updated_at_ms,priority,tags,next_steps,note,my_day_date,domain,domain_updated_at_ms,domain_asserted,my_day_asserted)
      VALUES ('task','WORK_TASK','OPEN',?,'2026-10-01',1,2,3,'2026-10-17',4,'high','["东区"]','[{"id":"s","text":"步","done":false}]','备注','2026-10-16','daily',5,1,1)`,
      '完整\u0000尾值')
    db.run(`INSERT INTO items(id,canonical_type,canonical_status,text,business_date,created_at_ms,updated_at_ms,status_updated_at_ms,
        category,severity,result,closed_at_ms,closed_by)
      VALUES ('issue','SITE_ISSUE','DONE','问题','2026-09-30',1,1,9,'安全','high','已整改',9,'sj')`)
    db.run("INSERT INTO items(id,canonical_type,canonical_status,text,business_date,created_at_ms,updated_at_ms,status_updated_at_ms) VALUES ('note','WORK_NOTE','OPEN','记录','2026-10-01',1,1,1)")
    db.run("INSERT INTO timeline(item_id,at_ms,action,content,event_id) VALUES ('task',1,'note','旧时间线','ev-1')")
    db.run("INSERT INTO sync_outbox(at_ms,event,item_id,payload,event_id) VALUES (1,'create','task','{}','out-1')")
    db.run("INSERT INTO edit_log(at_ms,source,item_id,field,op,old_value,new_value,batch_id) VALUES (1,'ui','task','priority','set',NULL,'high','b-1')")
    db.run("INSERT INTO sync_v2_rejections(identity,item_id,field,reason,evidence) VALUES ('r','task','my_day_date','X','{}')")
    db.run("INSERT INTO meta(k,v) VALUES ('user-setting','原样保留')")
  } finally { db.close() }
  return { dir, path, backup }
}

// 保留字符串字面值；忽略注释、词间空白、大小写和 SQLite ALTER 添加的标识符引号（同 v2→v3 的对拍）。
const normalize = (sql: string | null) => sql?.match(/--[^\r\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:""|[^"])*"|\w+|[^\s;]/g)
  ?.filter(t => !t.startsWith('--') && !t.startsWith('/*')).map(t => t.startsWith("'") ? t : t.replace(/^"|"$/g, '').toLowerCase()).join(' ')
const schemaOf = (db: ReturnType<typeof openDb>) =>
  db.all<{ type: string; name: string; tbl_name: string; sql: string | null }>('SELECT type,name,tbl_name,sql FROM sqlite_master ORDER BY type,name')
    .map(r => ({ ...r, sql: normalize(r.sql) }))

test('列定义与 001-init.sql 里 manual_urgent 那一行逐字一致，且在 items 表尾', () => {
  const line = current.split(/\r?\n/).map(l => l.trim()).find(l => l.startsWith('manual_urgent '))
  assert.equal(line, V4_MANUAL_URGENT_COLUMN)
  const fresh = openDb(':memory:')
  try {
    fresh.exec(frozenV4)
    const info = fresh.all<{ name: string }>('PRAGMA table_info(items)')
    assert.equal(info.at(-1)!.name, 'manual_urgent')
    assert.equal(version(fresh), '4')
  } finally { fresh.close() }
})

test('冻结 v3 + 迁移 ≡ 新建 v4：所有表、CHECK、索引 sqlite_master 等价；单边漂移会被拦截', () => {
  const db = openDb(':memory:'), fresh = openDb(':memory:')
  try {
    db.exec(frozenV3); migrateV3Db(db); fresh.exec(frozenV4)
    const actual = schemaOf(db)
    assert.deepEqual(actual, schemaOf(fresh))
    assert.deepEqual(db.all('PRAGMA table_info(items)'), fresh.all('PRAGMA table_info(items)'))
    for (const sql of [frozenV4.replace('manual_urgent IN (0,1)', 'manual_urgent IN (0,1,2)'),
      frozenV4.replace('manual_urgent INTEGER NOT NULL DEFAULT 0', 'manual_urgent INTEGER NOT NULL DEFAULT 1')]) {
      const drift = openDb(':memory:')
      try { drift.exec(sql); assert.notDeepEqual(schemaOf(drift), actual, '约束或默认值任一单边改动必须被发现') } finally { drift.close() }
    }
    // 列级 CHECK 生效
    db.run("INSERT INTO items(id,canonical_type,canonical_status,business_date,created_at_ms,updated_at_ms,status_updated_at_ms) VALUES ('c','WORK_TASK','OPEN','2026-10-01',1,1,1)")
    assert.throws(() => db.run("UPDATE items SET manual_urgent=2 WHERE id='c'"), /CHECK/)
    assert.throws(() => db.run("UPDATE items SET manual_urgent=NULL WHERE id='c'"), /NOT NULL/)
  } finally { db.close(); fresh.close() }
})

test('文件迁移：备份为 v3 原样、新列存在且全为 0、旧数据逐列一致、meta 版本 4，openAppDb 明确拒开旧版本', async () => {
  const { path, backup } = v3File()
  const r = await migrateV3File(path, backup)
  assert.equal(r.schemaVersion, '4')
  assert.equal(r.backupPath, backup)
  assert.ok(r.tables.some(t => t.name === 'items' && t.before === 3 && t.after === 3))
  for (const p of [path, backup]) for (const s of ['-wal', '-shm', '-journal']) assert.equal(existsSync(p + s), false, `${p}${s} 不应残留`)
  const after = openDb(path, { readonly: true }), old = openDb(backup, { readonly: true })
  try {
    assert.equal(version(old), '3')
    assert.equal(version(after), '4')
    assert.equal(old.all<{ name: string }>('PRAGMA table_info(items)').some(c => c.name === 'manual_urgent'), false)
    assert.deepEqual(after.all<{ v: number }>('SELECT manual_urgent AS v FROM items').map(row => row.v), [0, 0, 0])
    for (const table of old.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table'").map(t => t.name)) {
      const columns = old.all<{ name: string }>(`PRAGMA table_info("${table}")`).map(c => `"${c.name}"`).join(',')
      const where = table === 'meta' ? " WHERE k <> 'schema_version'" : ''
      assert.deepEqual(after.all(`SELECT ${columns} FROM "${table}"${where} ORDER BY rowid`),
        old.all(`SELECT ${columns} FROM "${table}"${where} ORDER BY rowid`), `${table} 旧列逐列一致`)
    }
    assert.deepEqual(Buffer.from(after.get<{ b: Uint8Array }>("SELECT CAST(text AS BLOB) AS b FROM items WHERE id='task'")!.b), Buffer.from('完整\u0000尾值'))
  } finally { after.close(); old.close() }
  assert.throws(() => openAppDb(path, current), /schema 版本是 4/)
})

test('CLI：成功报告备份、各表行数与 3 → 4，退出码 0；缺参数退出码 2', () => {
  const { path, backup } = v3File()
  assert.equal(spawnSync(process.execPath, [cli], { encoding: 'utf8' }).status, 2)
  const r = spawnSync(process.execPath, [cli, path, backup], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  assert.ok(r.stdout.includes(backup))
  assert.match(r.stdout, /items\s*[:：]\s*3\s*→\s*3/)
  assert.match(r.stdout, /schema_version\s*[:：]\s*3\s*→\s*4/)
})

for (const sabotage of ["UPDATE items SET text='丢失' WHERE id='task'", 'DELETE FROM timeline', "UPDATE items SET manual_urgent=1 WHERE id='note'"]) {
  test(`对拍发现「${sabotage}」时整体回滚：原库仍为 v3、无新列，备份保留可用`, () => {
    const { path, backup } = v3File()
    const db = openDb(path)
    db.exec(`CREATE TRIGGER sabotage AFTER UPDATE OF v ON meta WHEN NEW.k='schema_version' AND NEW.v='4' BEGIN ${sabotage}; END`)
    db.close()
    const r = spawnSync(process.execPath, [cli, path, backup], { encoding: 'utf8' })
    assert.equal(r.status, 1)
    assert.match(r.stderr, /对拍/)
    assert.ok(r.stderr.includes(backup))
    const after = openDb(path, { readonly: true }), old = openDb(backup, { readonly: true })
    try {
      assert.equal(version(after), '3')
      assert.equal(after.all<{ name: string }>('PRAGMA table_info(items)').some(c => c.name === 'manual_urgent'), false)
      assert.deepEqual(after.all('SELECT * FROM items ORDER BY id'), old.all('SELECT * FROM items ORDER BY id'))
      assert.equal(version(old), '3')
    } finally { after.close(); old.close() }
  })
}

test('DDL 失败回滚：版本仍是 3，items 仍是 39 列', () => {
  const db = openDb(':memory:'); db.exec(frozenV3)
  const proxy = { ...db, exec(sql: string) { if (sql.includes('manual_urgent')) throw new Error('注入'); db.exec(sql) } }
  try {
    assert.throws(() => migrateV3Db(proxy), /注入/)
    assert.equal(version(db), '3')
    assert.equal(db.all('PRAGMA table_info(items)').length, 39)
  } finally { db.close() }
})

test('只接受 schema 3：v2、v4 和外来库都拒，源文件逐字不变、不建备份', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'v4-refuse-')); dirs.add(dir)
  for (const [name, sql] of [['v2', "CREATE TABLE meta(k TEXT PRIMARY KEY,v TEXT); INSERT INTO meta VALUES ('schema_version','2')"],
    ['v4', current], ['v99', "CREATE TABLE meta(k TEXT PRIMARY KEY,v TEXT); INSERT INTO meta VALUES ('schema_version','99')"]] as const) {
    const path = join(dir, `${name}.db`), backup = join(dir, `${name}.bak.db`)
    const db = openDb(path); db.exec(sql); db.exec('PRAGMA journal_mode=DELETE'); db.close()
    const bytes = readFileSync(path)
    await assert.rejects(() => migrateV3File(path, backup), /schema 3/)
    assert.deepEqual(readFileSync(path), bytes)
    assert.equal(existsSync(backup), false)
    for (const s of ['-wal', '-shm', '-journal']) assert.equal(existsSync(path + s), false)
  }
})

test('伴随文件存在或备份路径已存在时拒绝，两边原字节不变', async () => {
  for (const suffix of ['-wal', '-shm', '-journal']) {
    const { path, backup } = v3File(), before = readFileSync(path)
    writeFileSync(path + suffix, '现场')
    await assert.rejects(() => migrateV3File(path, backup), /未合并日志/)
    assert.deepEqual(readFileSync(path), before)
    assert.equal(existsSync(backup), false)
  }
  const { path, backup } = v3File(), before = readFileSync(path)
  writeFileSync(backup, '不得覆盖')
  await assert.rejects(() => migrateV3File(path, backup), /全新备份/)
  assert.deepEqual(readFileSync(path), before)
  assert.equal(readFileSync(backup, 'utf8'), '不得覆盖')
})
