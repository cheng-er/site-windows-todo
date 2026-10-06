/* 应用数据库的打开与建表
 *
 * 与 `selfcheck.ts` 的区别：那个碰的是临时探针库，这个碰的是**真库**。
 * 所以这里的红线更紧：
 *   · 只建表，**不做任何数据改写**；
 *   · 已有库一律不动 schema——迁移是以后独立的一步，不能藏在「打开」里悄悄发生。
 */

import bundledInitSql from '../schema/001-init.sql'
import {
  openAppDb as openAppDbWithSql,
  EXPECTED_SCHEMA_VERSION,
  SchemaVersionError,
  type OpenAppDbResult,
} from './open-app-db.ts'

export { EXPECTED_SCHEMA_VERSION, SchemaVersionError, type OpenAppDbResult }

/**
 * 打开应用库。第二参数只给测试注入建表语句——`node --test` 加载不了 `.sql`。
 * **不传时仍用 esbuild 打进来的那份，生产调用点一个参数都不用改。**
 */
export function openAppDb(path: string, initSql?: string): OpenAppDbResult {
  return openAppDbWithSql(path, initSql ?? bundledInitSql)
}
