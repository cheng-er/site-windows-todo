import { existsSync, mkdirSync, readdirSync, renameSync, statSync, unlinkSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import type { Db } from './db.ts'
import { openDb } from './db.ts'
import { EXPECTED_SCHEMA_VERSION } from './open-app-db.ts'

const META_KEY = 'backup_status_v1'
/** 备份校验认的版本。**引用同一个常量，不写死**——写死的话升版本后每次备份都校验失败。 */
const SCHEMA_VERSION = String(EXPECTED_SCHEMA_VERSION)
const AUTO_RETENTION = 14

export type BackupKind = 'automatic' | 'manual'

export interface BackupStatus {
  dataPath: string
  itemCount: number
  dbSizeBytes: number
  running: boolean
  automatic: BackupRecord
  manual: BackupRecord
  lastError: string | null
}

export interface BackupRecord {
  lastSuccessAtMs: number | null
  relativePath: string | null
  exists: boolean
}

export interface BackupResult {
  ok: boolean
  kind: BackupKind
  skipped?: boolean
  relativePath?: string
  error?: string
}

interface StoredBackupStatus {
  automatic: { businessDate: string; lastSuccessAtMs: number; relativePath: string } | null
  manual: { lastSuccessAtMs: number; relativePath: string } | null
  lastError: string | null
}

export class BackupService {
  readonly #db: Db
  readonly #userDataDir: string
  readonly #autoDir: string
  readonly #manualDir: string
  readonly #nowMs: () => number
  readonly #today: () => string
  #running: Promise<BackupResult> | null = null
  /** R3：复用校验缓存——同一份文件（路径、大小、mtime 都不变）本进程只验一次，
   *  避免每 30 分钟跑一次完整检查。键是路径，指纹变了（被替换/改写）就重验。 */
  readonly #reuseCheck = new Map<string, { size: number; mtimeMs: number; ok: boolean; reason: string | null }>()

  constructor(deps: {
    db: Db
    userDataDir: string
    nowMs: () => number
    today: () => string
  }) {
    this.#db = deps.db
    this.#userDataDir = deps.userDataDir
    this.#autoDir = join(deps.userDataDir, '备份', '自动')
    this.#manualDir = join(deps.userDataDir, '备份', '手动')
    this.#nowMs = deps.nowMs
    this.#today = deps.today
  }

  status(): BackupStatus {
    const stored = this.#readStored()
    return {
      dataPath: this.#db.path,
      itemCount: this.#db.get<{ n: number }>('SELECT COUNT(*) AS n FROM items')?.n ?? 0,
      dbSizeBytes: this.#fileSize(this.#db.path),
      running: this.#running !== null,
      automatic: this.#record(stored.automatic),
      manual: this.#record(stored.manual),
      lastError: stored.lastError,
    }
  }

  run(kind: BackupKind): Promise<BackupResult> {
    if (this.#running) return this.#running
    const promise = this.#run(kind).finally(() => {
      if (this.#running === promise) this.#running = null
    })
    this.#running = promise
    return promise
  }

  async runAutomatic(): Promise<BackupResult> {
    const current = this.#readStored()
    /* I09：记录说今天备过还不算数——那份文件得真实存在且非空；
     * 文件被删了或是 0 字节就重新备份，不能只认 businessDate。 */
    const rel = current.automatic?.businessDate === this.#today()
      ? current.automatic.relativePath
      : null
    if (rel !== null && this.#safeRelative(rel)) {
      const abs = join(this.#userDataDir, rel)
      if (existsSync(abs) && this.#fileSize(abs) > 0) {
        /* R3：存在且非空只是廉价预检——文件可能早被换成坏库。
         * 复用记录之前先轻量校验：只读打开、schema 版本对、quick_check 过；
         * 任一不过都当缺失处理：重备，并把原因留在 lastError 给设置页看。 */
        const check = this.#checkReusable(abs)
        if (check.ok) {
          return { ok: true, kind: 'automatic', skipped: true, relativePath: rel }
        }
        const result = await this.run('automatic')
        /* 重备成功会把 lastError 清成 null——校验失败的原因补写回去，
         * 设置页才看得到「上一份为什么被换掉」。 */
        if (result.ok) this.#noteLastError(`当天自动备份校验不过（${check.reason}），已重新备份`)
        return result
      }
    }
    return this.run('automatic')
  }

  async #run(kind: BackupKind): Promise<BackupResult> {
    const now = this.#nowMs()
    const businessDate = this.#today()
    const dir = kind === 'automatic' ? this.#autoDir : this.#manualDir
    const prefix = kind === 'automatic' ? 'auto' : 'manual'
    const filename = `${prefix}-${businessDate}-${now}.db`
    const finalPath = join(dir, filename)
    const partialPath = `${finalPath}.partial`
    try {
      mkdirSync(dir, { recursive: true })
      this.#unlinkIfExists(partialPath)
      await this.#db.backupTo(partialPath)
      this.#verify(partialPath)
      renameSync(partialPath, finalPath)
      if (kind === 'automatic') this.#pruneAutomatic()

      const stored = this.#readStored()
      const next: StoredBackupStatus = {
        automatic: kind === 'automatic'
          ? { businessDate, lastSuccessAtMs: now, relativePath: this.#relative(finalPath) }
          : stored.automatic,
        manual: kind === 'manual'
          ? { lastSuccessAtMs: now, relativePath: this.#relative(finalPath) }
          : stored.manual,
        lastError: null,
      }
      this.#writeStored(next)
      return { ok: true, kind, relativePath: this.#relative(finalPath) }
    } catch (error) {
      this.#unlinkIfExists(partialPath)
      this.#removeSidecars(partialPath)
      console.error('备份失败原始诊断：', error)
      const message = error instanceof Error ? error.message : String(error)
      try {
        const stored = this.#readStored()
        this.#writeStored({ ...stored, lastError: message })
      } catch {
        // Keep the original backup error; a broken meta table must not erase it.
      }
      return { ok: false, kind, error: message }
    }
  }

  /** 复用前的轻量校验：指纹命中缓存就直接用结论，不重复开库检查。 */
  #checkReusable(abs: string): { ok: boolean; reason: string | null } {
    let st: ReturnType<typeof statSync>
    try { st = statSync(abs) } catch { return { ok: false, reason: '读不到文件' } }
    const cached = this.#reuseCheck.get(abs)
    if (cached && cached.size === st.size && cached.mtimeMs === st.mtimeMs) {
      return { ok: cached.ok, reason: cached.reason }
    }
    const result = this.#probe(abs)
    this.#reuseCheck.set(abs, { size: st.size, mtimeMs: st.mtimeMs, ...result })
    return result
  }

  /** 只读打开那份备份，查 schema 版本与 quick_check——只查不验写，失败给原因。 */
  #probe(abs: string): { ok: boolean; reason: string | null } {
    let db: Db | null = null
    try {
      db = openDb(abs, { readonly: true })
      const schema = db.get<{ v: string }>("SELECT v FROM meta WHERE k='schema_version'")?.v
      if (schema !== SCHEMA_VERSION) {
        return { ok: false, reason: `schema_version=${schema ?? 'missing'}` }
      }
      const quick = db.get<{ quick_check: string }>('PRAGMA quick_check')?.quick_check
      if (quick !== 'ok') return { ok: false, reason: `quick_check=${quick ?? 'unknown'}` }
      return { ok: true, reason: null }
    } catch (e) {
      return { ok: false, reason: e instanceof Error ? e.message : String(e) }
    } finally {
      try { db?.close() } catch { /* 关不掉不挡结论 */ }
      this.#removeSidecars(abs)
    }
  }

  #noteLastError(message: string): void {
    try {
      const stored = this.#readStored()
      this.#writeStored({ ...stored, lastError: message })
    } catch { /* meta 表坏了也不许把备份结果弄丢 */ }
  }

  #verify(path: string): void {
    const backup = openDb(path, { readonly: true })
    try {
      const integrity = backup.get<{ integrity_check: string }>('PRAGMA integrity_check')?.integrity_check
      if (integrity !== 'ok') throw new Error(`备份 integrity_check=${integrity ?? 'unknown'}`)
      const schema = backup.get<{ v: string }>("SELECT v FROM meta WHERE k = 'schema_version'")?.v
      if (schema !== SCHEMA_VERSION) throw new Error(`备份 schema_version=${schema ?? 'missing'}`)
    } finally {
      backup.close()
      this.#removeSidecars(path)
    }
  }

  #pruneAutomatic(): void {
    const files = readdirSync(this.#autoDir, { withFileTypes: true })
      .filter(entry => entry.isFile() && /^auto-\d{4}-\d{2}-\d{2}-\d+\.db$/.test(entry.name))
      .map(entry => {
        const path = join(this.#autoDir, entry.name)
        return { path, mtime: statSync(path).mtimeMs }
      })
      .sort((a, b) => b.mtime - a.mtime)
    for (const entry of files.slice(AUTO_RETENTION)) this.#unlinkIfExists(entry.path)
  }

  #readStored(): StoredBackupStatus {
    const raw = this.#db.get<{ v: string }>('SELECT v FROM meta WHERE k = ?', META_KEY)?.v
    if (!raw) return { automatic: null, manual: null, lastError: null }
    try {
      const value = JSON.parse(raw) as Partial<StoredBackupStatus>
      return {
        automatic: value.automatic ?? null,
        manual: value.manual ?? null,
        lastError: typeof value.lastError === 'string' ? value.lastError : null,
      }
    } catch {
      return { automatic: null, manual: null, lastError: 'backup_status_v1 不是合法 JSON' }
    }
  }

  #writeStored(value: StoredBackupStatus): void {
    this.#db.run(
      'INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v',
      META_KEY,
      JSON.stringify(value),
    )
  }

  #record(value: StoredBackupStatus['automatic'] | StoredBackupStatus['manual']): BackupRecord {
    const relativePath = value?.relativePath ?? null
    return {
      lastSuccessAtMs: value?.lastSuccessAtMs ?? null,
      relativePath,
      exists: relativePath !== null && this.#safeRelative(relativePath)
        ? existsSync(join(this.#userDataDir, relativePath))
        : false,
    }
  }

  #relative(path: string): string {
    return relative(this.#userDataDir, path).split(sep).join('/')
  }

  #safeRelative(path: string): boolean {
    return path !== '' && !path.startsWith('/') && !path.includes('..')
  }

  #fileSize(path: string): number {
    try { return statSync(path).size } catch { return 0 }
  }

  #unlinkIfExists(path: string): void {
    try { unlinkSync(path) } catch { /* no partial is the desired state */ }
  }

  #removeSidecars(path: string): void {
    this.#unlinkIfExists(`${path}-wal`)
    this.#unlinkIfExists(`${path}-shm`)
  }
}
