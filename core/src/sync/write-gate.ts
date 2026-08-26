/* 云盘写闸的结构判据
 *
 * 切换日之前新版不许写云盘，否则和老 C# 版就是两个写者。
 * 以前只钉 `--soak` 打过的库；正式安装走空库启动，没有那个标记，
 * 关闸全靠默认值和手册纪律。这里改成：
 *
 *   浸泡标记 → 强制只试跑（双发）
 *   否则还没做过切换导入 → 同样强制（空库 / 浸泡期从手机拉的库）
 *   有 cutover_import_at_ms → 按配置走（B.2 导入之后唯一能关闸的状态）
 *
 * 两个标记同时在时浸泡优先：带着重复 outbox 的库写出去就是双发。
 *
 * dry-run 的准确范围是：**零写云盘、零写 pending、不改 `delivered`**。
 * 不是「零写库」——ingestUplink 无条件落库，repeat-B 还会往 sync_outbox 插行。
 * 浸泡期的库就是这么从手机灌起来的。
 */

import type { Db } from '../db.ts'

export const META_SOAK_IMPORT_AT_MS = 'soak_import_at_ms'
export const META_CUTOVER_IMPORT_AT_MS = 'cutover_import_at_ms'

export type WriteGateLock = 'none' | 'soak' | 'no-cutover'

function hasMeta(db: Db, key: string): boolean {
  return !!db.get<{ v: string }>('SELECT v FROM meta WHERE k = ?', key)
}

export function writeGateLock(db: Db): WriteGateLock {
  if (hasMeta(db, META_SOAK_IMPORT_AT_MS)) return 'soak'
  if (!hasMeta(db, META_CUTOVER_IMPORT_AT_MS)) return 'no-cutover'
  return 'none'
}

/** 配置里存的是 false 也照样压成 true——只测默认值等于没测。 */
export function lockedDryRunOnly(db: Db, storedDryRunOnly: boolean): boolean {
  return writeGateLock(db) === 'none' ? storedDryRunOnly : true
}
