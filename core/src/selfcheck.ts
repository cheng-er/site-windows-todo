/* 启动自检 —— `docs/architecture/01-架构-进程分工与传输壳.md` §4.2 那张清单的可执行版本
 *
 * 背景：`node:sqlite` 在**开发态**已经实测可用（Electron 43.4.1），
 * 但打包态、干净 Windows 冷启动、打包后可写数据库路径**都没验过**。
 * 那几条是阶段 1a 的出口条件，不是「以后再说」。
 *
 * 所以把清单写成代码：显式诊断或版本变化后空闲时运行，结果写进
 * `<userData>/startup-check.json`。开发态顺便打到 stdout；
 * 打包态是 Windows GUI 程序看不到 stdout，只能读那个文件——
 * 这正是它存在的理由。
 *
 * 红线：**全程只碰 `<userData>/selfcheck/` 下的临时库，跑完删掉。**
 * 一行都不许碰生产库。
 */

import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { openDb, sqliteVersion, type Db } from './db.ts'
import initSql from '../schema/001-init.sql'

export interface CheckResult {
  name: string
  ok: boolean
  detail: string
}

export interface SelfCheckReport {
  at: string
  ok: boolean
  env: Record<string, string>
  sqlite: string
  checks: CheckResult[]
  timings?: { name: string; durationMs: number }[]
}

/** 跑一条检查。任何异常都收成 ok:false，自检本身绝不能让应用起不来。 */
function check(name: string, fn: () => string): CheckResult {
  try {
    return { name, ok: true, detail: fn() }
  } catch (e) {
    return { name, ok: false, detail: e instanceof Error ? `${e.name}: ${e.message}` : String(e) }
  }
}

/** 期望抛异常的检查。不抛才是失败。 */
function checkThrows(name: string, fn: () => void, expect: string): CheckResult {
  try {
    fn()
    return { name, ok: false, detail: `没有抛异常 —— 期望「${expect}」` }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    return { name, ok: true, detail: `按预期抛出：${msg.slice(0, 120)}` }
  }
}

export function runSelfCheck(userDataDir: string, env: Record<string, string>, onTiming?: (timing: { name: string; durationMs: number }) => void): SelfCheckReport {
  const dir = join(userDataDir, 'selfcheck')
  const dbPath = join(dir, 'probe.db')
  const checks: CheckResult[] = []
  let db: Db | undefined
  let sqlite = '未知'
  const timings: { name: string; durationMs: number }[] = []
  const recordTiming = (name: string, start: number): void => {
    const timing = { name, durationMs: performance.now() - start }
    timings.push(timing)
    try { onTiming?.(timing) } catch { /* Optional timing telemetry must not change a check's verdict. */ }
  }
  const step = (name: string, fn: () => string): CheckResult => {
    if (!onTiming) return check(name, fn)
    const start = performance.now()
    try { return check(name, fn) } finally { recordTiming(name, start) }
  }
  const stepThrows = (name: string, fn: () => void, expected: string): CheckResult => {
    if (!onTiming) return checkThrows(name, fn, expected)
    const start = performance.now()
    try { return checkThrows(name, fn, expected) } finally { recordTiming(name, start) }
  }

  try {
    /* 1 · 数据目录可写 —— 打包后 userData 到底能不能建文件，就问这一条 */
    checks.push(step('数据目录可写', () => {
      rmSync(dir, { recursive: true, force: true })
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'touch.tmp'), 'ok')
      rmSync(join(dir, 'touch.tmp'))
      return dir
    }))

    /* 2 · node:sqlite 能加载并开库 */
    checks.push(step('node:sqlite 开库', () => {
      db = openDb(dbPath)
      sqlite = sqliteVersion(db)
      return `sqlite ${sqlite}`
    }))
    if (!db) return finish()

    /* 3 · schema 初始化 —— 跑的是真的 001-init.sql，不是简化版 */
    checks.push(step('schema 初始化', () => {
      db!.exec(initSql)
      const n = db!.get<{ n: number }>(
        "SELECT COUNT(*) AS n FROM sqlite_master WHERE type IN ('table','index','trigger')")!.n
      const ver = db!.get<{ v: string }>("SELECT v FROM meta WHERE k = 'schema_version'")?.v
      return `${n} 个对象，schema_version=${ver}`
    }))

    /* 4 · WAL 真的开着（写进文件的，但值得确认） */
    checks.push(step('journal_mode = WAL', () => {
      const m = db!.get<{ journal_mode: string }>('PRAGMA journal_mode')?.journal_mode
      if (m?.toLowerCase() !== 'wal') throw new Error(`实际是 ${m}`)
      return 'wal'
    }))

    /* 5 · 外键真的生效 —— 这是连接级 PRAGMA，最容易悄悄失效的一条 */
    checks.push(stepThrows('外键约束生效',
      () => { db!.run("INSERT INTO timeline (item_id, at_ms, action) VALUES ('不存在的id', 1, 'create')") },
      'FOREIGN KEY constraint failed'))

    /* 6 · 事务回滚 —— 抛异常后数据不能留下 */
    checks.push(step('事务回滚', () => {
      const before = db!.get<{ n: number }>('SELECT COUNT(*) AS n FROM items')!.n
      try {
        db!.tx(() => {
          db!.run(`INSERT INTO items (id, canonical_type, canonical_status, text, business_date,
                     created_at_ms, updated_at_ms, status_updated_at_ms)
                   VALUES ('probe-1','WORK_TASK','OPEN','自检','2026-01-01',1,1,1)`)
          throw new Error('故意失败')
        })
      } catch { /* 预期 */ }
      const after = db!.get<{ n: number }>('SELECT COUNT(*) AS n FROM items')!.n
      if (after !== before) throw new Error(`回滚后条数 ${before} → ${after}`)
      return `回滚干净（${before} 条不变）`
    }))

    /* 7 · CHECK 约束生效 —— 契约的三类三状态靠它兜底 */
    checks.push(stepThrows('CHECK 约束生效',
      () => {
        db!.run(`INSERT INTO items (id, canonical_type, canonical_status, text, business_date,
                   created_at_ms, updated_at_ms, status_updated_at_ms)
                 VALUES ('probe-bad','非法类型','OPEN','x','2026-01-01',1,1,1)`)
      },
      'CHECK constraint failed'))

    /* 8 · JSON1 —— photos / tags / next_steps / repeat_rule 都是 JSON 列 */
    checks.push(step('JSON1 可用', () => {
      const v = db!.get<{ v: string }>(`SELECT json_extract('{"a":{"b":"ok"}}', '$.a.b') AS v`)?.v
      if (v !== 'ok') throw new Error(`json_extract 返回 ${v}`)
      return 'json_extract 正常'
    }))

    /* 9 · LIKE 中文子串 —— 这是我们选定的搜索实现（砍掉 FTS5 之后） */
    checks.push(step('LIKE 中文子串', () => {
      db!.run(`INSERT INTO items (id, canonical_type, canonical_status, text, business_date,
                 created_at_ms, updated_at_ms, status_updated_at_ms)
               VALUES ('probe-like','SITE_ISSUE','OPEN','塔吊基础质量问题','2026-01-01',1,1,1)`)
      const n = db!.get<{ n: number }>("SELECT COUNT(*) AS n FROM items WHERE text LIKE '%'||?||'%'", '质量')!.n
      if (n !== 1) throw new Error(`「质量」应匹配 1 条，实得 ${n}`)
      return '2 字中文可匹配'
    }))

    /* 10 · 在线备份 —— WAL 下唯一安全的备份方式（§2.5） */
    checks.push(step('backup() 存在', () => {
      if (typeof db!.backupTo !== 'function') throw new Error('适配层没有 backupTo')
      return '已挂到适配层，实际拷贝在下一条异步验'
    }))
  } finally {
    const start = onTiming ? performance.now() : 0
    try { db?.close() } catch { /* 关不掉也别拦着启动 */ }
    finally { if (onTiming) recordTiming('探测库关闭', start) }
  }

  return finish()

  function finish(): SelfCheckReport {
    return {
      at: new Date().toISOString(),
      ok: checks.every(c => c.ok),
      env,
      sqlite,
      checks,
      ...(onTiming ? { timings } : {}),
    }
  }
}

/** backup() 是异步的，单独一条，跑完清理整个自检目录。 */
export async function runBackupCheck(userDataDir: string): Promise<CheckResult> {
  const dir = join(userDataDir, 'selfcheck')
  const dbPath = join(dir, 'probe.db')
  const bakPath = join(dir, 'probe-backup.db')
  try {
    if (!existsSync(dbPath)) return { name: 'backup() 实拷', ok: false, detail: '前序检查没建出库' }
    const src = openDb(dbPath)
    const n = src.get<{ n: number }>('SELECT COUNT(*) AS n FROM items')!.n
    await src.backupTo(bakPath)
    src.close()

    const bak = openDb(bakPath, { readonly: true })
    const m = bak.get<{ n: number }>('SELECT COUNT(*) AS n FROM items')!.n
    const integrity = bak.get<{ integrity_check: string }>('PRAGMA integrity_check')?.integrity_check
    bak.close()

    if (m !== n) throw new Error(`备份条数 ${m} ≠ 原库 ${n}`)
    if (integrity !== 'ok') throw new Error(`备份完整性检查：${integrity}`)
    return { name: 'backup() 实拷', ok: true, detail: `${n} 条一致，完整性 ok` }
  } catch (e) {
    return { name: 'backup() 实拷', ok: false, detail: e instanceof Error ? e.message : String(e) }
  } finally {
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* 临时目录，删不掉也无所谓 */ }
  }
}
