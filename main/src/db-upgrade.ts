import { appendFileSync, existsSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { openDb } from '../../core/src/db.ts'
import { migrateV1ToV2, SIDECAR_SUFFIXES } from '../../core/migrate/v1-to-v2.ts'
import { migrateV2File } from '../../core/migrate/v2-to-v3.ts'
import { migrateV3File } from '../../core/migrate/v3-to-v4.ts'
import { migrateV4File } from '../../core/migrate/v4-to-v5.ts'
import { migrateV5File } from '../../core/migrate/v5-to-v6.ts'
import type { DatabaseUpgradeBlock, DatabaseUpgradeResult } from '../../core/src/db-upgrade-result.ts'
import { EXPECTED_SCHEMA_VERSION } from '../../core/src/open-app-db.ts'
import { readDatabaseUpgradeBlock, writeDatabaseUpgradeBlock } from './db-upgrade-block.ts'
import { mergeDatabaseSidecars, SidecarMergeError, SIDECAR_MESSAGE, type SidecarHooks } from './db-sidecar-merge.ts'
export type { DatabaseUpgradeResult } from '../../core/src/db-upgrade-result.ts'

/** 按钮能接的旧库：第 1–5 版，逐级升到本版。 */
const UPGRADABLE = new Set([1, 2, 3, 4, 5])

export function canUpgradeDatabase(status: { ok: boolean; migration?: { found: number; expected: number }; upgradeBlocked?: DatabaseUpgradeBlock }): boolean {
  return !status.ok && !status.upgradeBlocked && status.migration?.expected === EXPECTED_SCHEMA_VERSION && UPGRADABLE.has(status.migration.found)
}

interface UpgradeOptions {
  canUpgrade: () => boolean
  frozenV2Sql?: string
  migrateV1?: typeof migrateV1ToV2
  migrateV2?: typeof migrateV2File
  migrateV3?: typeof migrateV3File
  migrateV4?: typeof migrateV4File
  migrateV5?: typeof migrateV5File
  now?: () => Date
  sidecarHooks?: SidecarHooks
}
const errorText = (e: unknown): string => e instanceof Error ? e.message : String(e)
const timestamp = (now: Date): string => now.toISOString().replace(/[:.]/g, '-')

function schemaVersion(path: string): number {
  const db = openDb(path, { immutable: true })
  try {
    const value = Number(db.get<{ v: string }>("SELECT v FROM meta WHERE k='schema_version'")?.v)
    if (!Number.isInteger(value) || value < 1) throw new Error('无法识别数据库版本，请保留数据并查看诊断报告')
    return value
  } finally { db.close() }
}

/** 仅选择新名；迁移本体还会再次拒绝已存在的目标，不覆盖任何已有备份。 */
function stepBackupPath(path: string, to: number, now: Date): string {
  const usual = `${path}.before-v${to}.db`
  if (!existsSync(usual)) return usual
  const stem = `${path}.before-v${to}-${timestamp(now)}`
  let candidate = `${stem}.db`, n = 0
  while (existsSync(candidate)) candidate = `${stem}-${++n}.db`
  return candidate
}

/** main 创建一次、只闭包持有 main 的 dbPath；renderer 没有传参入口。 */
export function createDatabaseUpgrade(dbPath: string, options: UpgradeOptions): () => Promise<DatabaseUpgradeResult> {
  let inFlight: Promise<DatabaseUpgradeResult> | null = null
  let success: DatabaseUpgradeResult | null = null
  let blockedResult: DatabaseUpgradeResult | null = null
  const run = async (): Promise<DatabaseUpgradeResult> => {
    const result: DatabaseUpgradeResult = {
      ok: false, schemaVersion: null, completedVersion: null, failedStep: '检查',
      message: '', backupPaths: [], reportPath: null,
    }
    if (!options.canUpgrade()) {
      result.message = '没有开始升级，数据未改动。仅在旧库（第 1–5 版）导致启动失败时可备份并升级。'
      return result
    }
    const priorBlock = readDatabaseUpgradeBlock(dbPath)
    if (priorBlock) return { ...result, schemaVersion: priorBlock.schemaVersion,
      message: `没有开始升级，数据未改动。\n${priorBlock.message}`,
      backupPaths: priorBlock.backupPaths, reportPath: priorBlock.reportPath, blocked: priorBlock }
    const lines: string[] = []
    let reportPath: string | null = null, startVersion: number | null = null
    const stepTargets: string[] = []
    let v1BackupPath: string | null = null, v1VerifyFailed = false, migrationStarted = false
    let checkpointStarted = false, mergeCompleted = false
    let rawFailure: string | undefined
    const addBackup = (path: string) => {
      if (!result.backupPaths.includes(path)) result.backupPaths.push(path)
    }
    const log = (line: string) => {
      lines.push(line)
      // v1 在备份完成后回调，连异常退出后的结果也能保留这个路径。
      if (line.startsWith('备份：')) {
        v1BackupPath = line.slice('备份：'.length)
        addBackup(v1BackupPath)
      }
      if (reportPath) appendFileSync(reportPath, line + '\n', 'utf8')
    }
    const sidecars = () => SIDECAR_SUFFIXES.filter(s => existsSync(dbPath + s))
    const now = options.now ?? (() => new Date())
    /** 2→3 到 5→6：先定新备份名，同事务迁移与对拍，返回后 immutable 复查版本。 */
    const fileStep = async (from: 2 | 3 | 4 | 5, migrate: (path: string, backupPath: string) => Promise<{
      backupPath: string; tables: { name: string; before: number | null; after: number }[]
    }>) => {
      const to = from + 1
      const step = ({ 2: '2→3', 3: '3→4', 4: '4→5', 5: '5→6' } as const)[from]
      // 本次已完成过前一步：伴随文件复查失败也算在这一步上。
      if (migrationStarted) result.failedStep = step
      if (sidecars().length) throw new Error(SIDECAR_MESSAGE)
      const target = stepBackupPath(dbPath, to, now())
      stepTargets.push(target)
      log(`开始 ${from} → ${to}（先备份到 ${target}）`)
      result.failedStep = step
      migrationStarted = true
      const migrated = await migrate(dbPath, target)
      addBackup(migrated.backupPath)
      for (const t of migrated.tables) log(`${t.name}：${t.before ?? '新表'} → ${t.after}`)
      result.schemaVersion = schemaVersion(dbPath)
      if (result.schemaVersion !== to) throw new Error(`第 ${step} 步返回后版本复查不符，请查看迁移报告。`)
      result.completedVersion = to
    }
    try {
      const candidate = join(dirname(dbPath), `db-upgrade-${timestamp(now())}-${randomUUID()}.log`)
      writeFileSync(candidate, '', { flag: 'wx' })
      result.reportPath = reportPath = candidate
      log('闪记 · 用户主动备份并升级')
      log(`数据文件：${dbPath}`)
      if (sidecars().length) {
        log('日志合并：检测到临时文件')
        await mergeDatabaseSidecars(dbPath, {
          now: now(), log, backup: addBackup, checkpointStarting: () => { checkpointStarted = true }, hooks: options.sidecarHooks,
        })
      } else log('日志合并：无需合并')
      mergeCompleted = checkpointStarted
      result.schemaVersion = startVersion = schemaVersion(dbPath)
      result.completedVersion = result.schemaVersion
      if (result.schemaVersion === EXPECTED_SCHEMA_VERSION) {
        result.ok = true
        result.failedStep = null
        result.message = '数据库已是本版，正在重新打开…'
      } else {
        if (!UPGRADABLE.has(result.schemaVersion)) throw new Error(`当前库是第 ${result.schemaVersion} 版，只接受第 1–5 版旧库。`)
        if (result.schemaVersion === 1) {
          log('开始 1 → 2（先备份）')
          result.failedStep = '1→2'
          migrationStarted = true
          const migrated = await (options.migrateV1 ?? migrateV1ToV2)(dbPath, { initSql: options.frozenV2Sql, dryRun: false,
            log: line => {
              if (line.startsWith('下一步：')) log('第 1→2 步完成，闪记将自动继续升级到本版。')
              else if (line.startsWith('开发库')) log('其他数据目录需分别打开闪记并升级。')
              else log(line.replaceAll('重新运行本命令', '在闪记中再次尝试升级')
                .replaceAll('再运行本命令', '在闪记中再次尝试升级')
                .replaceAll('迁到 v2 之后继续运行 npm run db:migrate:v3。', '第 1→2 步完成后，闪记会继续升级到本版。'))
            }, now })
          if (migrated.backupPath) { v1BackupPath = migrated.backupPath; addBackup(migrated.backupPath) }
          v1VerifyFailed = migrated.outcome === 'verify-failed'
          if (migrated.outcome !== 'migrated' || migrated.exitCode !== 0)
            throw new Error(`第 1→2 步未通过（${migrated.outcome}）：${lines.slice(-8).join('\n')}`)
          result.schemaVersion = schemaVersion(dbPath)
          if (result.schemaVersion !== 2) throw new Error('第 1→2 步返回后版本复查不符，请查看迁移报告。')
          result.completedVersion = 2
        }
        if (result.schemaVersion === 2) await fileStep(2, options.migrateV2 ?? migrateV2File)
        if (result.schemaVersion === 3) await fileStep(3, options.migrateV3 ?? migrateV3File)
        if (result.schemaVersion === 4) await fileStep(4, options.migrateV4 ?? migrateV4File)
        if (result.schemaVersion === 5) await fileStep(5, options.migrateV5 ?? migrateV5File)
        result.failedStep = null
        result.ok = true
        result.message = '升级完成，正在重新打开…'
      }
    } catch (e) {
      if (e instanceof SidecarMergeError && e.failureReason) result.failureReason = e.failureReason
      for (const target of stepTargets) if (existsSync(target)) addBackup(target)
      // 只读探针不整理 WAL；有伴随文件时版本不明，绝不能说数据已回滚。
      try { result.schemaVersion = sidecars().length ? null : schemaVersion(dbPath) }
      catch { result.schemaVersion = null }
      const rawReason = errorText(e)
      const busy = /database (?:table )?is locked|SQLITE_BUSY|SQLITE_LOCKED/i.test(rawReason)
      if (busy) rawFailure = rawReason
      const reason = busy ? `数据文件正被其他程序占用。${SIDECAR_MESSAGE}` : rawReason
      // 停在某一步的起点版本：本次先升过几步的，说「已升到」；一步没成的，说「数据未改动」。
      const stepFrom = result.failedStep === '2→3' ? 2 : result.failedStep === '3→4' ? 3
        : result.failedStep === '4→5' ? 4 : result.failedStep === '5→6' ? 5 : null
      const stuckAtStep = stepFrom !== null && result.schemaVersion === stepFrom
      const state = !migrationStarted && checkpointStarted ? '已尝试合并日志，尚未开始结构升级。请保留合并日志前备份和报告。'
        : !migrationStarted && result.failedStep === '检查' ? '没有开始升级，数据未改动。'
        : result.schemaVersion === null ? '当前版本无法复核，请保留数据并查看报告。'
        : stuckAtStep && startVersion !== null && startVersion < stepFrom
          ? `已升到第 ${stepFrom} 版，第 ${stepFrom}→${stepFrom + 1} 步失败；库仍为第 ${stepFrom} 版，可用命令或再次点按钮继续。`
          : stuckAtStep
            ? `升级未完成，数据库仍为第 ${stepFrom} 版，数据未改动；可再次点按钮重试。`
          : `升级未完成，数据库当前为第 ${result.schemaVersion} 版。`
      result.message = `${state}\n${reason}`
      if (mergeCompleted) result.message += '\n日志已安全合并，合并前的三件套备份已保留。'
      if ((e instanceof SidecarMergeError && e.verificationFailed) || v1VerifyFailed || (result.completedVersion !== null && result.schemaVersion !== null && result.completedVersion < result.schemaVersion)) {
        result.message += '\n请从备份恢复，或打开诊断报告查看详情。'
        result.blocked = { message: checkpointStarted && !mergeCompleted
          ? '日志已开始合并但核验未完成，已停止继续升级。请保留合并日志前备份，或打开诊断报告查看详情。'
          : v1VerifyFailed
          ? '本次升级已提交但未通过核验，已停止继续升级。请从备份恢复，或打开诊断报告查看详情。'
          : '本次升级已提交，但后续处理出现异常，已停止继续升级。请保留数据和报告，重新打开闪记确认当前版本，必要时从备份恢复。', schemaVersion: result.schemaVersion,
          backupPaths: [...result.backupPaths], reportPath: result.reportPath }
        try { writeDatabaseUpgradeBlock(dbPath, result, v1BackupPath) }
        catch (writeError) {
          result.message += `\n持久阻止标记写入失败：${errorText(writeError)}；请保留数据和报告，重新打开闪记确认当前版本。`
          result.blocked.message = result.message
        }
      }
    }
    try { if (rawFailure) log(`升级原始诊断：${rawFailure}`); log(result.message) }
    catch (e) {
      if (result.ok) {
        const state = migrationStarted ? '已升级到' : '已是'
        result.message = `数据库${state}第 ${result.schemaVersion} 版，但升级报告没能写完；没有自动重启，请退出后重新打开闪记。`
      }
      result.ok = false
      result.failedStep ??= '检查'
      result.message += `\n迁移报告写入失败：${errorText(e)}；请保留数据，重新打开后查看当前版本。`
    }
    return result
  }
  return () => {
    if (success) return Promise.resolve(success)
    if (blockedResult) return Promise.resolve(blockedResult)
    if (inFlight) return inFlight
    // 先占位、下一微任务才执行，防止开始阶段也被重入。
    inFlight = Promise.resolve().then(run).then(result => {
      if (result.ok) success = result
      if (result.blocked) blockedResult = result
      return result
    }).finally(() => { inFlight = null })
    return inFlight
  }
}

/** 成功立即登记一次重启；退出延后，让页面先显示完成。 */
export function upgradeAndRelaunch(run: () => Promise<DatabaseUpgradeResult>, lifecycle: {
  relaunch: () => void; quit: () => void; schedule?: (callback: () => void) => void
}): () => Promise<DatabaseUpgradeResult> {
  let scheduled = false
  return async () => {
    const result = await run()
    if (result.ok && !scheduled) {
      scheduled = true
      lifecycle.relaunch()
      const schedule = lifecycle.schedule ?? (callback => { setTimeout(callback, 500) })
      schedule(() => { lifecycle.quit() })
    }
    return result
  }
}
