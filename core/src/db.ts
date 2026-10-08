/* 数据库适配层 —— 全项目唯一 import `node:sqlite` 的地方
 *
 * 为什么要有这一层（`docs/architecture/01-架构-进程分工与传输壳.md` §4.1）：
 *   `node:sqlite` 在 Node 24 还是 Release Candidate，不是 Stability 2。
 *   万一它在打包态或将来某个 Electron 大版本上掉链子，换成 `better-sqlite3`
 *   应该是改这一个文件，而不是全项目搜替换。
 *
 *   所以：**除本文件外，任何地方不得 import 'node:sqlite'。**
 *   换实现时也**只在构建期换**，不做运行时静默 fallback——
 *   静默降级会让「此刻到底哪个实现在跑」变成不可知，那种 bug 最难查。
 */

import { DatabaseSync, backup } from 'node:sqlite'
import { pathToFileURL } from 'node:url'

export type SqlValue = string | number | bigint | null | Uint8Array
export type SqlParam = SqlValue | Record<string, SqlValue>

export interface RunResult {
  changes: number | bigint
  lastInsertRowid: number | bigint
}

export interface Db {
  readonly path: string
  exec(sql: string): void
  all<T>(sql: string, ...params: SqlParam[]): T[]
  get<T>(sql: string, ...params: SqlParam[]): T | undefined
  run(sql: string, ...params: SqlParam[]): RunResult
  /** 事务。可嵌套（内层用 SAVEPOINT）。回调抛异常则整体回滚。 */
  tx<T>(fn: () => T): T
  /** 在线备份。WAL 下不能直接拷 .db 文件，必须走这个。 */
  backupTo(dest: string): Promise<void>
  close(): void
}

export interface OpenOptions {
  /** 只读打开。对拍、导出场景用。 */
  readonly?: boolean
  /** **不可变只读**（URI `?mode=ro&immutable=1`），隐含 readonly。
   *  SQLite 不读 WAL、不建 -shm/-wal、不申请任何锁——
   *  普通只读打开 WAL 库也会建伴随文件并持 SHARED 锁，
   *  而那两件事在迁移探针里都是雷（建文件要清、清文件丢数据、持锁挡别人 checkpoint）。
   *  用于迁移探针；并发变化必须在后续持锁连接中复查。备份核验另走 ATTACH URI。
   *  不支持 UNC 路径（含 localhost），本地长路径前缀 \\?\ 保留。 */
  immutable?: boolean
  /** 锁等待毫秒数。默认 5000。immutable 连接根本不上锁，这项没意义。 */
  busyTimeoutMs?: number
  /** 在任何文件写入 PRAGMA 前核对最终工作连接；抛错会直接关连接。 */
  beforeWrite?: (db: Db) => void
}

export function openDb(path: string, opts: OpenOptions = {}): Db {
  // localhost 会被 file URL 规范化为本地路径，必须在 URI 转换前拒绝 UNC。
  const normalized = path.replaceAll('\\', '/')
  if (opts.immutable && normalized.startsWith('//') && !/^\/\/\?\/[a-z]:\//i.test(normalized))
    throw new Error(`immutable 不支持 UNC 路径：${path}；请使用本地磁盘路径`)
  const readOnly = (opts.readonly ?? false) || (opts.immutable ?? false)
  const target = opts.immutable ? `${pathToFileURL(path).href}?mode=ro&immutable=1` : path
  const raw = new DatabaseSync(target, { open: true, readOnly })

  let txDepth = 0

  const db: Db = {
    path,

    exec(sql) {
      raw.exec(sql)
    },

    all<T>(sql: string, ...params: SqlParam[]): T[] {
      return raw.prepare(sql).all(...(params as never[])) as T[]
    },

    get<T>(sql: string, ...params: SqlParam[]): T | undefined {
      return raw.prepare(sql).get(...(params as never[])) as T | undefined
    },

    run(sql, ...params) {
      return raw.prepare(sql).run(...(params as never[])) as RunResult
    },

    tx<T>(fn: () => T): T {
      const name = `sp_${txDepth}`
      raw.exec(txDepth === 0 ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${name}`)
      txDepth++
      try {
        const out = fn()
        txDepth--
        raw.exec(txDepth === 0 ? 'COMMIT' : `RELEASE ${name}`)
        return out
      } catch (e) {
        txDepth--
        // 回滚本身再抛就没救了，但也不能把原始异常吞掉
        try {
          raw.exec(txDepth === 0 ? 'ROLLBACK' : `ROLLBACK TO ${name}; RELEASE ${name}`)
        } catch { /* 原始异常更重要，往上抛那个 */ }
        throw e
      }
    },

    async backupTo(dest) {
      await backup(raw, dest)
    },

    close() {
      raw.close()
    },
  }

  /* ── 每次开连接都要重设的 PRAGMA ──────────────────────────────
   * foreign_keys 是**连接级**的，不写进文件。schema 里那句
   * `PRAGMA foreign_keys = ON` 只对建库那一次的连接生效。
   * 忘了这一条，外键约束会在生产里悄无声息地不起作用。
   * journal_mode 相反，是写进文件的；这里重设一次只是保险。 */
  try {
    if (!readOnly) opts.beforeWrite?.(db)
    raw.exec(`PRAGMA busy_timeout = ${Math.max(0, opts.busyTimeoutMs ?? 5000)}`)
    if (!readOnly) {
      raw.exec('PRAGMA journal_mode = WAL')
      raw.exec('PRAGMA synchronous = NORMAL')
    }
    raw.exec('PRAGMA foreign_keys = ON')
  } catch (error) {
    raw.close()
    throw error
  }

  return db
}

/** 供自检与诊断用。不要在业务代码里依赖具体版本号。 */
export function sqliteVersion(db: Db): string {
  return db.get<{ v: string }>('SELECT sqlite_version() AS v')?.v ?? '未知'
}
