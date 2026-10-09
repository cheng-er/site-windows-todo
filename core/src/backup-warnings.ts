/* 备份状态对外文案分类（1.4.3 C 批第二段-b r1 / C2B-I02、N03）
 *
 * 界面与 RPC 上出现的备份警告、历史警告一律是这里的固定中文句。
 * 原始异常（ENOENT、绝对路径、SQLITE_*、JSON.parse 报错……）只允许进日志，
 * 一律不进 `status()` 返回值——status 的调用方可能把它整段画到设置页。
 *
 * 入口：
 *   · classifyWarning        —— warnings 元素（含旧版写进 lastError 的「备份已生成，但…：<原文>」）→ {kind,message}
 *   · classifyHistoryWarning —— 持续历史警告（historyWarning / rotationPausedReason）→ {kind,message}
 *   · 界面若仍收到裸字符串（旧调用方、探针桩），也走同一个 classifyWarning。
 */

export type BackupWarningKind =
  /** 快照已发布，但记录写入/轮换处理没有完成。 */
  | 'records-or-rotation'
  /** 快照已发布，临时目录没收干净。 */
  | 'temp-cleanup'
  /** 当天自动备份校验不过，已重新备份。 */
  | 'rebacked'
  /** 检查记录不可信，轮换删除暂停（持续状态，不属于单次尝试）。 */
  | 'history-untrusted'
  /** 其余遗留/陌生句——一律落固定句，不透原文（白名单，C2B-R2-N03）。 */
  | 'other'

export interface BackupWarning {
  kind: BackupWarningKind
  /** 上屏用的固定中文句——不含原始异常、路径、errno。 */
  message: string
}

export const BACKUP_MESSAGES = {
  recordsOrRotation: '备份已生成，但记录或轮换处理没有完成',
  tempCleanup: '备份已生成，但临时目录清理没有完成',
  rebacked: '当天自动备份校验不过，已重新备份',
  historyUntrusted: '备份检查记录不可信，跳过自动备份轮换删除',
  /** 真正失败的上屏句——原始异常只能进日志，lastError/result.error 也走这层。 */
  failed: '备份没有完成，请重试。',
} as const

/* 历史警告的固定头：broken() 拼「头；检查记录不可信，跳过自动备份轮换删除」。
 * 旧版会把原始异常尾巴接在头后面（「…合法 JSON：ENOENT …」）——按头归类，尾巴截掉。 */
const HISTORY_HEADS = [
  '备份检查记录缺失',
  '备份记录不是对象',
  '备份检查记录含不合法元素（已忽略）',
  '备份检查记录无法读取或不是合法 JSON',
] as const

/* 白名单（C2B-R2-N03，设计方接手）：只认本服务自己写过的固定句型，其余一律落固定句——
 * 不再靠「像不像原始异常」的黑名单猜，陌生文本（含英文诊断、人改过的记录）都不原样上屏。 */

/** warnings 元素 → 分类 + 固定中文句。 */
export function classifyWarning(text: string): BackupWarning {
  if (text.startsWith('备份已生成，但记录或轮换处理')) return { kind: 'records-or-rotation', message: BACKUP_MESSAGES.recordsOrRotation }
  if (text.startsWith('备份已生成，但临时目录清理')) return { kind: 'temp-cleanup', message: BACKUP_MESSAGES.tempCleanup }
  if (text.startsWith('当天自动备份校验不过')) return { kind: 'rebacked', message: BACKUP_MESSAGES.rebacked }
  return { kind: 'other', message: '备份已生成，但有处理没有完成' }
}

/** 本服务自己抛出的、可以直接给人看的失败固定句。 */
/** 含本分类器自己的输出：存盘的 lastError 已分类过，重启后再分类须保持原句（C2B-R3-N01）。 */
const FAILURE_SENTENCES = ['备份目标被目录占用', '备份文件摘要计算失败', '备份校验没有通过，请重试。'] as const

/** 真失败原因 → 上屏文本：只有本服务的固定句原样给出，校验类给固定句，其余一律「备份没有完成，请重试。」。 */
export function classifyFailure(text: string): string {
  for (const sentence of FAILURE_SENTENCES) if (text === sentence) return sentence
  if (text.startsWith('备份 integrity_check=') || text.startsWith('备份 schema_version=')) return '备份校验没有通过，请重试。'
  return BACKUP_MESSAGES.failed
}

/** 持续历史警告 → 分类 + 固定中文句。认识的头重建完整句；陌生文本落通用句。 */
export function classifyHistoryWarning(text: string): BackupWarning {
  for (const head of HISTORY_HEADS) {
    if (text.startsWith(head)) return { kind: 'history-untrusted', message: `${head}；检查记录不可信，跳过自动备份轮换删除` }
  }
  return { kind: 'history-untrusted', message: BACKUP_MESSAGES.historyUntrusted }
}

/* 重新核实结果里的原因句（failed[].reason、orderUncertainReasons）：同样只认本服务 #recheck
 * 自己写的句型，文件名只许是备份文件名（无路径），其余一律落「无法核实」（C2B-R2-N03 同一边界）。 */
const RECHECK_NAME = '[A-Za-z0-9._-]+\\.db'
const RECHECK_REASONS: readonly RegExp[] = [
  /^原始备份记录结构不合法，无法确定生成顺序$/,
  /^升级时登记的旧版备份清单缺失或损坏，无法确定哪些文件受旧版保护$/,
  /^原始备份记录含无法识别文件的元素$/,
  /^原始备份记录无法读取，无法确定生成顺序$/,
  /^无法核实：旁边存在未合并的 -wal\/-shm 文件，文件已保留$/,
  /^无法核实：读取或检查没有完成$/,
  /^只读检查发现 \d+ 个问题$/,
  new RegExp(`^${RECHECK_NAME}：同一文件有多条原始记录$`),
  new RegExp(`^${RECHECK_NAME}：原始记录的文件名或 SHA256 与当前字节不符$`),
  new RegExp(`^${RECHECK_NAME}：摘要相符但缺少原始安全整数 generationSequence$`),
  new RegExp(`^${RECHECK_NAME} 与 ${RECHECK_NAME}：相符记录的原始序号重复$`),
  new RegExp(`^${RECHECK_NAME}：没有可靠序号，也不在升级时登记的旧版备份清单里，无法确定先后$`),
]

/** 重新核实原因 → 上屏句：认识的句型原样，陌生文本落「无法核实」。 */
export function classifyRecheckReason(text: string): string {
  return RECHECK_REASONS.some(re => re.test(text)) ? text : '无法核实'
}
