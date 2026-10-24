import { existsSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { openDb, type Db } from '../src/db.ts'

interface TableStep<To extends string> {
  from: string
  to: To
  ddl: string
  newTables: readonly string[]
}
export interface MigrationSummary<To extends string> {
  backupPath: string
  schemaVersion: To
  tables: { name: string; before: number | null; after: number }[]
}
const version = (db: Db, schema = 'main') => db.get<{v:string}>(`SELECT v FROM ${schema}.meta WHERE k='schema_version'`)?.v
const quoteName = (name: string) => '"' + name.replaceAll('"', '""') + '"'
function integrity(db: Db, schema = 'main'): void {
  const rows = db.all<{integrity_check:string}>(`PRAGMA ${schema}.integrity_check`)
  if (rows.length !== 1 || rows[0]?.integrity_check !== 'ok') throw new Error(`${schema} 完整性检查失败`)
  if (db.all(`PRAGMA ${schema}.foreign_key_check`).length) throw new Error(`${schema} 外键检查失败`)
}

/** v5/v6 仅加本地表，旧表一列不动。文件入口将此事务嵌在对拍事务中。 */
export function migrateTablesDb<To extends string>(db: Db, step: TableStep<To>): void {
  if (version(db) !== step.from) throw new Error(`迁移只接受 schema ${step.from}`)
  db.tx(() => {
    db.exec(step.ddl)
    db.run("UPDATE meta SET v=? WHERE k='schema_version'", step.to)
    integrity(db)
  })
}

/** SQLite 内按存储类型、完整值、重数双向 EXCEPT，含 NUL/BLOB；旧列与行数不变，新表恰好为空。 */
function compareBackup<To extends string>(db: Db, step: TableStep<To>): MigrationSummary<To>['tables'] {
  const names = (schema: string) => db.all<{name:string}>(`SELECT name FROM ${schema}.sqlite_master WHERE type='table' ORDER BY name`).map(r => r.name)
  const before = names('migration_backup'), after = names('main')
  for (const name of step.newTables) if (!after.includes(name) || before.includes(name)) throw new Error(`迁移对拍失败：新表 ${name} 缺失或原已存在`)
  const tables: MigrationSummary<To>['tables'] = []
  for (const name of [...new Set([...before, ...after])].toSorted()) {
    const table = quoteName(name), was = before.includes(name)
    if (!after.includes(name)) throw new Error(`迁移对拍失败：旧表 ${name} 丢失`)
    const b = was ? db.get<{n:number}>(`SELECT COUNT(*) AS n FROM migration_backup.${table}`)!.n : null
    const a = db.get<{n:number}>(`SELECT COUNT(*) AS n FROM main.${table}`)!.n
    tables.push({ name, before: b, after: a })
    if (!was) {
      if (!step.newTables.includes(name) || a !== 0) throw new Error(`迁移对拍失败：新表 ${name} 非预期或不为空`)
      continue
    }
    if (b !== a) throw new Error(`迁移对拍失败：${name} 行数 ${b} → ${a}`)
    const columnsOf = (schema: string) => db.all<{name:string}>(`PRAGMA ${schema}.table_info(${table})`).map(r => quoteName(r.name))
    const columns = columnsOf('migration_backup')
    if (JSON.stringify(columns) !== JSON.stringify(columnsOf('main'))) throw new Error(`迁移对拍失败：${name} 旧列发生变化`)
    const projection = columns.flatMap(c => [`typeof(${c})`, `${c} COLLATE BINARY`]).join(',')
    const filter = name === 'meta' ? " WHERE k <> 'schema_version'" : ''
    const select = (schema: string) => `SELECT ${projection},COUNT(*) FROM ${schema}.${table}${filter} GROUP BY ${projection}`
    const left = select('migration_backup'), right = select('main')
    if (db.get(`SELECT 1 FROM (${left} EXCEPT ${right}) UNION ALL SELECT 1 FROM (${right} EXCEPT ${left}) LIMIT 1`)) throw new Error(`迁移对拍失败：${name} 旧列完整值或存储类型不一致`)
  }
  if (version(db, 'migration_backup') !== step.from || version(db) !== step.to) throw new Error(`迁移对拍失败：版本号不是 ${step.from} → ${step.to}`)
  return tables
}

/** immutable 探针 → 独占锁内复查 → backupTo → 只读挂载核验 → 同事务迁移与对拍。
 * 不删除文件；任何失败保留原库与已经生成的备份，错误附实际备份路径。 */
export async function migrateTablesFile<To extends string>(path: string, backupPath: string, step: TableStep<To>): Promise<MigrationSummary<To>> {
  const source = resolve(path), target = resolve(backupPath)
  let backedUp = false
  try {
    if (source === target || !existsSync(source) || existsSync(target)) throw new Error('需要现存源库和全新备份路径')
    for (const suffix of ['-wal','-shm','-journal']) if (existsSync(source + suffix)) throw new Error('库仍被占用或有未合并日志，请先完整退出应用。请用软件里的「备份并升级」，它会先安全合并临时文件。')
    const checkSource = (db: Db) => {
      if (version(db) !== step.from) throw new Error(`迁移只接受 schema ${step.from}`)
      integrity(db)
    }
    const probe = openDb(source, { immutable: true })
    try { checkSource(probe) } finally { probe.close() }
    const db = openDb(source, { busyTimeoutMs: 0 })
    try {
      // 空写事务取独占锁，EXCLUSIVE 在提交后继续持锁，覆盖异步备份窗口。
      db.exec('PRAGMA locking_mode=EXCLUSIVE')
      db.tx(() => { checkSource(db) })
      mkdirSync(dirname(target), { recursive: true })
      await db.backupTo(target)
      backedUp = true
      db.run('ATTACH DATABASE ? AS migration_backup', `${pathToFileURL(target).href}?mode=ro&immutable=1`)
      try {
        integrity(db, 'migration_backup')
        if (version(db, 'migration_backup') !== step.from) throw new Error('备份版本不匹配')
        const tables = db.tx(() => { migrateTablesDb(db, step); return compareBackup(db, step) })
        return { backupPath: target, schemaVersion: step.to, tables }
      } finally { db.exec('DETACH DATABASE migration_backup') }
    } finally { db.close() }
  } catch (error) {
    const where = backedUp ? `备份路径：${target}（已生成的备份保留）` : `未生成备份（目标路径：${target}）`
    throw new Error(`迁移失败：${error instanceof Error ? error.message : String(error)}；${where}`, { cause: error })
  }
}
