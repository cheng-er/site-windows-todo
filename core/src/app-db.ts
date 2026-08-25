/* 应用数据库的打开与建表
 *
 * 与 `selfcheck.ts` 的区别：那个碰的是临时探针库，这个碰的是**真库**。
 * 所以这里的红线更紧：
 *   · 只建表，**不做任何数据改写**；
 *   · 已有库一律不动 schema——迁移是以后独立的一步，不能藏在「打开」里悄悄发生。
 */

import { openDb, type Db } from './db.ts'
import initSql from '../schema/001-init.sql'

/** 当前代码期望的 schema 版本。与 `001-init.sql` 里 meta 表写入的值对齐。 */
export const EXPECTED_SCHEMA_VERSION = 1

export interface OpenAppDbResult {
  db: Db
  /** 这次是不是新建的空库 */
  fresh: boolean
  schemaVersion: number
}

export function openAppDb(path: string): OpenAppDbResult {
  const db = openDb(path)

  const hasItems = db.get<{ n: number }>(
    "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'items'",
  )!.n > 0

  if (!hasItems) {
    // 空库：建表。整段包在一个事务里，中途失败不会留下半张 schema。
    db.tx(() => { db.exec(initSql) })
    return { db, fresh: true, schemaVersion: EXPECTED_SCHEMA_VERSION }
  }

  const v = Number(db.get<{ v: string }>("SELECT v FROM meta WHERE k = 'schema_version'")?.v ?? 0)

  /* 版本不匹配就**报错退出，不自动迁移**。
   * 自动迁移看着贴心，实际是在用户没准备好备份的时候改他的数据。
   * 迁移要有自己的一步、自己的备份、自己的对拍。 */
  if (v !== EXPECTED_SCHEMA_VERSION) {
    db.close()
    throw new Error(
      `数据库 schema 版本是 ${v}，本版程序期望 ${EXPECTED_SCHEMA_VERSION}。` +
      '不自动迁移——请先备份，再走迁移流程。',
    )
  }

  return { db, fresh: false, schemaVersion: v }
}
