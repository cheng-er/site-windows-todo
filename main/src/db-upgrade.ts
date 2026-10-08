import { appendFileSync, existsSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { openDb } from '../../core/src/db.ts'
import { migrateV1ToV2, SIDECAR_SUFFIXES } from '../../core/migrate/v1-to-v2.ts'
import { migrateV2File } from '../../core/migrate/v2-to-v3.ts'
import type { DatabaseUpgradeBlock, DatabaseUpgradeResult } from '../../core/src/db-upgrade-result.ts'
import { readDatabaseUpgradeBlock, writeDatabaseUpgradeBlock } from './db-upgrade-block.ts'
export type { DatabaseUpgradeResult } from '../../core/src/db-upgrade-result.ts'

export function canUpgradeDatabase(status: { ok: boolean; migration?: { found: number; expected: number }; upgradeBlocked?: DatabaseUpgradeBlock }): boolean {
  return !status.ok && !status.upgradeBlocked && status.migration?.expected === 3 && (status.migration.found === 1 || status.migration.found === 2)
}

interface UpgradeOptions {
  canUpgrade: () => boolean
  frozenV2Sql?: string
  migrateV1?: typeof migrateV1ToV2
  migrateV2?: typeof migrateV2File
  now?: () => Date
}
const errorText = (e: unknown): string => e instanceof Error ? e.message : String(e)
const timestamp = (now: Date): string => now.toISOString().replace(/[:.]/g, '-')
const SIDECAR_MESSAGE = '请完全退出闪记（包括托盘图标）后重新打开再试。程序不会删除伴随文件。'

function schemaVersion(path: string): number {
  const db = openDb(path, { immutable: true })
  try {
    const value = Number(db.get<{ v: string }>("SELECT v FROM meta WHERE k='schema_version'")?.v)
    if (!Number.isInteger(value) || value < 1) throw new Error('无法识别数据库版本，请保留数据并查看诊断报告')
    return value
  } finally { db.close() }
}

/** 仅选择新名；迁移本体还会再次拒绝已存在的目标，不覆盖任何已有备份。 */
function v3BackupPath(path: string, now: Date): string {
  const usual = `${path}.before-v3.db`
  if (!existsSync(usual)) return usual
  const stem = `${path}.before-v3-${timestamp(now)}`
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
      result.message = '没有开始升级，数据未改动。仅在旧库（第 1 或 2 版）导致启动失败时可备份并升级。'
      return result
    }
    const priorBlock = readDatabaseUpgradeBlock(dbPath)
    if (priorBlock) return { ...result, schemaVersion: priorBlock.schemaVersion,
      message: `没有开始升级，数据未改动。\n${priorBlock.message}`,
      backupPaths: priorBlock.backupPaths, reportPath: priorBlock.reportPath, blocked: priorBlock }
    const lines: string[] = []
    let reportPath: string | null = null, v3Target: string | null = null
    let v1BackupPath: string | null = null, v1VerifyFailed = false, upgradedV1 = false, migrationStarted = false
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
    try {
      const now = options.now ?? (() => new Date())
      const candidate = join(dirname(dbPath), `db-upgrade-${timestamp(now())}-${randomUUID()}.log`)
      writeFileSync(candidate, '', { flag: 'wx' })
      result.reportPath = reportPath = candidate
      log('闪记 · 用户主动备份并升级')
      log(`数据文件：${dbPath}`)
      if (sidecars().length) throw new Error(SIDECAR_MESSAGE)
      result.schemaVersion = schemaVersion(dbPath)
      result.completedVersion = result.schemaVersion
      if (result.schemaVersion === 3) {
        result.ok = true
        result.failedStep = null
        result.message = '数据库已是本版，正在重新打开…'
      } else {
        if (result.schemaVersion !== 1 && result.schemaVersion !== 2) throw new Error(`当前库是第 ${result.schemaVersion} 版，只接受第 1 或 2 版旧库。`)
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
          upgradedV1 = true
        }
        if (upgradedV1) result.failedStep = '2→3'
        if (sidecars().length) throw new Error(SIDECAR_MESSAGE)
        v3Target = v3BackupPath(dbPath, now())
        log(`开始 2 → 3（先备份到 ${v3Target}）`)
        result.failedStep = '2→3'
        migrationStarted = true
        const migrated = await (options.migrateV2 ?? migrateV2File)(dbPath, v3Target)
        addBackup(migrated.backupPath)
        for (const t of migrated.tables) log(`${t.name}：${t.before ?? '新表'} → ${t.after}`)
        result.schemaVersion = schemaVersion(dbPath)
        if (result.schemaVersion !== 3) throw new Error('第 2→3 步返回后版本复查不符，请查看迁移报告。')
        result.completedVersion = 3
        result.failedStep = null
        result.ok = true
        result.message = '升级完成，正在重新打开…'
      }
    } catch (e) {
      if (v3Target && existsSync(v3Target)) addBackup(v3Target)
      // 只读探针不整理 WAL；有伴随文件时版本不明，绝不能说数据已回滚。
      try { result.schemaVersion = sidecars().length ? null : schemaVersion(dbPath) }
      catch { result.schemaVersion = null }
      const reason = sidecars().length ? SIDECAR_MESSAGE : errorText(e)
      const state = !migrationStarted && result.failedStep === '检查' ? '没有开始升级，数据未改动。'
        : result.schemaVersion === null ? '当前版本无法复核，请保留数据并查看报告。'
        : upgradedV1 && result.failedStep === '2→3' && result.schemaVersion === 2
          ? '已升到第 2 版，第 2→3 步失败；库仍为第 2 版，可用命令或再次点按钮继续。'
          : result.failedStep === '2→3' && result.schemaVersion === 2
            ? '升级未完成，数据库仍为第 2 版，数据未改动；可再次点按钮重试。'
          : `升级未完成，数据库当前为第 ${result.schemaVersion} 版。`
      result.message = `${state}\n${reason}`
      if (v1VerifyFailed || (result.completedVersion !== null && result.schemaVersion !== null && result.completedVersion < result.schemaVersion)) {
        result.message += '\n请从备份恢复，或打开诊断报告查看详情。'
        result.blocked = { message: v1VerifyFailed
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
    try { log(result.message) }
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
