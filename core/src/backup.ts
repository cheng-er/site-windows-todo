import { constants, existsSync, mkdirSync, mkdtempSync, readdirSync, statSync, unlinkSync, openSync, readSync, closeSync, rmSync } from 'node:fs'
import { link, copyFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join, relative, resolve, isAbsolute, sep, basename } from 'node:path'
import type { Db } from './db.ts'
import { openDb } from './db.ts'
import { EXPECTED_SCHEMA_VERSION } from './open-app-db.ts'
import { checkDataFile } from './service/check-data.ts'
import type { DataCheckResult } from './service/check-data.ts'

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
  check?: BackupCheck
}
export interface BackupCheck extends DataCheckResult { checkedAtMs: number }
export interface CheckedBackup { lastSuccessAtMs: number; relativePath: string; check: BackupCheck; generationSequence?: number; fileName?: string; sha256?: string }

export interface BackupResult {
  ok: boolean
  kind: BackupKind
  skipped?: boolean
  relativePath?: string
  error?: string
  check?: BackupCheck
  warnings?: string[]
}

interface StoredBackupStatus {
  automatic: { businessDate: string; lastSuccessAtMs: number; relativePath: string; check?: BackupCheck } | null
  manual: { lastSuccessAtMs: number; relativePath: string } | null
  lastError: string | null
  automaticChecks: CheckedBackup[]
  checksTrusted: boolean
  historyWarning: string | null
  lastGenerationSequence: number
}

const emptyStored = (): StoredBackupStatus => ({ automatic: null, manual: null, lastError: null, automaticChecks: [], checksTrusted: true, historyWarning: null, lastGenerationSequence: 0 })
const object = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const integer = (v: unknown): v is number => Number.isSafeInteger(v) && Number(v) >= 0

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
      lastError: [stored.lastError, stored.historyWarning].filter(Boolean).join('；') || null,
    }
  }

  /** 按生成顺序找仍与检查记录字节一致的好备份；旧记录无摘要时不追认。 */
  latestCheckedBackup(): CheckedBackup | null {
    return this.#readStored().automaticChecks
      .filter(record => record.check.ok && this.#matchesCheckedFile(record))
      .sort((a, b) => b.generationSequence! - a.generationSequence!)[0] ?? null
  }

  #matchesCheckedFile(record: CheckedBackup): boolean {
    if (!this.#safeRelative(record.relativePath) || record.fileName !== basename(record.relativePath) || !record.sha256) return false
    try { return this.#sha256(join(this.#userDataDir, record.relativePath)) === record.sha256 }
    catch { return false } // 文件缺失、不可读或变成目录时，该记录不能证明检查通过。
  }

  #sha256(path: string): string {
    const fd = openSync(path, 'r')
    try {
      const hash = createHash('sha256'), buffer = Buffer.allocUnsafe(64 * 1024)
      let size: number
      while ((size = readSync(fd, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, size))
      return hash.digest('hex')
    } finally { closeSync(fd) }
  }

  async #publish(partial: string, dir: string, stem: string): Promise<string> {
    for (let sequence = 1; ; sequence++) {
      const target = join(dir, `${stem}${sequence === 1 ? '' : `-${sequence}`}.db`)
      try {
        try { await link(partial, target) }
        catch (error) {
          if (!['EXDEV', 'ENOSYS', 'ENOTSUP', 'EOPNOTSUPP', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
          await copyFile(partial, target, constants.COPYFILE_EXCL)
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
          // 目录占用属于路径错误，保持既有失败契约；已有文件则换序号重试。
          if (statSync(target).isDirectory()) throw new Error('备份目标被目录占用', { cause: error })
          continue
        }
        throw error
      }
      this.#unlinkIfExists(partial)
      return target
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
          return { ok: true, kind: 'automatic', skipped: true, relativePath: rel, ...(current.historyWarning ? { warnings: [current.historyWarning] } : {}) }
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
    const stem = `${prefix}-${businessDate}-${now}`
    let temporary: string | undefined
    let partialPath: string | undefined
    try {
      const stored = this.#readStored()
      mkdirSync(dir, { recursive: true })
      temporary = mkdtempSync(join(dir, '.backup-'))
      partialPath = join(temporary, 'snapshot.db.partial')
      await this.#db.backupTo(partialPath)
      this.#verify(partialPath)
      const check = kind === 'automatic'
        ? { ...checkDataFile(partialPath, { immutable: true }), checkedAtMs: this.#nowMs() }
        : undefined
      const finalPath = await this.#publish(partialPath, dir, stem)

      const warnings: string[] = []
      try {
        if (stored.historyWarning) warnings.push(stored.historyWarning)
        const identity = kind === 'automatic' ? { fileName: basename(finalPath), sha256: this.#sha256(finalPath) } : undefined
        const generationSequence = stored.lastGenerationSequence + 1
        const next: StoredBackupStatus = {
          automatic: kind === 'automatic'
            ? { businessDate, lastSuccessAtMs: now, relativePath: this.#relative(finalPath), check }
            : stored.automatic,
          manual: kind === 'manual'
            ? { lastSuccessAtMs: now, relativePath: this.#relative(finalPath) }
            : stored.manual,
          lastError: null,
          automaticChecks: kind === 'automatic' && check
            ? [...stored.automaticChecks, { lastSuccessAtMs: now, relativePath: this.#relative(finalPath), check, generationSequence, ...identity }]
            : stored.automaticChecks,
          checksTrusted: stored.checksTrusted,
          historyWarning: stored.historyWarning,
          lastGenerationSequence: kind === 'automatic' ? generationSequence : stored.lastGenerationSequence,
        }
        this.#writeStored(next)
        if (kind === 'automatic') {
          if (next.checksTrusted) this.#pruneAutomatic()
          this.#writeStored({ ...next, automaticChecks: next.automaticChecks.filter(r => this.#safeRelative(r.relativePath) && existsSync(join(this.#userDataDir, r.relativePath))) })
        }
      } catch (error) {
        // 正式快照已经落地，历史记录/轮换失败只能返回警告。
        const message = `备份已生成，但记录或轮换处理失败：${error instanceof Error ? error.message : String(error)}`
        warnings.push(message); this.#noteLastError(message)
      }
      try { rmSync(temporary, { recursive: true, force: true }) }
      catch (error) {
        const message = `备份已生成，但临时目录清理失败：${error instanceof Error ? error.message : String(error)}`
        warnings.push(message); this.#noteLastError(message)
      }
      return { ok: true, kind, relativePath: this.#relative(finalPath), ...(check ? { check } : {}), ...(warnings.length ? { warnings } : {}) }
    } catch (error) {
      if (partialPath) { this.#unlinkIfExists(partialPath); this.#removeSidecars(partialPath) }
      console.error('备份失败原始诊断：', error)
      let message = error instanceof Error ? error.message : String(error)
      try { if (temporary) rmSync(temporary, { recursive: true, force: true }) }
      catch (cleanupError) { message += `；临时目录清理失败：${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}` }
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
    const backup = openDb(path, { immutable: true })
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
    const protectedPath = this.latestCheckedBackup()?.relativePath
    const files = readdirSync(this.#autoDir, { withFileTypes: true })
      .filter(entry => entry.isFile() && /^auto-\d{4}-\d{2}-\d{2}-\d+(?:-\d+)?\.db$/.test(entry.name))
      .map(entry => {
        const path = join(this.#autoDir, entry.name)
        return { path, mtime: statSync(path).mtimeMs }
      })
      .sort((a, b) => b.mtime - a.mtime)
    for (const entry of files.slice(AUTO_RETENTION)) {
      if (this.#relative(entry.path) !== protectedPath) this.#unlinkIfExists(entry.path)
    }
  }

  #readStored(): StoredBackupStatus {
    const broken = (message: string): StoredBackupStatus => ({ ...emptyStored(), checksTrusted: false, historyWarning: `${message}；检查记录不可信，跳过自动备份轮换删除` })
    const hasAutomaticFiles = () => existsSync(this.#autoDir) && readdirSync(this.#autoDir).some(n => n.endsWith('.db'))
    try {
      const raw = this.#db.get<{ v: string }>('SELECT v FROM meta WHERE k = ?', META_KEY)?.v
      if (raw === undefined) {
        if (hasAutomaticFiles()) return broken('备份检查记录缺失')
        return emptyStored()
      }
      const value: unknown = JSON.parse(raw)
      const issue = (v: unknown): boolean => object(v) && ['table', 'field', 'value', 'reason'].every(k => typeof v[k] === 'string') && ['rowId', 'itemId'].every(k => v[k] === null || typeof v[k] === 'string')
      const check = (v: unknown): v is BackupCheck => object(v) && typeof v.ok === 'boolean' && integer(v.checkedAtMs) && integer(v.totalIssues) && Array.isArray(v.issues) && v.issues.every(issue) && v.issues.length <= v.totalIssues && v.ok === (v.totalIssues === 0)
      const record = (v: unknown): boolean => object(v) && integer(v.lastSuccessAtMs) && typeof v.relativePath === 'string' && this.#safeRelative(v.relativePath) && (v.check === undefined || check(v.check))
      if (!object(value)) return broken('备份记录不是对象')
      let invalid = false
      const automaticChecks: CheckedBackup[] = []
      if (value.automaticChecks === undefined ? hasAutomaticFiles() : !Array.isArray(value.automaticChecks)) invalid = true
      if (Array.isArray(value.automaticChecks)) value.automaticChecks.forEach((v: unknown, index) => {
        if (!record(v) || !object(v) || !check(v.check) || (v.generationSequence !== undefined && !integer(v.generationSequence))) { invalid = true; return }
        const identityValid = typeof v.fileName === 'string' && v.fileName === basename(v.relativePath as string) && typeof v.sha256 === 'string' && /^[a-f0-9]{64}$/.test(v.sha256)
        if (!identityValid) invalid = true
        automaticChecks.push({ lastSuccessAtMs: v.lastSuccessAtMs as number, relativePath: v.relativePath as string, check: v.check, generationSequence: (v.generationSequence as number | undefined) ?? index + 1, ...(identityValid ? { fileName: v.fileName as string, sha256: v.sha256 as string } : {}) })
      })
      const automatic = value.automatic == null ? null : record(value.automatic) && object(value.automatic) && typeof value.automatic.businessDate === 'string' ? value.automatic as unknown as StoredBackupStatus['automatic'] : null
      const manual = value.manual == null ? null : record(value.manual) ? value.manual as StoredBackupStatus['manual'] : null
      if ((value.automatic != null && !automatic) || (value.manual != null && !manual)) invalid = true
      if ((value.checksTrusted !== undefined && typeof value.checksTrusted !== 'boolean') || (value.lastGenerationSequence !== undefined && !integer(value.lastGenerationSequence))) invalid = true
      const checksTrusted = !invalid && value.checksTrusted !== false
      const historyWarning = checksTrusted ? null : typeof value.historyWarning === 'string' && value.historyWarning ? value.historyWarning : '备份检查记录含不合法元素（已忽略）；检查记录不可信，跳过自动备份轮换删除'
      return {
        automatic, manual,
        lastError: typeof value.lastError === 'string' ? value.lastError : null,
        automaticChecks, checksTrusted, historyWarning,
        lastGenerationSequence: automaticChecks.reduce((max, r) => Math.max(max, r.generationSequence!), integer(value.lastGenerationSequence) ? value.lastGenerationSequence : 0),
      }
    } catch (error) {
      return broken(`backup_status_v1 记录无法读取或不是合法 JSON：${error instanceof Error ? error.message : String(error)}`)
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
      ...(value && 'check' in value && value.check ? { check: value.check } : {}),
    }
  }

  #relative(path: string): string {
    return relative(this.#userDataDir, path).split(sep).join('/')
  }

  #safeRelative(path: string): boolean {
    if (path === '' || isAbsolute(path) || path.includes('\0')) return false
    const rel = relative(resolve(this.#userDataDir), resolve(this.#userDataDir, path))
    return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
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
