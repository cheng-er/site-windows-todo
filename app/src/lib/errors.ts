/* 错误码 → 界面中文（1.4.3 B 批 T13、A52–A55、A63）
 *
 * 界面上只出现中文原因：RPC 错误码与英文原文一律不进 toast/提示行，
 * 原文与码留在信封里进日志/诊断报告。两个出口：
 *   · rpcErrorText —— 顶层失败（catch 到的 ClientError/异常）
 *   · batchFailureText —— items.batch 逐条失败里的 code（只有码没有消息）
 */

import { ClientError } from '@core/client.ts'
import { classifyRecheckReason, classifyWarning } from '@core/backup-warnings.ts'
import { PACKAGE_ERROR_PREFIX, packageKnownReason } from '@core/service/package-reasons.ts'

const GENERIC = '操作没有完成，请重试。'

/** 顶层 RPC 失败的界面文案。码不认识也落成通用句——用户无法处理内部原因。 */
export function rpcErrorText(e: unknown, fallback = GENERIC): string {
  console.warn('操作失败，原始诊断：', e)
  if (e instanceof ClientError || (e !== null && typeof e === 'object' && 'code' in e && 'message' in e && typeof e.message === 'string')) {
    const message = typeof e.message === 'string' ? e.message : ''
    /* code 是 RpcErrorCode 型，但信封里也可能出现壳层的 STARTUP_FAILURE 等——按 string 比 */
    switch (e.code as string) {
      case 'STARTUP_FAILURE': return '数据未能打开，请在主窗口查看。'
      case 'NOT_FOUND': return message || '这条已经不在了。'
      /* NOT_CLOSABLE / NO_CHANGE / BAD_FIELD 的 message 是服务层写好的人话，直接给用户 */
      case 'NOT_CLOSABLE': return '记录不能标记完成。'
      case 'NO_CHANGE': return message === '正在同步，请稍后再切换。' ? message : '没有需要改动的内容。'
      case 'BAD_FIELD': return message || '填写的内容不符合要求。'
      /* BAD_PARAMS 的 message 是参数校验写好的人话（壳层那条已直出通用句），原样可用 */
      case 'BAD_PARAMS': return message || GENERIC
      /* UNKNOWN_METHOD / FORBIDDEN / INTERNAL 及其余一律通用句 */
      default: return GENERIC
    }
  }
  return fallback
}

/** 批量结果里单条失败的码 → 中文原因（A63）。 */
export function batchFailureText(code: string): string {
  const labels: Record<string, string> = {
    NOT_CLOSABLE: '记录不能标记完成',
    NOT_FOUND: '事项已经不在了',
    BAD_FIELD: '内容不符合要求',
    FORBIDDEN: GENERIC,
    INTERNAL: GENERIC,
    NO_CHANGE: '无需改动',
  }
  return labels[code] ?? '这条没能处理'
}

/* ── 1.4.3 C 批第二段-b r1（C2B-I02）：备份警告与完整数据包失败的上屏边界 ──
 * 界面上只出现 core 写好的固定中文句。旧调用方/探针塞进来的裸字符串也先过
 * 分类器——原始异常（ENOENT、绝对路径、SQLITE_*）永远不上屏。 */

/** 备份警告元素 → 上屏句。分类对象取 message；裸字符串先分类再取固定句。 */
export function backupMessageText(w: string | { kind: string; message: string }): string {
  return typeof w === 'string' ? classifyWarning(w).message : w.message
}

/** 重新核实结果的原因句 → 上屏句（只认 core #recheck 的句型）。 */
export function recheckReasonText(reason: string): string {
  return classifyRecheckReason(reason)
}

/** 完整数据包失败文案：只认 core/main 写好的固定中文句，陌生文本落通用句。
 *  允许集与 core `packageErrorReason` 是同一份常量（@core/service/package-reasons.ts），
 *  不手抄两份（C2B-R1-N03）。 */
export function dataPackageErrorText(text: string): string {
  if (packageKnownReason(text)) return text
  const match = /^完整数据包导出失败：(.+?)(；清理没有完成)?$/.exec(text)
  if (match && packageKnownReason(match[1]!)) return text
  return `${PACKAGE_ERROR_PREFIX}写入没有完成，请重试`
}
