/* 设置页各段共用的界面形状与小工具（从 SettingsView.tsx 搬出）。
 * 对外的 interface 仍由 `components/SettingsView` 再导出，调用处的导入路径不变。 */

export interface SyncSettingsView {
  forceLegacy11?: boolean
  enabled: boolean
  baseUrl: string
  dir: string
  user: string
  hasPassword: boolean
  intervalMinutes: number
  encryptionAvailable: boolean
  passwordUndecryptable: boolean
  dryRunOnly: boolean
  dryRunLocked: boolean
  /** 没锁 / 浸泡标记锁 / 尚未导入老库锁。本机 RPC，不是同步线格式。 */
  dryRunLockReason?: 'none' | 'soak' | 'no-cutover'
}

export interface SyncStatusView {
  /** 同步已开启且配置齐全（主进程 isConfigured）。协商状态只在它为真时显示——
   *  没开/没配时会话根本不协商，显示「等待对端升级」就是误导。托盘用同一字段。 */
  syncConfigured?: boolean
  protocol?: { protocolState: string; pausedCount: number; forceLegacy11?: boolean;
    paused?: { deliveryId:string; reason:string; events:number }[];
    rejections: { identity?: string; item_id: string; title?: string; field: string | null; reason: string; evidence: string }[];
    conflicts: { identity?: string; item_id: string; title?: string; field: string; evidence: string }[] }
  running: boolean
  lastSummary: string
  lastOutcome: string
  lastAtMs: number
  gatedCount?: number
  dryRunOnly?: boolean
  /** 待确认批次卡住了（R0-b）。`null` / 缺失 = 没卡。 */
  stuck?: { sinceMs: number; puts: number; backlog: number; backlogTrusted?: boolean } | null
}

export interface BackupStatusView {
  dataPath: string
  itemCount: number
  dbSizeBytes: number
  running: boolean
  /** 「重新核实备份」的独立忙态（1.4.3 C 批）；running 只管备份本身。 */
  rechecking?: boolean
  automatic: { lastSuccessAtMs: number | null; relativePath: string | null; exists: boolean }
  manual: { lastSuccessAtMs: number | null; relativePath: string | null; exists: boolean }
  /** 最近一次备份尝试及成败；旧数据没有此字段。 */
  lastAttempt?: { atMs: number; kind: 'automatic' | 'manual'; ok: boolean } | null
  /** 只放真正的失败。「快照已生成但留了尾巴」走 warnings（合并预检 S4）。 */
  lastError: string | null
  /** 本次尝试遗留的警告，分类对象带固定中文句（I02）；裸字符串也兼容，过分类器再上屏。 */
  warnings?: (string | { kind: string; message: string })[]
  /** 持续历史警告（检查记录不可信等）——独立于本次 warnings 单独给（N03）。 */
  historyWarning?: { kind: string; message: string } | null
  /** 备份检查记录是否可信；false 时轮换删除暂停。 */
  checksTrusted?: boolean
  /** 轮换删除是否暂停及原因——界面只按这两个字段显示，不猜文案。 */
  rotationPaused?: boolean
  rotationPausedReason?: string | null
  /** 升级时登记的旧版自动备份文件名。 */
  legacyFiles?: string[]
}

/* ── 1.4.3 C 批第二段-b：数据完整性 RPC 的界面形状 ── */

/** CSV 超长单元格定位（core `CsvWarning`）。 */
export interface CsvWarningView { itemId: string; title: string; column: string; columnIndex: number; length: number }
/** `exportFile` 的返回：保存/下载完成后的附带信息（CSV 超长清单）。
 *  saved 缺失 = 调用方没说（探针/旧实现）——清单照列，但不说「导出已完成」（N01）。 */
export interface ExportOutcome { saved?: boolean; warnings?: CsvWarningView[] }
/** 「最近一份检查通过的备份」（`backup.latestChecked`）。 */
export interface LatestCheckedView { lastSuccessAtMs: number; relativePath: string; recheckedAtMs?: number }
/** 「检查数据」结果（`data.check` → core `DataCheckResult`）。 */
export interface DataCheckView {
  ok: boolean
  totalIssues: number
  issues: { table: string; rowId: string | null; itemId: string | null; field: string; value: string; reason: string }[]
  /** 兼容尚未附带笔记提示的检查结果。提示不改变 ok。 */
  totalWarnings?: number
  warnings?: { table: string; rowId: string | null; itemId: string | null; field: string; value: string; reason: string }[]
}

type DataWarning = NonNullable<DataCheckView['warnings']>[number]

export function dataWarningLabel(warning: DataWarning): string {
  if (warning.table === 'notes' && warning.field === 'purge_after_ms') return '笔记 · 回收站'
  return warning.itemId ?? warning.rowId ?? (warning.table === 'notes' ? '笔记' : warning.table)
}

export function dataWarningField(warning: DataWarning): string {
  if (warning.table !== 'notes') return warning.field
  const labels: Record<string, string> = { purge_after_ms: '到期笔记数', template_id: '模板编号', template_id_check: '模板检查' }
  return labels[warning.field] ?? warning.field
}
/** 「重新核实备份」结果（`backup.recheck` → core `RecheckBackupsResult`）。 */
export interface RecheckView {
  ok: boolean
  error?: string
  recheckedAtMs: number
  total: number
  passed: number
  failed: { fileName: string; relativePath: string; reason: string }[]
  orderUncertain: boolean
  orderUncertainReasons: string[]
  recordsWritten: boolean
  rotationRestored: boolean
}

export type AckKind = 'rejection' | 'conflict'

export function ackKey(kind: AckKind, identity: string): string {
  return `${kind}\n${identity}`
}

export function syncEntryLabel(row: { title?: string; item_id: string }): string {
  const title = row.title?.trim()
  return title ? title : row.item_id
}

export function moveFocus(el: HTMLElement | null | undefined): void {
  el?.focus({ focusVisible: true } as FocusOptions)
}

/** 「3 分钟前」这种。设置页里只要个量级，不需要精确到秒。 */
export function sinceText(ms: number): string {
  const d = Date.now() - ms
  if (d < 60_000) return '刚刚'
  if (d < 3600_000) return `${Math.floor(d / 60_000)} 分钟前`
  if (d < 86400_000) return `${Math.floor(d / 3600_000)} 小时前`
  return `${Math.floor(d / 86400_000)} 天前`
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}
