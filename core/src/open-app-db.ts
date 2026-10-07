/* `openAppDb` 的实现。与 `app-db.ts` 分开，是为了让 `node --test` 测得了
 * 「版本不匹配就报错、不自动迁移」这条闸——`app-db.ts` 里那句
 * `import initSql from '../schema/001-init.sql'` 是 esbuild 的文本导入，
 * 测试加载器认不了 `.sql`。
 *
 * 生产调用仍走 `app-db.ts`：不传第二参数时用打包进来的那份 SQL，
 * 默认行为一个字节不变。 */

import { openDb, type Db } from './db.ts'

/** 当前代码期望的 schema 版本。与 `001-init.sql` 里 meta 表写入的值对齐。
 *
 * **两处必须一起改**：新库在下面 `if (!hasItems)` 分支里不读 meta、直接返回这个常量，
 * 只改一处的话会出现「第一次能开、第二次拒开」。`backup.ts` 的备份校验也引用它。
 *
 * v2（P1 批次 2）增加归属；v3（P4-2）增加独立字段版本和同步账本。两步迁移各自冻结。 */
export const EXPECTED_SCHEMA_VERSION = 3

/** 拒开旧库的类型化错误。
 *
 * 拒开页要按「当前版本 / 期望版本 / 建议命令」渲染专门说明——
 * 这些字段只能由结构化错误带出来，**不许去匹配 message 字符串**
 * （文案一改，界面就静默坏掉）。`message` 照旧写完整人话，进诊断报告 rawError。 */
export class SchemaVersionError extends Error {
  readonly code = 'SCHEMA_VERSION_MISMATCH' as const
  readonly dbPath: string
  readonly found: number
  readonly expected: number
  /** 已代入实际路径的建议命令。比本版新（或没有可给命令）时为空数组。 */
  readonly commands: string[]
  constructor(dbPath: string, found: number, expected: number, message: string, commands: string[]) {
    super(message)
    this.name = 'SchemaVersionError'
    this.dbPath = dbPath
    this.found = found
    this.expected = expected
    this.commands = commands
  }
}

/** 拒开时给人看的提示 + 给界面用的命令。旧库只允许显式、有备份的逐级迁移。 */
function refuseDetail(path: string, found: number): { message: string; commands: string[] } {
  const head = `数据库 schema 版本是 ${found}，本版程序期望 ${EXPECTED_SCHEMA_VERSION}。不自动迁移——`
  if (found === 1) {
    const commands = [
      `npm run db:migrate -- "${path}" --dry-run`,
      `npm run db:migrate -- "${path}"`,
      `npm run db:migrate:v3 -- "${path}" "${path}.before-v3.db"`,
    ]
    return { commands, message: head +
      '请先完全退出工程记录（包括托盘图标），在项目目录用迁移命令升级（命令会先自动备份）。' +
      `先用 --dry-run 试一遍：${commands[0]} ；` +
      `试运行报告无误后再正式迁移：${commands[1]}；` +
      `然后运行 ${commands[2]} 升到本版。也可在闪记的提示页点「备份并升级」。` }
  }
  if (found === 2) {
    const commands = [`npm run db:migrate:v3 -- "${path}" "${path}.before-v3.db"`]
    return { commands, message: head + `请完全退出工程记录后运行 ${commands[0]}；第二个路径必须不存在，命令先备份再迁移。也可在闪记的提示页点「备份并升级」。` }
  }
  return { commands: [], message: head +
    `迁移命令 npm run db:migrate 只支持 v1 → v2，处理不了 v${found}。` +
    '请保留原文件、不要手工改动；如果是更新版本的程序建的库，请换用对应版本的程序打开。' }
}

export interface OpenAppDbResult {
  db: Db
  /** 这次是不是新建的空库 */
  fresh: boolean
  schemaVersion: number
}

export function openAppDb(path: string, initSql: string): OpenAppDbResult {
  const db = openDb(path)

  try {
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
      const detail = refuseDetail(path, v)
      throw new SchemaVersionError(path, v, EXPECTED_SCHEMA_VERSION, detail.message, detail.commands)
    }

    return { db, fresh: false, schemaVersion: v }
  } catch (error) {
    db.close()
    throw error
  }
}
