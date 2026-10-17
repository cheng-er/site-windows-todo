import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { DatabaseUpgradeBlock, DatabaseUpgradeResult } from '../../core/src/db-upgrade-result.ts'
import { openDb } from '../../core/src/db.ts'
import { EXPECTED_SCHEMA_VERSION } from '../../core/src/open-app-db.ts'

const RECOVERY = '请从备份恢复，或打开诊断报告查看详情。'
export const UPGRADE_BLOCK_MESSAGE = `上次日志合并或升级后的核验未完成，已停止继续升级。${RECOVERY}`
const markerName = /^db-upgrade-blocked(?:-[\w-]+)?\.json$/i
interface BlockMarker {
  phase?: 'merge' | 'migration'
  dbSha256: string
  schemaVersion: number | null
  completedVersion: number | null
  reportPath: string | null
  v1BackupPath: string | null
  backupPaths: string[]
}
const nullableVersion = (value: unknown): boolean => value === null || (Number.isInteger(value) && Number(value) > 0)
const nullablePath = (value: unknown): boolean => value === null || typeof value === 'string'
function isMarker(value: unknown): value is BlockMarker {
  if (!value || typeof value !== 'object') return false
  const m = value as BlockMarker
  return typeof m.dbSha256 === 'string' && /^[a-f0-9]{64}$/.test(m.dbSha256)
    && nullableVersion(m.schemaVersion) && nullableVersion(m.completedVersion)
    && nullablePath(m.reportPath) && nullablePath(m.v1BackupPath)
    && Array.isArray(m.backupPaths) && m.backupPaths.every(path => typeof path === 'string')
}
const hashDatabase = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex')

/** 启动入口与迁移服务的标记检查分开；正常开库有版本前置判断。 */
export function readStartupDatabaseUpgradeBlock(dbPath: string, readBlock = readDatabaseUpgradeBlock): DatabaseUpgradeBlock | undefined {
  if (!existsSync(dbPath)) return undefined
  try {
    const db = openDb(dbPath, { immutable: true })
    try {
      const hasItems = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name='items'")!.n > 0
      if (!hasItems) return undefined
      const version = Number(db.get<{ v: string }>("SELECT v FROM meta WHERE k='schema_version'")?.v)
      if (version === EXPECTED_SCHEMA_VERSION || (Number.isInteger(version) && version > EXPECTED_SCHEMA_VERSION)) return undefined
    } finally { db.close() }
  } catch { /* 探针失败仅继续标记判断；开库错误仍由后面的 openAppDb 报告。 */ }
  return readBlock(dbPath)
}

/** 在正常开库之前调用：不碰 SQLite；读坏或无法核对时保守阻止。 */
export function readDatabaseUpgradeBlock(dbPath: string): DatabaseUpgradeBlock | undefined {
  const userData = dirname(dbPath)
  if (!existsSync(userData)) return undefined
  try {
    const names = readdirSync(userData).filter(name => markerName.test(name)).toSorted()
    if (names.length === 0) return undefined
    const markers = names.map(name => {
      const value: unknown = JSON.parse(readFileSync(join(userData, name), 'utf8'))
      if (!isMarker(value)) throw new Error('阻止标记内容不完整')
      return value
    })
    const currentHash = hashDatabase(dbPath)
    const matching = markers.filter(marker => marker.dbSha256 === currentHash)
    if (matching.length === 0) return undefined // 已从备份恢复等情况；保留历史标记。
    const latest = matching.at(-1)!
    return {
      message: latest.phase === 'merge' ? `上次日志合并后的主文件核验未通过，尚未开始结构升级，已停止继续升级。${RECOVERY}` : UPGRADE_BLOCK_MESSAGE,
      schemaVersion: latest.schemaVersion,
      backupPaths: [...new Set(matching.flatMap(marker => [...marker.backupPaths, ...(marker.v1BackupPath ? [marker.v1BackupPath] : [])]))],
      reportPath: latest.reportPath,
    }
  } catch (e) {
    return { message: `升级阻止标记无法读取或核对，已停止继续升级。${RECOVERY}\n${e instanceof Error ? e.message : String(e)}`,
      schemaVersion: null, backupPaths: [], reportPath: null }
  }
}

/** wx 原子新建；已有标记另取新名，永远不覆盖或删除历史标记。 */
export function writeDatabaseUpgradeBlock(dbPath: string, result: DatabaseUpgradeResult, v1BackupPath: string | null): void {
  const marker: BlockMarker = { dbSha256: hashDatabase(dbPath), schemaVersion: result.schemaVersion,
    phase: result.completedVersion === null ? 'merge' : 'migration',
    completedVersion: result.completedVersion, reportPath: result.reportPath, v1BackupPath,
    backupPaths: [...result.backupPaths] }
  let path = join(dirname(dbPath), 'db-upgrade-blocked.json')
  for (;;) {
    try { writeFileSync(path, JSON.stringify(marker, null, 2) + '\n', { flag: 'wx' }); return }
    catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
      path = join(dirname(dbPath), `db-upgrade-blocked-${randomUUID()}.json`)
    }
  }
}
