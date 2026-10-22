/** 升级核验或提交后的处理异常时，阻止继续升级并提供恢复信息；纯数据。 */
export interface DatabaseUpgradeBlock {
  message: string
  schemaVersion: number | null
  backupPaths: string[]
  reportPath: string | null
}

/** 本机启动页的升级结果；纯数据契约，不把主进程依赖带进 renderer。 */
export interface DatabaseUpgradeResult {
  ok: boolean
  /** immutable 复查的实际版本；读不出时为 null，不能宣称已经回滚。 */
  schemaVersion: number | null
  /** 最后一次完整迁移（含对拍）通过的版本。 */
  completedVersion: number | null
  failedStep: '检查' | '1→2' | '2→3' | '3→4' | '4→5' | '5→6' | null
  /** 合并失败的操作指引；不从 message 或未知版本推断是否能重试。 */
  failureReason?: 'SIDECAR_NEEDS_REVIEW' | 'SIDECAR_RETRYABLE'
  message: string
  backupPaths: string[]
  reportPath: string | null
  blocked?: DatabaseUpgradeBlock
}
