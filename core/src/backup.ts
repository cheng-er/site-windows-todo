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
export interface CheckedBackup { lastSuccessAtMs: number; relativePath: string; check: BackupCheck; generationSequence?: number; fileName?: string; sha256?: string; recheckedAtMs?: number }

export interface RecheckBackupsResult {
  /** 核实流程是否完整走完；false 时原记录未被改动，其余字段仍是本次已核实部分的真实结果。 */
  ok: boolean
  /** ok=false 时的原因。 */
  error?: string
  /** 本次重新核实的开始时间；新记录以此标记「重新核实于」。 */
  recheckedAtMs: number
  /** 备份目录中按命名规则实际枚举到的自动备份文件数（含未通过与无法核实的）。 */
  total: number
  /** 本次只读检查通过的文件数；ok=false 时同样是本次已完成的通过数，不是已落库的可信数。 */
  passed: number
  /** 未通过或无法核实的文件——仍保留在磁盘上，不会被本流程删除。 */
  failed: { fileName: string; relativePath: string; reason: string }[]
  /** 原始历史无法证明可靠全序。 */
  orderUncertain: boolean
  /** 顺序不确定的原因清单；与 failed 的只读检查失败原因分开。 */
  orderUncertainReasons: string[]
  /** 本次是否重建了检查记录。顺序不确定、有无法核实的文件、或一份都没通过时只报告，原记录一个字节都不改。 */
  recordsWritten: boolean
  /** 本次是否恢复了轮换删除；只在重建了记录时可能为 true。无自动备份文件仍按设计方例外恢复。 */
  rotationRestored: boolean
}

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
  /** 升级来源登记：本版第一次写检查历史时，备份目录里已有的旧版自动备份文件名。
   *  null 表示还没登记。只有登记在册的无记录文件才能确定比一切有序号的备份更旧。 */
  legacyFiles: string[] | null
}

const AUTO_NAME = /^auto-\d{4}-\d{2}-\d{2}-\d+(?:-\d+)?\.db$/
const emptyStored = (): StoredBackupStatus => ({ automatic: null, manual: null, lastError: null, automaticChecks: [], checksTrusted: true, historyWarning: null, lastGenerationSequence: 0, legacyFiles: null })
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
  #rechecking: Promise<RecheckBackupsResult> | null = null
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

  /** 按生成序号从新到旧逐份核对，找到第一份仍与检查记录字节一致的好备份即返回；
   *  最新一份相符时不再读取更早候选。旧记录无摘要时不追认。 */
  latestCheckedBackup(): CheckedBackup | null {
    const candidates = this.#readStored().automaticChecks
      .filter(record => record.check.ok)
      .toSorted((a, b) => b.generationSequence! - a.generationSequence!)
    return candidates.find(record => this.#matchesCheckedFile(record)) ?? null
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
    const promise = Promise.resolve(this.#rechecking)
      .catch(() => { /* 核实失败不挡后续备份 */ })
      .then(() => this.#run(kind))
      .finally(() => { if (this.#running === promise) this.#running = null })
    this.#running = promise
    return promise
  }

  /** 重新核实现存的全部自动备份：逐份按独立单文件快照做只读检查并计算摘要。
   *  旁边有未合并 -wal/-shm 的文件判为无法核实（检查对象与摘要无法对应同一份字节），文件保留、不认作通过。
   *  只采信原始 JSON 中确有的安全整数序号，且文件名与 SHA256 必须相符；没有可靠序号的文件必须
   *  在升级时登记的旧版备份清单里，才能确定排在最旧（旧版文件本身从不被轮换删除）。
   *  只有「顺序确定、每份都核实得了、至少一份通过」时才重建记录并恢复轮换；其余情况只报告，
   *  不写任何记录——原有的序号和冲突证据原样留着，下次核实还看得到（设计方 r3 定的收窄规则）。
   *  先全部在内存里算完，最后一次性写入——中途失败或中断不改动原记录。
   *  与 run() 互斥：一边在跑时另一边排队等它结束。 */
  recheckBackups(): Promise<RecheckBackupsResult> {
    if (this.#rechecking) return this.#rechecking
    const promise = Promise.resolve(this.#running)
      .catch(() => { /* 进行中的备份失败也照常核实 */ })
      .then(() => this.#recheck())
      .finally(() => { if (this.#rechecking === promise) this.#rechecking = null })
    this.#rechecking = promise
    return promise
  }

  #recheck(): RecheckBackupsResult {
    const recheckedAtMs = this.#nowMs()
    const failed: RecheckBackupsResult['failed'] = []
    const orderUncertainReasons: string[] = []
    /* 能写出记录的文件先带 keptSequence 收集、最后统一重排：
     * keptSequence 是文件名与 SHA256 都对得上旧记录时沿用的原序号；null 表示没有可靠序号。 */
    const verified: { record: CheckedBackup; keptSequence: number | null; createdMs: number; attempt: number }[] = []
    let total = 0
    let passed = 0
    let unverifiable = 0
    try {
      const stored = this.#readStored()
      const entries = (() => {
        try {
          return readdirSync(this.#autoDir, { withFileTypes: true })
            .flatMap(entry => {
              const match = entry.isFile() && /^auto-\d{4}-\d{2}-\d{2}-(\d+)(?:-(\d+))?\.db$/.exec(entry.name)
              return match ? [{ name: entry.name, createdMs: Number(match[1]!), attempt: Number(match[2] ?? '1') }] : []
            })
            .toSorted((a, b) => a.createdMs - b.createdMs || a.attempt - b.attempt)
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
          throw error
        }
      })()
      total = entries.length
      // 直接读原始存盘 JSON，避免把 #readStored 的兼容补序号当成真实生成证据。
      // 保留同一文件的所有记录；不能先按路径 last-wins 再核对摘要。
      const previous = new Map<string, Record<string, unknown>[]>()
      if (total > 0) {
        try {
          const raw: unknown = JSON.parse(this.#db.get<{ v: string }>('SELECT v FROM meta WHERE k = ?', META_KEY)?.v ?? '{}')
          if (!object(raw) || (raw.automaticChecks !== undefined && !Array.isArray(raw.automaticChecks))) {
            orderUncertainReasons.push('原始备份记录结构不合法，无法确定生成顺序')
          } else if (Array.isArray(raw.automaticChecks)) {
            /* 已有本版历史时，旧版登记是旧版文件永久保护的唯一来源：缺失或损坏就不知道哪些文件受保护，
             * 重建会把登记写成空清单、让旧版文件重新进入轮换——只报告，原记录（含损坏的登记）原样留着。 */
            const registry = raw.legacyFiles
            const registryValid = Array.isArray(registry) && registry.every(n => typeof n === 'string' && AUTO_NAME.test(n))
            if (raw.automaticChecks.length > 0 && !registryValid) orderUncertainReasons.push('升级时登记的旧版备份清单缺失或损坏，无法确定哪些文件受旧版保护')
            for (const prior of raw.automaticChecks) {
              if (!object(prior) || typeof prior.relativePath !== 'string' || !this.#safeRelative(prior.relativePath)) {
                orderUncertainReasons.push('原始备份记录含无法识别文件的元素')
                continue
              }
              const relativePath = this.#relative(resolve(this.#userDataDir, prior.relativePath))
              const records = previous.get(relativePath) ?? []
              records.push(prior)
              previous.set(relativePath, records)
            }
          }
        } catch (error) {
          orderUncertainReasons.push(`原始备份记录无法读取：${error instanceof Error ? error.message : String(error)}`)
        }
      }
      const sequenceOwners = new Map<number, string>()
      // 逐份算摘要并按独立单文件快照做只读检查；失败的文件保留在磁盘、写进结果清单，不补摘要冒充原检查。
      for (const { name, createdMs, attempt } of entries) {
        const path = join(this.#autoDir, name)
        const relativePath = this.#relative(path)
        const priors = previous.get(relativePath) ?? []
        if (priors.length > 1) orderUncertainReasons.push(`${name}：同一文件有多条原始记录`)
        try {
          const sha256 = this.#sha256(path)
          let keptSequence: number | null = null
          for (const prior of priors) {
            // 无摘要的旧式记录与无记录文件可确定为最旧；其他身份缺失/失配不能授权删除。
            if (prior.sha256 === undefined) continue
            if (prior.fileName !== name || prior.sha256 !== sha256) {
              orderUncertainReasons.push(`${name}：原始记录的文件名或 SHA256 与当前字节不符`)
            } else if (!integer(prior.generationSequence)) {
              orderUncertainReasons.push(`${name}：摘要相符但缺少原始安全整数 generationSequence`)
            } else {
              const owner = sequenceOwners.get(prior.generationSequence)
              if (owner !== undefined) orderUncertainReasons.push(`${name} 与 ${owner}：相符记录的原始序号重复`)
              sequenceOwners.set(prior.generationSequence, name)
              if (priors.length === 1) keptSequence = prior.generationSequence
            }
          }
          /* 旁边有未合并的 -wal/-shm 时主库字节不等于这份备份的真实内容，
           * 检查对象与摘要无法对应同一份字节：判为无法核实，文件保留、不认作通过。
           * 核实全程只走 immutable 只读与裸读摘要，不产生任何旁文件。 */
          if (existsSync(`${path}-wal`) || existsSync(`${path}-shm`)) {
            failed.push({ fileName: name, relativePath, reason: '无法核实：旁边存在未合并的 -wal/-shm 文件，文件已保留' })
            unverifiable++
            continue
          }
          const check: BackupCheck = { ...checkDataFile(path, { immutable: true }), checkedAtMs: this.#nowMs() }
          verified.push({ record: { lastSuccessAtMs: createdMs, relativePath, check, generationSequence: 0, fileName: name, sha256, recheckedAtMs }, keptSequence, createdMs, attempt })
          if (check.ok) passed++
          else failed.push({ fileName: name, relativePath, reason: `只读检查发现 ${check.totalIssues} 个问题` })
        } catch (error) {
          failed.push({ fileName: name, relativePath, reason: `无法核实：${error instanceof Error ? error.message : String(error)}` })
          unverifiable++
        }
      }
      /* 没有可靠序号的文件只能排最旧——前提是有来源证据证明它是升级前的旧版备份。
       * 不用文件名或 mtime 的墙钟时间判断：回拨后的新文件同样可能「看起来更早」。
       * 不在升级登记清单里（例如记录写失败留下的新文件）就无法确定先后。 */
      const legacy = new Set(this.#legacySnapshot(stored))
      for (const v of verified) {
        if (v.keptSequence === null && !legacy.has(v.record.fileName!)) {
          orderUncertainReasons.push(`${v.record.fileName}：没有可靠序号，也不在升级时登记的旧版备份清单里，无法确定先后`)
        }
      }
      const orderUncertain = orderUncertainReasons.length > 0
      // 任何一条不满足就只报告：不重排、不改信任状态、不清警告，原记录原样保留。
      if (total > 0 && (orderUncertain || unverifiable > 0 || passed === 0)) {
        return { ok: true, recheckedAtMs, total, passed, failed, orderUncertain, orderUncertainReasons, recordsWritten: false, rotationRestored: false }
      }
      /* 先检查续排空间再编号，避免成功写出读取层会拒绝的非安全整数。
       * 走到这里顺序已确定：可靠序号保持相对先后；其余（确定更早）按文件名时间放最前。 */
      let sequence = stored.lastGenerationSequence
      for (const originalSequence of sequenceOwners.keys()) sequence = Math.max(sequence, originalSequence)
      if (verified.length > Number.MAX_SAFE_INTEGER - sequence) throw new Error('生成序号空间不足，重建后将超过安全整数上界')
      const records = verified
        .toSorted((a, b) =>
          a.keptSequence === null || b.keptSequence === null
            ? (a.keptSequence === null ? 0 : 1) - (b.keptSequence === null ? 0 : 1) || a.createdMs - b.createdMs || a.attempt - b.attempt
            : a.keptSequence - b.keptSequence)
        .map(({ record }) => (record.generationSequence = ++sequence, record))
      // 走到这里：顺序确定、每份都核实得了、至少一份通过；或目录里没有任何自动备份文件
      // （设计方定的例外：无可保护对象）。两种情况都恢复可信。
      const byPath = new Map(records.map(record => [record.relativePath, record]))
      this.#writeStored({
        ...stored,
        automatic: stored.automatic && byPath.has(stored.automatic.relativePath)
          ? { ...stored.automatic, check: byPath.get(stored.automatic.relativePath)!.check }
          : stored.automatic,
        automaticChecks: records,
        checksTrusted: true,
        historyWarning: null,
        lastGenerationSequence: sequence,
        legacyFiles: [...legacy],
      })
      return { ok: true, recheckedAtMs, total, passed, failed, orderUncertain: false, orderUncertainReasons: [], recordsWritten: true, rotationRestored: true }
    } catch (error) {
      return { ok: false, error: `重建备份检查历史失败，原记录未改动：${error instanceof Error ? error.message : String(error)}`, recheckedAtMs, total, passed, failed, orderUncertain: orderUncertainReasons.length > 0, orderUncertainReasons, recordsWritten: false, rotationRestored: false }
    }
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
      // 必须在发布新快照之前登记，新文件才不会混进旧版清单。
      const legacyFiles = kind === 'automatic' ? this.#legacySnapshot(stored) : stored.legacyFiles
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
          legacyFiles,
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

  /** 升级来源登记：已登记就用登记的；原始记录里还没有任何本版自动备份记录（1.4.2 形态、记录缺失或空清单）时，
   *  此刻目录里的自动备份全是旧版留下的；已有本版历史却没登记，不认任何文件为旧版。 */
  #legacySnapshot(stored: StoredBackupStatus): string[] {
    if (stored.legacyFiles !== null) return stored.legacyFiles
    let noHistory: boolean
    try {
      const raw = this.#db.get<{ v: string }>('SELECT v FROM meta WHERE k = ?', META_KEY)?.v
      const value: unknown = raw === undefined ? {} : JSON.parse(raw)
      // 手动备份或记错误时也会写出空的 automaticChecks；只要还没有任何本版自动备份记录，就仍算没有历史。
      noHistory = object(value) && (value.automaticChecks === undefined || (Array.isArray(value.automaticChecks) && value.automaticChecks.length === 0))
    } catch { noHistory = false }
    if (!noHistory) return []
    try { return readdirSync(this.#autoDir, { withFileTypes: true }).filter(e => e.isFile() && AUTO_NAME.test(e.name)).map(e => e.name).toSorted() }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
  }

  #pruneAutomatic(): void {
    const latest = this.latestCheckedBackup()
    const protectedPath = latest?.relativePath
    /* 升级登记的旧版文件一律不自动删除，也不占保留份数：登记只证明「这个名字当时是旧文件」，
     * 证明不了现在的字节仍是那份旧内容（可能被换成更新的快照），据此判它更旧而删掉可能丢掉较新内容。
     * 旧版文件数量受旧版自身轮换限制，多占的空间有上限；用户可在备份目录里手动删。 */
    const legacy = new Set(this.#readStored().legacyFiles ?? [])
    const files = readdirSync(this.#autoDir, { withFileTypes: true })
      .filter(entry => entry.isFile() && /^auto-\d{4}-\d{2}-\d{2}-\d+(?:-\d+)?\.db$/.test(entry.name) && !legacy.has(entry.name))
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
        if (!record(v) || !object(v) || !check(v.check) || (v.generationSequence !== undefined && !integer(v.generationSequence)) || (v.recheckedAtMs !== undefined && !integer(v.recheckedAtMs))) { invalid = true; return }
        const identityValid = typeof v.fileName === 'string' && v.fileName === basename(v.relativePath as string) && typeof v.sha256 === 'string' && /^[a-f0-9]{64}$/.test(v.sha256)
        if (!identityValid) invalid = true
        automaticChecks.push({ lastSuccessAtMs: v.lastSuccessAtMs as number, relativePath: v.relativePath as string, check: v.check, generationSequence: (v.generationSequence as number | undefined) ?? index + 1, ...(identityValid ? { fileName: v.fileName as string, sha256: v.sha256 as string } : {}), ...(integer(v.recheckedAtMs) ? { recheckedAtMs: v.recheckedAtMs } : {}) })
      })
      const automatic = value.automatic == null ? null : record(value.automatic) && object(value.automatic) && typeof value.automatic.businessDate === 'string' ? value.automatic as unknown as StoredBackupStatus['automatic'] : null
      const manual = value.manual == null ? null : record(value.manual) ? value.manual as StoredBackupStatus['manual'] : null
      if ((value.automatic != null && !automatic) || (value.manual != null && !manual)) invalid = true
      if ((value.checksTrusted !== undefined && typeof value.checksTrusted !== 'boolean') || (value.lastGenerationSequence !== undefined && !integer(value.lastGenerationSequence))) invalid = true
      const legacyFiles = Array.isArray(value.legacyFiles) && value.legacyFiles.every(n => typeof n === 'string' && AUTO_NAME.test(n)) ? value.legacyFiles as string[] : null
      if (value.legacyFiles != null && legacyFiles === null) invalid = true
      const checksTrusted = !invalid && value.checksTrusted !== false
      const historyWarning = checksTrusted ? null : typeof value.historyWarning === 'string' && value.historyWarning ? value.historyWarning : '备份检查记录含不合法元素（已忽略）；检查记录不可信，跳过自动备份轮换删除'
      return {
        automatic, manual,
        lastError: typeof value.lastError === 'string' ? value.lastError : null,
        automaticChecks, checksTrusted, historyWarning,
        lastGenerationSequence: automaticChecks.reduce((max, r) => Math.max(max, r.generationSequence!), integer(value.lastGenerationSequence) ? value.lastGenerationSequence : 0),
        legacyFiles,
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
