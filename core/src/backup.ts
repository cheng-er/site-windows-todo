import { constants, existsSync, mkdirSync, mkdtempSync, readdirSync, statSync, unlinkSync, openSync, readSync, closeSync, rmSync, createReadStream } from 'node:fs'
import { link, copyFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join, relative, resolve, isAbsolute, sep, basename } from 'node:path'
import type { Db } from './db.ts'
import { openDb } from './db.ts'
import { EXPECTED_SCHEMA_VERSION } from './open-app-db.ts'
import { checkDataFile } from './service/check-data.ts'
import type { DataCheckResult } from './service/check-data.ts'
import { classifyWarning, classifyHistoryWarning, classifyFailure, BACKUP_MESSAGES } from './backup-warnings.ts'
import type { BackupWarning } from './backup-warnings.ts'

const META_KEY = 'backup_status_v1'
/** 备份校验认的版本。**引用同一个常量，不写死**——写死的话升版本后每次备份都校验失败。 */
const SCHEMA_VERSION = String(EXPECTED_SCHEMA_VERSION)
const AUTO_RETENTION = 14

export type BackupKind = 'automatic' | 'manual'

export interface BackupStatus {
  dataPath: string
  itemCount: number
  dbSizeBytes: number
  /** 备份 run 进行中。只覆盖 run——重新核实有独立的 rechecking。 */
  running: boolean
  /** 重新核实进行中。与 running 分开：界面不能把核实画成「正在备份」。 */
  rechecking: boolean
  automatic: BackupRecord
  manual: BackupRecord
  /** 最近一次备份尝试及成败。旧数据没有此字段 → null。
   *  本进程做过备份时取本进程最后一次的结果，否则取存盘记录；seq 仅供排查，不用来论新旧。 */
  lastAttempt: { atMs: number; kind: BackupKind; ok: boolean; seq: number } | null
  /** 最近一次尝试的**失败**原因。「快照已生成但留了尾巴」不是失败，走 warnings。 */
  lastError: string | null
  /** 本次尝试遗留的警告，按分类给固定中文句；原始异常只进 main 日志。
   *  只算「这一次尝试」的尾巴——持续历史警告走 historyWarning，不混进来（C2B-N03）。 */
  warnings: BackupWarning[]
  /** 持续历史警告：检查记录缺失/损坏/不可信，独立于本次 warnings 单独给出。 */
  historyWarning: BackupWarning | null
  /** 备份检查记录是否可信；false 时自动备份轮换删除暂停。界面按这个字段显示，不猜文案。 */
  checksTrusted: boolean
  /** 轮换删除是否暂停及其原因（= 不可信时的历史警告；恢复可信自动解除）。 */
  rotationPaused: boolean
  rotationPausedReason: string | null
  /** 升级时登记的旧版自动备份文件名；不自动删除，提示用户手动清理。 */
  legacyFiles: string[]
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
  /** 只放真正的失败。「快照已生成但……」类警告归 warnings——
   *  否则设置页会把一次成功备份画成「备份没有完成」（合并预检 S4）。 */
  lastError: string | null
  /** 最近一次尝试生成快照后遗留的警告，固定中文句，不含原始异常。 */
  warnings: string[]
  /** 最近一次备份尝试；旧记录没有此字段。seq 是本实例单调操作序号——论新旧只看它，
   *  不看墙钟（回拨后新尝试的 atMs 反而更小）；旧记录没有 seq 视为 0。 */
  lastAttempt: { atMs: number; kind: BackupKind; ok: boolean; seq: number } | null
  automaticChecks: CheckedBackup[]
  checksTrusted: boolean
  historyWarning: string | null
  lastGenerationSequence: number
  /** 升级来源登记：本版第一次写检查历史时，备份目录里已有的旧版自动备份文件名。
   *  null 表示还没登记。只有登记在册的无记录文件才能确定比一切有序号的备份更旧。 */
  legacyFiles: string[] | null
}

const AUTO_NAME = /^auto-\d{4}-\d{2}-\d{2}-\d+(?:-\d+)?\.db$/
const emptyStored = (): StoredBackupStatus => ({ automatic: null, manual: null, lastError: null, warnings: [], lastAttempt: null, automaticChecks: [], checksTrusted: true, historyWarning: null, lastGenerationSequence: 0, legacyFiles: null })

/* 本服务写进 lastError 的警告句前缀（S4 之前的形态）。
 * 读入时只按自己写过的句型归类——不猜陌生文本，陌生错误仍算失败。 */
const WARNING_PREFIXES = ['备份已生成，但', '当天自动备份校验不过'] as const
const object = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const integer = (v: unknown): v is number => Number.isSafeInteger(v) && Number(v) >= 0
const stringsArray = (v: unknown): v is unknown[] => Array.isArray(v) && v.every(x => typeof x === 'string')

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
  /** 本实例操作序号，只写进记录供排查，不用来论新旧。 */
  #attemptSeq = 0
  /** 本进程最后一次 run 的结果（C2B-R2-I01，设计方接手）：本进程做过备份，status 的尝试类字段
   *  （lastAttempt / lastError / warnings）就整体以它为准，不与存盘记录比新旧——本进程的尝试
   *  必然晚于启动前存盘的一切，也不受墙钟回拨、记录写失败影响。重启即丢，届时回到存盘记录。 */
  #session: { attempt: { atMs: number; kind: BackupKind; ok: boolean; seq: number }; error: string | null; warnings: string[] } | null = null
  /** 本进程里各 kind 最近一次发布成功的快照；有就优先于存盘记录（存盘可能没写进去）。 */
  #sessionRecord: Partial<Record<BackupKind, { lastSuccessAtMs: number; relativePath: string; check?: BackupCheck }>> = {}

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
    const session = this.#session
    const latestAttempt = session ? session.attempt : stored.lastAttempt
    const record = (kind: BackupKind): BackupRecord => this.#record(this.#sessionRecord[kind] ?? stored[kind])
    /* 元素按分类落成固定句（C2B-I02），同一句去重。 */
    const seen = new Set<string>()
    const warnings = (session ? session.warnings : stored.warnings)
      .map(classifyWarning)
      .filter(w => !seen.has(w.message) && (seen.add(w.message), true))
    const history = stored.historyWarning ? classifyHistoryWarning(stored.historyWarning) : null
    return {
      dataPath: this.#db.path,
      itemCount: this.#db.get<{ n: number }>('SELECT COUNT(*) AS n FROM items')?.n ?? 0,
      dbSizeBytes: this.#fileSize(this.#db.path),
      running: this.#running !== null,
      rechecking: this.#rechecking !== null,
      automatic: record('automatic'),
      manual: record('manual'),
      lastAttempt: latestAttempt ? { atMs: latestAttempt.atMs, kind: latestAttempt.kind, ok: latestAttempt.ok, seq: latestAttempt.seq } : null,
      /* 本次成功即清失败——上次失败的 lastError 不许盖过已发布的新快照（I01）。
       * 出 status 边界前先分类：带原始痕迹的失败原文落固定句，只进日志（R1-I01）。 */
      lastError: session ? session.error : stored.lastError === null ? null : classifyFailure(stored.lastError),
      warnings,
      historyWarning: history,
      checksTrusted: stored.checksTrusted,
      rotationPaused: !stored.checksTrusted,
      rotationPausedReason: stored.checksTrusted ? null : history?.message ?? '检查记录不可信，已暂停自动备份轮换删除',
      legacyFiles: stored.legacyFiles ?? [],
    }
  }

  /** 按生成序号从新到旧逐份核对，找到第一份仍与检查记录字节一致的好备份即返回；
   *  最新一份相符时不再读取更早候选。旧记录无摘要时不追认。 */
  latestCheckedBackup(): CheckedBackup | null {
    return this.#checkedCandidates().find(record => this.#matchesCheckedFile(record)) ?? null
  }

  /** 同 latestCheckedBackup，但摘要走异步流式读：每次一块、块间让出事件循环。
   *  界面只用它（设置页打开备份分节/备份完成/核实完成各取一次）；同步版留给内部与测试。 */
  async latestCheckedBackupAsync(): Promise<CheckedBackup | null> {
    for (const record of this.#checkedCandidates()) {
      if (await this.#matchesCheckedFileAsync(record)) return record
    }
    return null
  }

  /** 检查记录里「通过」的候选，按生成序号从新到旧。 */
  #checkedCandidates(): CheckedBackup[] {
    return this.#readStored().automaticChecks
      .filter(record => record.check.ok)
      .toSorted((a, b) => b.generationSequence! - a.generationSequence!)
  }

  #matchesCheckedFile(record: CheckedBackup): boolean {
    if (!this.#shaCheckable(record)) return false
    try { return this.#sha256(join(this.#userDataDir, record.relativePath)) === record.sha256 }
    catch { return false } // 文件缺失、不可读或变成目录时，该记录不能证明检查通过。
  }

  async #matchesCheckedFileAsync(record: CheckedBackup): Promise<boolean> {
    if (!this.#shaCheckable(record)) return false
    return await this.#sha256Async(join(this.#userDataDir, record.relativePath)) === record.sha256
  }

  #shaCheckable(record: CheckedBackup): boolean {
    return this.#safeRelative(record.relativePath) && record.fileName === basename(record.relativePath) && !!record.sha256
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

  /** 流式摘要：读不出（缺失/变成目录/权限）返回 null，调用方按「不相符」处理。 */
  async #sha256Async(path: string): Promise<string | null> {
    try {
      const hash = createHash('sha256')
      for await (const chunk of createReadStream(path)) hash.update(chunk)
      return hash.digest('hex')
    } catch { return null }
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

  /** 退出入口已停止调度和 RPC 后，排空在线备份及核实，避免关闭仍在使用的 SQLite 句柄。 */
  async settle(): Promise<void> {
    await Promise.allSettled([this.#running, this.#rechecking])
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

  async #recheck(): Promise<RecheckBackupsResult> {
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
          /* 原因只给固定中文句——原始异常（路径、SQLITE_*）进日志不上屏（I02）。 */
          console.error('重新核实读取原始备份记录的原始原因：', error)
          orderUncertainReasons.push('原始备份记录无法读取，无法确定生成顺序')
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
          /* 逐份算摘要走异步流式读：核实一批大备份不在事件循环上堵整个文件的时间。
           * 等待期间互斥仍由 #rechecking 承诺——别的备份/核实进来先排队。 */
          const sha256 = await this.#sha256Async(path)
          if (sha256 === null) throw new Error('无法读取文件计算摘要')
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
          const check: BackupCheck = { ...checkDataFile(path, { immutable: true, templateRoot: join(this.#userDataDir, '模板') }), checkedAtMs: this.#nowMs() }
          verified.push({ record: { lastSuccessAtMs: createdMs, relativePath, check, generationSequence: 0, fileName: name, sha256, recheckedAtMs }, keptSequence, createdMs, attempt })
          if (check.ok) passed++
          else failed.push({ fileName: name, relativePath, reason: `只读检查发现 ${check.totalIssues} 个问题` })
        } catch (error) {
          /* 原因只给固定中文句——原始异常进日志不上屏；文件名本身可以显示（I02）。 */
          console.error(`重新核实 ${name} 的原始原因：`, error)
          failed.push({ fileName: name, relativePath, reason: '无法核实：读取或检查没有完成' })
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
      /* 原始异常进日志不上屏；本服务自己写的失败细节（固定中文）可附在通用句后（I02）。 */
      console.error('重建备份检查历史的原始原因：', error)
      const detail = error instanceof Error && error.message === '生成序号空间不足，重建后将超过安全整数上界' ? `：${error.message}` : ''
      return { ok: false, error: `重建备份检查历史失败，原记录未改动${detail}`, recheckedAtMs, total, passed, failed, orderUncertain: orderUncertainReasons.length > 0, orderUncertainReasons, recordsWritten: false, rotationRestored: false }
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
         * 任一不过都当缺失处理：重备，并把原因留在 warnings 给设置页看。 */
        const check = this.#checkReusable(abs)
        if (check.ok) {
          return { ok: true, kind: 'automatic', skipped: true, relativePath: rel, ...(current.historyWarning ? { warnings: [classifyHistoryWarning(current.historyWarning).message] } : {}) }
        }
        const result = await this.run('automatic')
        /* 重备成功会把 lastError 清成 null——校验失败的原因补写回 **warnings**（不是
         * lastError：那份新备份是好的，设置页不该把它画成「备份没有完成」）。
         * 警告只落固定中文句；probe 的原始诊断已在 #probe 里进日志（R2）。 */
        if (result.ok) {
          this.#noteWarning(BACKUP_MESSAGES.rebacked)
          if (this.#session?.attempt.ok && !this.#session.warnings.includes(BACKUP_MESSAGES.rebacked)) this.#session.warnings.push(BACKUP_MESSAGES.rebacked)
        }
        return result
      }
    }
    return this.run('automatic')
  }

  async #run(kind: BackupKind): Promise<BackupResult> {
    const seq = ++this.#attemptSeq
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
        ? { ...checkDataFile(partialPath, { immutable: true, templateRoot: join(this.#userDataDir, '模板') }), checkedAtMs: this.#nowMs() }
        : undefined
      const finalPath = await this.#publish(partialPath, dir, stem)

      const warnings: string[] = []
      /* 只属于本次尝试的警告（不含持续历史警告）——进 status().warnings。 */
      const attemptWarnings: string[] = []
      try {
        if (stored.historyWarning) warnings.push(classifyHistoryWarning(stored.historyWarning).message)
        let identity: { fileName: string; sha256: string } | undefined
        if (kind === 'automatic') {
          const sha256 = await this.#sha256Async(finalPath)
          if (!sha256) throw new Error('备份文件摘要计算失败')
          identity = { fileName: basename(finalPath), sha256 }
        }
        const generationSequence = stored.lastGenerationSequence + 1
        const next: StoredBackupStatus = {
          automatic: kind === 'automatic'
            ? { businessDate, lastSuccessAtMs: now, relativePath: this.#relative(finalPath), check }
            : stored.automatic,
          manual: kind === 'manual'
            ? { lastSuccessAtMs: now, relativePath: this.#relative(finalPath) }
            : stored.manual,
          lastError: null,
          /* 警告是「这一次尝试」的尾巴：新一次成功先把上一次的清掉，
           * 本次若再出问题由后面的 #noteWarning 补进来。 */
          warnings: [],
          lastAttempt: { atMs: now, kind, ok: true, seq },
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
          if (next.checksTrusted) await this.#pruneAutomatic()
          this.#writeStored({ ...next, automaticChecks: next.automaticChecks.filter(r => this.#safeRelative(r.relativePath) && existsSync(join(this.#userDataDir, r.relativePath))) })
        }
      } catch (error) {
        // 正式快照已经落地，历史记录/轮换失败只能返回警告。
        /* 警告文本只存固定中文句——原始异常进日志，不进设置页（B 批文案规则）。
         * I01：记录写失败不许把已发布的快照画成失败——先记本次成功
         * （内存兜底 + 最小写：清掉上次失败的 lastError、更新 lastAttempt、补上发布记录），再报警告。 */
        console.error('备份记录或轮换处理原始原因：', error)
        const message = BACKUP_MESSAGES.recordsOrRotation
        this.#markPublished({ atMs: now, kind, seq, relativePath: this.#relative(finalPath), businessDate, check }, message)
        warnings.push(message); attemptWarnings.push(message)
      }
      try { rmSync(temporary, { recursive: true, force: true }) }
      catch (error) {
        console.error('备份临时目录清理原始原因：', error)
        const message = BACKUP_MESSAGES.tempCleanup
        warnings.push(message); attemptWarnings.push(message); this.#noteWarning(message)
      }
      this.#sessionRecord[kind] = { lastSuccessAtMs: now, relativePath: this.#relative(finalPath), ...(check ? { check } : {}) }
      this.#session = { attempt: { atMs: now, kind, ok: true, seq }, error: null, warnings: attemptWarnings }
      return { ok: true, kind, relativePath: this.#relative(finalPath), ...(check ? { check } : {}), ...(warnings.length ? { warnings } : {}) }
    } catch (error) {
      if (partialPath) { this.#unlinkIfExists(partialPath); this.#removeSidecars(partialPath) }
      console.error('备份失败原始诊断：', error)
      let message = error instanceof Error ? error.message : String(error)
      try { if (temporary) rmSync(temporary, { recursive: true, force: true }) }
      catch (cleanupError) {
        /* 清理失败同样只有固定中文尾巴——原始异常进日志（I01 同类出口）。 */
        console.error('备份临时目录清理原始原因：', cleanupError)
        message += '；临时目录清理没有完成'
      }
      /* 返回值/状态只放行分类后的文本：带原始痕迹的失败落固定句（I01）。 */
      const classified = classifyFailure(message)
      /* 失败也是「最近一次尝试」：上一次的警告不属于这次，一并清掉（C2B-R2-N02）。 */
      this.#session = { attempt: { atMs: now, kind, ok: false, seq }, error: classified, warnings: [] }
      try {
        const stored = this.#readStored()
        this.#writeStored({ ...stored, lastError: classified, warnings: [], lastAttempt: { atMs: now, kind, ok: false, seq } })
      } catch {
        // Keep the original backup error; a broken meta table must not erase it.
      }
      return { ok: false, kind, error: classified }
    }
  }

  /** 复用前的轻量校验：指纹命中缓存就直接用结论，不重复开库检查。
   *  reason 只给固定中文句——schema/quick_check 细节与原始异常一律进日志（R2）。 */
  #checkReusable(abs: string): { ok: boolean; reason: string | null } {
    let st: ReturnType<typeof statSync>
    try { st = statSync(abs) } catch (error) {
      console.error('当天自动备份复用校验原始诊断：', error)
      return { ok: false, reason: BACKUP_MESSAGES.rebacked }
    }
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
        console.error('当天自动备份复用校验原始诊断：schema_version =', schema ?? 'missing')
        return { ok: false, reason: BACKUP_MESSAGES.rebacked }
      }
      const quick = db.get<{ quick_check: string }>('PRAGMA quick_check')?.quick_check
      if (quick !== 'ok') {
        console.error('当天自动备份复用校验原始诊断：quick_check =', quick ?? 'unknown')
        return { ok: false, reason: BACKUP_MESSAGES.rebacked }
      }
      return { ok: true, reason: null }
    } catch (e) {
      console.error('当天自动备份复用校验原始诊断：', e)
      return { ok: false, reason: BACKUP_MESSAGES.rebacked }
    } finally {
      try { db?.close() } catch { /* 关不掉不挡结论 */ }
      this.#removeSidecars(abs)
    }
  }

  /** 快照已正式发布、但状态记录写不进去时的补记（I01）：试一笔最小写——清 lastError、
   *  更新 lastAttempt、留本条警告、补上本次发布记录，能写成功则重启后也有据；不碰 checks/序号等结构。
   *  本进程内的呈现不靠它：#run 结束时记的 #session 已是「本次成功、带警告」。 */
  #markPublished(attempt: { atMs: number; kind: BackupKind; seq: number; relativePath: string; businessDate: string; check?: BackupCheck }, message: string): void {
    try {
      let base: Record<string, unknown> = {}
      try {
        const raw = this.#db.get<{ v: string }>('SELECT v FROM meta WHERE k = ?', META_KEY)?.v
        if (raw !== undefined) {
          const parsed: unknown = JSON.parse(raw)
          if (object(parsed)) base = parsed
        }
      } catch { /* 原记录读不出就只写最小成功状态 */ }
      this.#writeStored({
        ...(base as unknown as StoredBackupStatus),
        ...(attempt.kind === 'automatic'
          ? { automatic: { businessDate: attempt.businessDate, lastSuccessAtMs: attempt.atMs, relativePath: attempt.relativePath, ...(attempt.check ? { check: attempt.check } : {}) } }
          : { manual: { lastSuccessAtMs: attempt.atMs, relativePath: attempt.relativePath } }),
        lastError: null,
        lastAttempt: { atMs: attempt.atMs, kind: attempt.kind, ok: true, seq: attempt.seq },
        warnings: [message],
      })
    } catch (error) {
      console.error('备份状态最小写入原始原因：', error)
    }
  }

  /* 「快照已生成但尾巴没收干净」写进 warnings，不是 lastError——
   * lastError 只放真正的失败，两个分开设置页才画不错（S4）。 */
  #noteWarning(message: string): void {
    try {
      const stored = this.#readStored()
      if (stored.warnings.includes(message)) return
      this.#writeStored({ ...stored, warnings: [...stored.warnings, message] })
    } catch (error) {
      /* meta 读写坏了：本进程内警告已在 #session 里，不会丢；只是重启后看不到。 */
      console.error('备份警告写入原始原因：', error)
    }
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

  /* 找「受保护的最近好备份」要整读候选文件算摘要——走异步版，
   * 免得自动备份线程在主进程事件循环上堵一个大文件的读取时间。 */
  async #pruneAutomatic(): Promise<void> {
    const latest = await this.latestCheckedBackupAsync()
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
      if (value.warnings !== undefined && !stringsArray(value.warnings)) invalid = true
      if (value.lastAttempt != null) {
        const a = value.lastAttempt
        /* seq 是旧版没有的新字段：缺失视为 0，存在但必须是非负安全整数，否则整笔记录不可信。 */
        if (!(object(a) && integer(a.atMs) && (a.kind === 'automatic' || a.kind === 'manual') && typeof a.ok === 'boolean' && (a.seq === undefined || integer(a.seq)))) invalid = true
      }
      const checksTrusted = !invalid && value.checksTrusted !== false
      const historyWarning = checksTrusted ? null : typeof value.historyWarning === 'string' && value.historyWarning ? value.historyWarning : '备份检查记录含不合法元素（已忽略）；检查记录不可信，跳过自动备份轮换删除'
      const rawError = typeof value.lastError === 'string' ? value.lastError : null
      /* 旧形态把「快照已生成但……」这类警告混进 lastError，设置页会把它画成「备份没有完成」。
       * 读入时按本服务自己写过的固定前缀挪回 warnings——只认写过的句型，陌生错误仍算失败。 */
      const strayWarning = rawError !== null && WARNING_PREFIXES.some(prefix => rawError.startsWith(prefix))
      const warnings: string[] = [
        ...(stringsArray(value.warnings) ? value.warnings.filter((w): w is string => typeof w === 'string') : []),
        ...(strayWarning ? [rawError!] : []),
      ]
      const lastAttempt = object(value.lastAttempt)
        ? { atMs: value.lastAttempt.atMs as number, kind: value.lastAttempt.kind as BackupKind, ok: value.lastAttempt.ok as boolean, seq: integer(value.lastAttempt.seq) ? value.lastAttempt.seq : 0 }
        : null
      return {
        automatic, manual,
        lastError: strayWarning ? null : rawError,
        warnings, lastAttempt,
        automaticChecks, checksTrusted, historyWarning,
        lastGenerationSequence: automaticChecks.reduce((max, r) => Math.max(max, r.generationSequence!), integer(value.lastGenerationSequence) ? value.lastGenerationSequence : 0),
        legacyFiles,
      }
    } catch (error) {
      /* 原始解析异常（JSON.parse 报错、驱动错误）进日志，historyWarning 只留固定中文（I02/N03）。 */
      console.error('backup_status_v1 记录原始解析异常：', error)
      return broken('备份检查记录无法读取或不是合法 JSON')
    }
  }

  #writeStored(value: StoredBackupStatus): void {
    this.#db.run(
      'INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v',
      META_KEY,
      JSON.stringify(value),
    )
  }

  #record(value: { lastSuccessAtMs?: number | null; relativePath?: string | null; check?: BackupCheck } | null): BackupRecord {
    const relativePath = value?.relativePath ?? null
    return {
      lastSuccessAtMs: value?.lastSuccessAtMs ?? null,
      relativePath,
      exists: relativePath !== null && this.#safeRelative(relativePath)
        ? existsSync(join(this.#userDataDir, relativePath))
        : false,
      ...(value?.check ? { check: value.check } : {}),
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
