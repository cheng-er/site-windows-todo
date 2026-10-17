import { existsSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { openDb, type Db } from '../src/db.ts'

/** v4 只加这一列。定义必须与 `core/schema/001-init.sql` 里 items.manual_urgent 那一行逐字一致
 *  （`core/test/migrate-v3-to-v4.test.ts` 钉着）；ALTER 追加在表尾，新建库里它也是最后一列。 */
export const V4_MANUAL_URGENT_COLUMN = 'manual_urgent INTEGER NOT NULL DEFAULT 0 CHECK (manual_urgent IN (0,1))'

const version = (db: Db, schema = 'main'): string | undefined =>
  db.get<{ v: string }>(`SELECT v FROM ${schema}.meta WHERE k='schema_version'`)?.v

/** 调用方必须先完成可恢复备份。只加一列、改版本号，不改任何旧值。 */
export function migrateV3Db(db: Db): void {
  if (version(db) !== '3') throw new Error('迁移只接受 schema 3')
  db.tx(() => {
    db.exec(`ALTER TABLE items ADD COLUMN ${V4_MANUAL_URGENT_COLUMN}`)
    db.run("UPDATE meta SET v='4' WHERE k='schema_version'")
    if (db.get<{ integrity_check:string }>('PRAGMA integrity_check')?.integrity_check !== 'ok') throw new Error('迁移后完整性检查失败，已回滚')
    if (db.all('PRAGMA foreign_key_check').length) throw new Error('迁移后外键检查失败，已回滚')
  })
}

export interface MigrationSummary {
  backupPath:string
  schemaVersion:'4'
  tables:{ name:string; before:number|null; after:number }[]
}
const quoteName=(name:string):string=>'"'+name.replaceAll('"','""')+'"'

/** 备份以 mode=ro 挂载；所有旧列在 SQLite 内按存储类型、完整值和重数对拍，含 NUL/BLOB。
 *  新列只许全是默认值 0。 */
function compareBackup(db:Db):MigrationSummary['tables'] {
  const before=db.all<{name:string}>("SELECT name FROM migration_backup.sqlite_master WHERE type='table' ORDER BY name").map(r=>r.name)
  const after=db.all<{name:string}>("SELECT name FROM main.sqlite_master WHERE type='table' ORDER BY name").map(r=>r.name)
  const tables:MigrationSummary['tables']=[]
  for(const name of [...new Set([...before,...after])].toSorted()) {
    const table=quoteName(name),was=before.includes(name)
    if(!after.includes(name))throw new Error(`迁移对拍失败：旧表 ${name} 丢失`)
    const b=was?db.get<{n:number}>(`SELECT COUNT(*) AS n FROM migration_backup.${table}`)!.n:null
    const a=db.get<{n:number}>(`SELECT COUNT(*) AS n FROM main.${table}`)!.n
    tables.push({name,before:b,after:a})
    if(!was)throw new Error(`迁移对拍失败：v4 不应新增表 ${name}`)
    if(b!==a)throw new Error(`迁移对拍失败：${name} 行数 ${b} → ${a}`)
    const columns=db.all<{name:string}>(`PRAGMA migration_backup.table_info(${table})`).map(r=>quoteName(r.name))
    const projection=columns.flatMap(c=>[`typeof(${c})`,`${c} COLLATE BINARY`]).join(',')
    const filter=name==='meta'?" WHERE k <> 'schema_version'":''
    const select=(schema:string)=>`SELECT ${projection},COUNT(*) FROM ${schema}.${table}${filter} GROUP BY ${projection}`
    const left=select('migration_backup'),right=select('main')
    if(db.get(`SELECT 1 FROM (${left} EXCEPT ${right}) UNION ALL SELECT 1 FROM (${right} EXCEPT ${left}) LIMIT 1`))
      throw new Error(`迁移对拍失败：${name} 旧列完整值或存储类型不一致`)
  }
  if(db.get("SELECT 1 FROM main.items WHERE manual_urgent IS NOT 0 LIMIT 1"))throw new Error('迁移对拍失败：新列 manual_urgent 不是全为 0')
  if(version(db,'migration_backup')!=='3'||version(db)!=='4')throw new Error('迁移对拍失败：版本号不是 3 → 4')
  return tables
}

/** 与 v2→v3 同一套守则：immutable 探针、独占锁内复查、先备份再迁移、迁移与对拍同一事务。
 *  **不删除任何文件**；失败保留 schema 3 原库和只读备份。 */
export async function migrateV3File(path: string, backupPath: string): Promise<MigrationSummary> {
  const source = resolve(path), target = resolve(backupPath)
  if (source === target || !existsSync(source) || existsSync(target)) throw new Error('需要现存源库和全新备份路径')
  for (const suffix of ['-wal','-shm','-journal']) if (existsSync(source + suffix)) throw new Error('库仍被占用或有未合并日志，请先完整退出应用。请用软件里的「备份并升级」，它会先安全合并临时文件。')
  // immutable 探针不读 WAL、不建伴随文件、不上锁；并发提交由下面拿锁后的复查兜底。
  const probe = openDb(source, { immutable: true })
  try {
    if (version(probe) !== '3') throw new Error('迁移只接受 schema 3')
    if (probe.get<{ integrity_check: string }>('PRAGMA integrity_check')?.integrity_check !== 'ok') throw new Error('源库完整性检查失败')
  } finally { probe.close() }
  const db = openDb(source, { busyTimeoutMs: 0 })
  try {
    // 空写事务取得独占锁；EXCLUSIVE 模式在 COMMIT 后仍持锁至连接关闭，覆盖异步备份窗口。
    db.exec('PRAGMA locking_mode=EXCLUSIVE')
    db.tx(() => {
      if (version(db) !== '3') throw new Error('迁移只接受 schema 3')
      if (db.get<{ integrity_check: string }>('PRAGMA integrity_check')?.integrity_check !== 'ok') throw new Error('源库完整性检查失败')
    })
    mkdirSync(dirname(target), { recursive: true })
    await db.backupTo(target)
    // 备份核验与对拍共用同一个 ATTACH；immutable 不在备份旁留 -shm/-wal。
    db.run('ATTACH DATABASE ? AS migration_backup',`${pathToFileURL(target).href}?mode=ro&immutable=1`)
    try {
      if (db.get<{ integrity_check: string }>('PRAGMA migration_backup.integrity_check')?.integrity_check !== 'ok') throw new Error('备份完整性检查失败')
      if (version(db, 'migration_backup') !== '3') throw new Error('备份版本不匹配')
      const tables=db.tx(()=>{migrateV3Db(db);return compareBackup(db)})
      return {backupPath:target,schemaVersion:'4',tables}
    } catch(e) {
      throw new Error(`迁移失败：${e instanceof Error?e.message:String(e)}；备份保留在 ${target}`,{cause:e})
    } finally {db.exec('DETACH DATABASE migration_backup')}
  } finally { db.close() }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [path, backupPath] = process.argv.slice(2)
  if (!path || !backupPath) { console.error('用法：npm run db:migrate:v4 -- <schema3库> <全新备份路径>'); process.exitCode = 2 }
  else migrateV3File(path, backupPath).then(r=>{
    console.log(`迁移成功；备份：${r.backupPath}`)
    for(const t of r.tables)console.log(`${t.name}：${t.before??'新表'} → ${t.after}`)
    console.log(`旧表旧列完整值对拍通过；schema_version：3 → ${r.schemaVersion}`)
  }).catch(e => { console.error(e); process.exitCode = 1 })
}
