/* `openAppDb` 的实现。与 `app-db.ts` 分开，是为了让 `node --test` 测得了
 * 「版本不匹配就报错、不自动迁移」这条闸——`app-db.ts` 里那句
 * `import initSql from '../schema/001-init.sql'` 是 esbuild 的文本导入，
 * 测试加载器认不了 `.sql`。
 *
 * 生产调用仍走 `app-db.ts`：不传第二参数时用打包进来的那份 SQL，
 * 默认行为一个字节不变。 */

import { openDb, type Db } from './db.ts'

/** 当前代码期望的 schema 版本。与 `001-init.sql` 里 meta 表写入的值对齐。 */
export const EXPECTED_SCHEMA_VERSION = 1

export interface OpenAppDbResult {
  db: Db
  /** 这次是不是新建的空库 */
  fresh: boolean
  schemaVersion: number
}

export function openAppDb(path: string, initSql: string): OpenAppDbResult {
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
