import frozenV2Sql from '../../core/schema/002-frozen-v2.sql'
import { createDatabaseUpgrade } from './db-upgrade.ts'

/** 与 app-db.ts 一样内联 SQL，不依赖安装目录里存在源码。 */
export function createBundledDatabaseUpgrade(dbPath: string, canUpgrade: () => boolean) {
  return createDatabaseUpgrade(dbPath, { canUpgrade, frozenV2Sql })
}
