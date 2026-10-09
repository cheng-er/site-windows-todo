/* 完整数据包失败原因白名单（1.4.3 C 批第二段-b r2 / C2B-R1-N03）
 *
 * 界面只认这份清单里的固定中文句——core 抛出/归类的业务原因与 app 的上屏
 * 允许集是同一份常量，不手抄两份。原始异常（errno、绝对路径、SQLITE_*、
 * zlib 诊断……）一律进日志，不进返回值。
 *
 * 出口：
 *   · core exportDataPackage：包级失败 → `完整数据包导出失败：<原因>`；
 *     并发拒绝与 main 选路径失败是直出的固定句（不带前缀）。
 *   · app dataPackageErrorText：只放行本清单句子与前缀型固定句，其余落通用句。
 *
 * 本文件不许 import node:*——app 渲染进程同一份引用。 */

export const PACKAGE_ERROR_PREFIX = '完整数据包导出失败：'

/** 固定中文句全集：包级抛出的业务原因、errno 归类句、ZIP 层固定句与 main 侧选路径句。 */
export const PACKAGE_KNOWN_REASONS: readonly string[] = [
  /* 并发与调用方约定 */
  '正在导出完整数据包，请等本次完成',
  '完整数据包输出路径必须以 .zip 结尾',
  /* 不覆盖保护 */
  '输出文件已存在，请选择新的文件名',
  '输出文件在导出期间已被创建，请选择新的文件名',
  '输出文件已被创建，无覆盖发布失败，请选择新的文件名',
  '该文件已存在，请换一个文件名',
  /* 快照与字典 */
  '数据库快照完整性检查未通过',
  '数据库快照 schema 版本不符',
  '数据字典文件缺失，请重新安装或恢复该文件',
  /* errno 归类句 */
  '导出所需文件缺失，请重试',
  '没有写入权限，导出没有完成',
  '磁盘空间不足，导出没有完成',
  '写入没有完成，请重试',
  /* ZIP 层固定句（zip-writer.ts） */
  '数据包达到 4 GiB 或 ZIP32 边界，当前不支持 ZIP64；请分开保留数据库与照片',
  'ZIP 回读核对失败：目录、CRC 或 SHA256 不一致',
  'ZIP 解压核对失败',
  'ZIP 解压大小不一致',
  'ZIP 写入未完成',
  'ZIP 已关闭',
  'ZIP 路径不合法',
  'ZIP 文件名过长',
]

/* 这些句子的头固定、尾巴拼的是包内文件名（界面允许拼文件名）——按前缀认。 */
export const PACKAGE_REASON_PREFIXES: readonly string[] = [
  '不是普通文件：',
  '导出期间文件发生变化：',
  '导出期间文件大小发生变化：',
  'ZIP 路径重复：',
]

/** 该文本是否是上屏允许的数据包原因：整句在白名单，或属于前缀型固定句。 */
export function packageKnownReason(message: string): boolean {
  return PACKAGE_KNOWN_REASONS.includes(message) || PACKAGE_REASON_PREFIXES.some(prefix => message.startsWith(prefix))
}
