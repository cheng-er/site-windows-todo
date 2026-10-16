/* `openAppDb` 的实现。与 `app-db.ts` 分开，是为了让 `node --test` 测得了
 * 「版本不匹配就报错、不自动迁移」这条闸——`app-db.ts` 里那句
 * `import initSql from '../schema/001-init.sql'` 是 esbuild 的文本导入，
 * 测试加载器认不了 `.sql`。
 *
 * 生产调用仍走 `app-db.ts`：不传第二参数时用打包进来的那份 SQL，
 * 默认行为一个字节不变。 */

import { closeSync, existsSync, linkSync, lstatSync, openSync, readdirSync, unlinkSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { openDb, type Db } from './db.ts'

/** 当前代码期望的 schema 版本。与 `001-init.sql` 里 meta 表写入的值对齐。
 *
 * **两处必须一起改**：新库发布前也核对表和版本，未通过校验不能发布。
 * `backup.ts` 的备份校验也引用它。
 *
 * v2（P1 批次 2）增加归属；v3（P4-2）增加独立字段版本和同步账本；
 * v4（四象限）增加电脑本地的手动紧急标记。每步迁移各自冻结。 */
export const EXPECTED_SCHEMA_VERSION = 4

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

/** 文件是 SQLite 库、也正常打开了，但里面没有闪记的表——
 * 那是别的程序的数据，不是「第一次使用」。往里建表 = 改写别人的库。 */
export class NotAppDatabaseError extends Error {
  readonly code = 'NOT_APP_DATABASE' as const
  readonly dbPath: string
  constructor(dbPath: string, message: string) {
    super(message)
    this.name = 'NotAppDatabaseError'
    this.dbPath = dbPath
  }
}

/** 拒开时给人看的提示 + 给界面用的命令。旧库只允许显式、有备份的逐级迁移。 */
function refuseDetail(path: string, found: number): { message: string; commands: string[] } {
  const head = `数据库 schema 版本是 ${found}，本版程序期望 ${EXPECTED_SCHEMA_VERSION}。不自动迁移——`
  const v3 = `npm run db:migrate:v3 -- "${path}" "${path}.before-v3.db"`
  const v4 = `npm run db:migrate:v4 -- "${path}" "${path}.before-v4.db"`
  if (found === 1) {
    const commands = [
      `npm run db:migrate -- "${path}" --dry-run`,
      `npm run db:migrate -- "${path}"`,
      v3, v4,
    ]
    return { commands, message: head +
      '请先完全退出工程记录（包括托盘图标），在项目目录用迁移命令升级（命令会先自动备份）。' +
      `先用 --dry-run 试一遍：${commands[0]} ；` +
      `试运行报告无误后再正式迁移：${commands[1]}；` +
      `然后依次运行 ${commands[2]}、${commands[3]} 升到本版。也可在闪记的提示页点「备份并升级」。` }
  }
  if (found === 2) {
    const commands = [v3, v4]
    return { commands, message: head + `请完全退出工程记录后依次运行 ${commands[0]}、${commands[1]}；每条的第二个路径都必须不存在，命令先备份再迁移。也可在闪记的提示页点「备份并升级」。` }
  }
  if (found === 3) {
    const commands = [v4]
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

/** 同一读取事务内统计全部对象、核对必需表和版本，不能用主文件旧快照代替当前 WAL 状态。 */
function validateAppDatabase(db: Db, path: string, allowEmpty = false): number | null {
  db.exec('BEGIN')
  try {
    const schema = db.get<{ total: number; items: number; meta: number }>(
      "SELECT COUNT(*) AS total, SUM(type = 'table' AND name = 'items') AS items, SUM(type = 'table' AND name = 'meta') AS meta FROM sqlite_master",
    )!
    if (allowEmpty && schema.total === 0) return null
    if (!schema.items || !schema.meta) {
      throw new NotAppDatabaseError(path, '数据目录里的 data.db 不是闪记创建的，闪记没有修改它。')
    }
    const row = db.get<{ v: string }>("SELECT v FROM meta WHERE k = 'schema_version'")
    const version = Number(row?.v)
    if (!row || !Number.isInteger(version) || version < 1) {
      throw new NotAppDatabaseError(path, '数据目录里的 data.db 不是闪记创建的，闪记没有修改它。')
    }
    if (version !== EXPECTED_SCHEMA_VERSION) {
      const detail = refuseDetail(path, version)
      throw new SchemaVersionError(path, version, EXPECTED_SCHEMA_VERSION, detail.message, detail.commands)
    }
    return version
  } finally {
    db.exec('ROLLBACK')
  }
}

export interface OpenAppDbOptions {
  /** 测试替换文件的注入点；生产调用不传。发生在只读探针关闭之后。 */
  beforeWritableOpen?: () => void
  /** 测试发布竞态的注入点；临时库已校验且连接已关闭，生产调用不传。 */
  beforePublish?: (temporaryPath: string) => void
}

const SIDECARS = ['-wal', '-shm', '-journal'] as const

/** 仅清理由本应用 UUID 命名的普通临时文件，不跟随链接、不递归删除目录。 */
function cleanupCreatingFiles(path: string): void {
  const prefix = basename(path) + '.creating-'
  for (const name of readdirSync(dirname(path))) {
    if (!name.startsWith(prefix) || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}(?:-(?:wal|shm|journal))?$/.test(name.slice(prefix.length))) continue
    const candidate = join(dirname(path), name)
    if (!lstatSync(candidate).isFile()) continue
    try { unlinkSync(candidate) }
    catch (error) {
      // Windows 上其他首建进程仍持有的临时库无法删除，保留并记录，不影响已有库。
      if (!['EBUSY', 'EPERM', 'ENOENT'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('[openAppDb] 临时库仍被占用，保留：', candidate, error)
    }
  }
}

/** 用硬链接占据新名称再移除旧名称，备份与发布都不覆盖任何已有目标。 */
function moveWithoutReplace(from: string, to: string): void {
  linkSync(from, to)
  unlinkSync(from)
}

function archiveEmptyDatabase(path: string): void {
  const backup = `${path}.空库-${new Date().toISOString().replaceAll(':', '-')}-${randomUUID()}.bak`
  // 先保留主文件，所有已有伴随文件同样保留，避免把旧 WAL 用到新库上。
  linkSync(path, backup)
  for (const suffix of SIDECARS) if (existsSync(path + suffix)) moveWithoutReplace(path + suffix, backup + suffix)
  // 主路径最后移除，中途中断或旁文件移动失败时仍可在下次启动识别并保留空库。
  unlinkSync(path)
  console.warn('[openAppDb] 零对象空库已原样保留，重新创建：', backup)
}

function openExistingDatabase(path: string, options: OpenAppDbOptions): Db {
  options.beforeWritableOpen?.()
  let guard: Db | undefined
  try {
    return openDb(path, {
      beforeWrite: writable => {
        // 拒开的可写连接关闭时也可能 checkpoint。保留一个已读过的只读连接，
        // 直到可写连接关闭，防止它成为最后一个 WAL 连接而改写被拒主文件。
        guard = openDb(path, { readonly: true })
        guard.get('PRAGMA schema_version')
        validateAppDatabase(writable, path)
        guard.close()
        guard = undefined
      },
    })
  } finally {
    guard?.close()
  }
}

export function openAppDb(path: string, initSql: string, options: OpenAppDbOptions = {}): OpenAppDbResult {
  cleanupCreatingFiles(path)
  if (existsSync(path)) {
    // 没有 WAL 时 immutable 避免拒开产生旁文件；已有 WAL 时读取当前已提交状态。
    const probe = openDb(path, { readonly: true, immutable: !existsSync(path + '-wal') })
    let empty: boolean
    try { empty = validateAppDatabase(probe, path, true) === null }
    finally { probe.close() }
    if (!empty) return { db: openExistingDatabase(path, options), fresh: false, schemaVersion: EXPECTED_SCHEMA_VERSION }
    archiveEmptyDatabase(path)
  }

  const temporaryPath = `${path}.creating-${randomUUID()}`
  closeSync(openSync(temporaryPath, 'wx'))
  let creating: Db | undefined
  try {
    creating = openDb(temporaryPath)
    creating.tx(() => { creating!.exec(initSql) })
    validateAppDatabase(creating, path)
    const check = creating.get<{ quick_check: string }>('PRAGMA quick_check')
    if (check?.quick_check !== 'ok') throw new Error(`新库校验失败：${check?.quick_check}`)
    // 显式 checkpoint 后关闭；发布的主文件须独立完整，不依赖临时名称的 WAL。
    creating.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    creating.close()
    creating = undefined
    options.beforeWritableOpen?.()
    options.beforePublish?.(temporaryPath)
    try { linkSync(temporaryPath, path) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      // 目标被抢先创建；本轮临时库放弃，重新走只读身份判定，不重复执行测试钩子。
      unlinkSync(temporaryPath)
      return openAppDb(path, initSql)
    }
    unlinkSync(temporaryPath)
    return { db: openExistingDatabase(path, {}), fresh: true, schemaVersion: EXPECTED_SCHEMA_VERSION }
  } finally {
    creating?.close()
    for (const suffix of ['', ...SIDECARS]) if (existsSync(temporaryPath + suffix)) unlinkSync(temporaryPath + suffix)
  }
}
