import { constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { basename, dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { checkpointWithExclusiveBackup, openDb, type Db } from '../../core/src/db.ts'
import type { DatabaseUpgradeResult } from '../../core/src/db-upgrade-result.ts'

export const SIDECAR_MESSAGE = '请完全退出闪记（包括托盘图标）后重新打开再试。程序不会删除伴随文件。'
const suffixes = ['', '-wal', '-shm', '-journal'] as const
export type TableCounts = Record<string, number>
export interface SidecarHooks {
  afterBackup?: () => void
  afterCounts?: (counts: TableCounts) => TableCounts
  afterCheckpoint?: () => void
}
export class SidecarMergeError extends Error {
  readonly verificationFailed: boolean
  readonly failureReason: DatabaseUpgradeResult['failureReason']
  constructor(message: string, verificationFailed = false, options?: ErrorOptions & { failureReason?: DatabaseUpgradeResult['failureReason'] }) {
    super(message, options)
    this.verificationFailed = verificationFailed
    this.failureReason = options?.failureReason
  }
}
function tableCounts(db: Db): TableCounts {
  return Object.fromEntries(db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .map(({ name }) => [name, db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM "${name.replaceAll('"', '""')}"`)!.n]))
}
function fingerprint(path: string) {
  return { bytes: statSync(path).size, sha256: createHash('sha256').update(readFileSync(path)).digest('hex') }
}

/** 原文件排他锁一直持有到检查点关闭。核验只操作临时副本，永久三件套保持原字节。
 * 不完整 WAL / rollback journal 不能证明拿锁前无需恢复写入，保守拒绝并保留现场。
 */
export async function mergeDatabaseSidecars(path: string, options: {
  now: Date; log: (line: string) => void; backup: (path: string) => void; checkpointStarting: () => void; hooks?: SidecarHooks
}): Promise<void> {
  const walPath = path + '-wal'
  const manualHelp = (reason: string) => new SidecarMergeError(`${reason}请保留数据目录，不要删除任何文件，把升级报告交给维护者。\n合并日志前备份：尚未创建（改库前拒绝）；备份目录：${join(dirname(path), '备份', '迁移前')}`, false, { failureReason: 'SIDECAR_NEEDS_REVIEW' })
  if (existsSync(path + '-journal') && statSync(path + '-journal').size > 0) throw manualHelp('发现非空回滚日志，不能自动合并。')
  const wal = existsSync(walPath) ? readFileSync(walPath) : Buffer.alloc(0)
  if (wal.length !== 0 && (wal.length < 32 || ![0x377f0682, 0x377f0683].includes(wal.readUInt32BE(0)))) throw manualHelp('WAL 日志头不合法，不能自动合并。')
  let before: TableCounts = {}, group = ''
  let verifying = false
  try {
    const checkpoint = await checkpointWithExclusiveBackup(path, () => {
      group = join(dirname(path), '备份', '迁移前', `${options.now.toISOString().replace(/[:.]/g, '-')}-${randomUUID()}-合并日志前`)
      mkdirSync(group, { recursive: true })
      options.backup(group)
      options.log(`三件套备份：${group}`)
      options.log(`合并前 WAL 大小：${existsSync(walPath) ? statSync(walPath).size : 0} 字节（包含可能的旧尾帧）`)
      const present = suffixes.filter(s => existsSync(path + s))
      for (const suffix of present) {
        const target = join(group, basename(path) + suffix), original = fingerprint(path + suffix)
        copyFileSync(path + suffix, target, constants.COPYFILE_EXCL)
        if (JSON.stringify(fingerprint(target)) !== JSON.stringify(original) || JSON.stringify(fingerprint(path + suffix)) !== JSON.stringify(original))
          throw new Error(`三件套备份字节核验失败：${suffix || '主库'}`)
        options.log(`备份核验 ${basename(target)}：${JSON.stringify(original)}`)
      }
      options.hooks?.afterBackup?.()
      const scratch = mkdtempSync(join(tmpdir(), 'db-sidecar-verify-'))
      try {
        const restored = join(scratch, basename(path))
        for (const suffix of present) copyFileSync(join(group, basename(path) + suffix), restored + suffix, constants.COPYFILE_EXCL)
        const copy = openDb(restored)
        try {
          if (copy.get<{ quick_check: string }>('PRAGMA quick_check')?.quick_check !== 'ok') throw new Error('三件套副本完整性检查失败')
          before = tableCounts(copy)
        } finally { copy.close() }
      } finally { rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }) }
      options.log(`合并前行数：${JSON.stringify(before)}`)
      options.log('日志合并：开始（排他锁仍持有）')
      options.checkpointStarting()
    })
    options.log(`检查点：${JSON.stringify(checkpoint)}`)
    options.hooks?.afterCheckpoint?.()
    const remaining = suffixes.slice(1).filter(s => existsSync(path + s))
    if (remaining.some(s => statSync(path + s).size > 0)) throw new Error('检查点后仍有非空伴随文件，保留现场，停止迁移')
    if (remaining.length) {
      // 残留本身不是数据核验失败；再由 SQLite 排他清理，临时失败允许重试。
      const cleaned = await checkpointWithExclusiveBackup(path, () => {})
      options.log(`清理检查点：${JSON.stringify(cleaned)}`)
      if (suffixes.slice(1).some(s => existsSync(path + s))) throw new Error('SQLite 关闭后伴随文件仍未清理')
    }
    verifying = true
    const db = openDb(path, { immutable: true })
    let after: TableCounts
    try {
      const integrity = db.all<{ integrity_check: string }>('PRAGMA integrity_check')
      if (integrity.length !== 1 || integrity[0]?.integrity_check !== 'ok') throw new Error('合并后主文件完整性检查未通过')
      after = tableCounts(db)
    } finally { db.close() }
    after = options.hooks?.afterCounts?.(after) ?? after
    const mismatch = JSON.stringify(before) !== JSON.stringify(after)
    verifying = false
    options.log('合并后主文件完整性检查：ok')
    options.log(`合并后行数：${JSON.stringify(after)}`)
    if (mismatch) { verifying = true; throw new Error('合并后行数不符，停止迁移') }
    options.log('日志合并：完成')
  } catch (error) {
    const raw = error instanceof Error ? error.message : String(error)
    options.log(`日志合并原始诊断：${raw}`)
    const busy = /\bbusy\b|\blocked\b|EACCES|EPERM/i.test(raw)
    const blocked = verifying && !busy
    const next = blocked ? '主文件数据核验未通过，已停止继续升级。请保留数据目录和备份，不要删除任何文件，把升级报告交给维护者。'
      : group ? '日志合并或清理未完成，本次已停止，可重试。请关闭其他使用数据目录的程序后再次点「备份并升级」；仍失败时保留目录和报告并联系维护者。'
        : `未能取得排他访问或完成合并前检查。${SIDECAR_MESSAGE}`
    // SQL/系统错误仅写报告；界面保留可执行的中文说明。
    throw new SidecarMergeError(`${blocked && raw.includes('行数不符') ? '合并后行数不符。' : ''}${next}\n合并日志前备份：${group || '尚未创建'}`, blocked,
      { cause: error, failureReason: !blocked && group ? 'SIDECAR_RETRYABLE' : undefined })
  }
}
