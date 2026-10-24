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
import { spawn } from 'node:child_process'

export type SqlValue = string | number | bigint | null | Uint8Array
export type SqlParam = SqlValue | Record<string, SqlValue>

export interface RunResult {
  changes: number | bigint
  lastInsertRowid: number | bigint
}

export interface Db {
  readonly path: string
  /** 当前连接是否在 db.tx 回调内；供事务内服务接口检查调用边界。 */
  readonly inTransaction: boolean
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
  /** 仅当前连接 main 库的页面缓存建议上限，单位 KiB；按需分配，不写入库文件。 */
  cacheSizeKiB?: number
  /** 在任何文件写入 PRAGMA 前核对最终工作连接；抛错会直接关连接。 */
  beforeWrite?: (db: Db) => void
}

export function openDb(path: string, opts: OpenOptions = {}): Db {
  if (opts.cacheSizeKiB !== undefined && (!Number.isInteger(opts.cacheSizeKiB) || opts.cacheSizeKiB < 1 || opts.cacheSizeKiB > 2147483647))
    throw new RangeError('cacheSizeKiB 须为 1–2147483647 的整数')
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
    get inTransaction() { return txDepth > 0 },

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
    if (opts.cacheSizeKiB !== undefined) raw.exec(`PRAGMA main.cache_size = -${opts.cacheSizeKiB}`)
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

export interface CheckpointResult { busy: number; log: number; checkpointed: number }

/** SQLite 非 WAL 库返回 -1/-1，不能把两个相等的哨兵值当作成功。 */
export function checkpointCompleted(result: CheckpointResult | undefined): boolean {
  return !!result && result.busy === 0 && Number.isInteger(result.log) && result.log >= 0
    && Number.isInteger(result.checkpointed) && result.checkpointed >= 0 && result.log === result.checkpointed
}

/** 独立的无窗口 SQLite 工作进程。函数内依赖必须自包含：构建后也直接执行这段代码。
 * 不在预检失败时 close：SQLite 最后一个可写连接 close 本身就可能 checkpoint。
 * 父进程在备份/核验失败时终止工作进程，让 OS 释放锁，原库不发生 close 副作用。
 */
function exclusiveCheckpointWorker(completed: typeof checkpointCompleted): void {
  const { DatabaseSync: Driver } = require('node:sqlite') as typeof import('node:sqlite')
  const { existsSync, statSync } = require('node:fs') as typeof import('node:fs')
  let connection: InstanceType<typeof Driver> | undefined
  process.on('disconnect', () => process.exit(1))
  process.on('message', (message: { path?: string; checkpoint?: boolean }) => {
    try {
      if (message.path) {
        connection = new Driver(message.path)
        // 必须早于第一次访问 WAL。EXCLUSIVE locking_mode 排除读连接；BEGIN EXCLUSIVE 单独不够。
        connection.exec('PRAGMA busy_timeout=0; PRAGMA main.locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE; ROLLBACK')
        process.send!({ locked: true })
      } else if (message.checkpoint && connection) {
        // 仅在父进程已完成备份之后允许切换日志模式（也支持只有 SHM 的旧库）。
        connection.exec('PRAGMA journal_mode=WAL')
        const result = connection.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get() as unknown as CheckpointResult
        if (!completed(result)) throw new Error(`检查点未完成：${JSON.stringify(result)}`)
        const path = connection.location()!
        if (existsSync(path + '-journal') && statSync(path + '-journal').size === 0) {
          // SQLite 自己清理无数据的旧 journal；仍持排他锁，不手动删除伴随文件。
          connection.exec('PRAGMA journal_mode=DELETE; PRAGMA journal_mode=WAL')
        }
        connection.close()
        // EXCLUSIVE 模式使用堆内 WAL 索引，旧 -shm 可能仍在。让 SQLite 普通连接自行清理。
        connection = new Driver(path)
        connection.exec('PRAGMA busy_timeout=0')
        connection.prepare('SELECT count(*) FROM sqlite_master').get()
        connection.close()
        process.send!({ result }, () => process.exit(0))
      }
    } catch (error) {
      process.send!({ error: error instanceof Error ? error.message : String(error) }, () => process.exit(1))
    }
  })
}

/** beforeCheckpoint 在排他锁持有期间执行；成功返回才允许写原库。失败时不 close 原连接。 */
export function checkpointWithExclusiveBackup(path: string, beforeCheckpoint: () => void): Promise<CheckpointResult> {
  return new Promise((resolve, reject) => {
    const env: NodeJS.ProcessEnv = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
    delete env.NODE_OPTIONS
    const child = spawn(process.execPath, ['-e', `(${exclusiveCheckpointWorker.toString()})(${checkpointCompleted.toString()})`], {
      windowsHide: true, env,
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    })
    let error: Error | undefined, result: CheckpointResult | undefined, stderr = ''
    child.stderr?.on('data', chunk => { stderr = (stderr + String(chunk)).slice(-2000) })
    child.on('error', reason => { error = reason })
    child.on('message', (message: { locked?: boolean; result?: CheckpointResult; error?: string }) => {
      if (message.error) error = new Error(message.error)
      if (message.result) result = message.result
      if (message.locked) {
        try { beforeCheckpoint(); child.send({ checkpoint: true }) }
        catch (reason) { error = reason instanceof Error ? reason : new Error(String(reason)); child.kill() }
      }
    })
    child.on('close', code => {
      if (!error && code === 0 && result) resolve(result)
      else reject(error ?? new Error(`日志合并进程退出（${code}）：${stderr}`))
    })
    child.send({ path }, reason => { if (reason) { error = reason; child.kill() } })
  })
}
