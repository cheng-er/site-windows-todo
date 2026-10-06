/** 已提交但未核验通过时，只允许恢复；纯数据，不引入数据库依赖。 */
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
  failedStep: '检查' | '1→2' | '2→3' | null
  message: string
  backupPaths: string[]
  reportPath: string | null
  blocked?: DatabaseUpgradeBlock
}
