import { existsSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { openDb, type Db } from '../src/db.ts'
import { isDateKey } from '../src/domain/date.ts'
import { V3_COLUMNS, V3_TABLES_SQL } from '../src/sync/storage-schema.ts'

/** 调用方必须先完成可恢复备份。仅增加列/表，不改旧业务值。 */
export function migrateV2Db(db: Db): void {
  if (db.get<{ v: string }>("SELECT v FROM meta WHERE k='schema_version'")?.v !== '2')
    throw new Error('迁移只接受 schema 2')
  db.tx(() => {
    for (const [name, definition] of Object.entries(V3_COLUMNS)) db.exec(`ALTER TABLE items ADD COLUMN ${name} ${definition}`)
    db.exec('ALTER TABLE sync_outbox ADD COLUMN event_id TEXT; CREATE UNIQUE INDEX idx_outbox_event_id ON sync_outbox(event_id)')
    db.exec(V3_TABLES_SQL)
    db.run("UPDATE items SET domain_asserted = CASE WHEN domain='daily' THEN 1 ELSE 0 END")
    for (const row of db.all<{ id: string; my_day_date: string | null }>('SELECT id,my_day_date FROM items')) {
      if (!row.my_day_date) continue
      if (isDateKey(row.my_day_date)) db.run('UPDATE items SET my_day_asserted=1 WHERE id=?', row.id)
      else {
        db.run('UPDATE items SET my_day_outbound_paused=1 WHERE id=?', row.id)
        db.run(`INSERT INTO sync_v2_rejections(identity,item_id,field,reason,evidence) VALUES (?,?,?,?,?)`,
          `migration:${row.id}:my_day_date`, row.id, 'my_day_date', 'INVALID_LEGACY_MY_DAY_DATE',
          JSON.stringify({ original_value: row.my_day_date }))
      }
    }
    db.run("UPDATE meta SET v='3' WHERE k='schema_version'")
    if (db.get<{ integrity_check:string }>('PRAGMA integrity_check')?.integrity_check !== 'ok') throw new Error('迁移后完整性检查失败，已回滚')
    if (db.all('PRAGMA foreign_key_check').length) throw new Error('迁移后外键检查失败，已回滚')
  })
}

export interface MigrationSummary {
  backupPath:string
  schemaVersion:'3'
  tables:{ name:string; before:number|null; after:number }[]
}
const quoteName=(name:string):string=>'"'+name.replaceAll('"','""')+'"'

/** 备份以 mode=ro 挂载；所有旧列在 SQLite 内按存储类型、完整值和重数对拍，含 NUL/BLOB。 */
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
    if(!was)continue
    if(b!==a)throw new Error(`迁移对拍失败：${name} 行数 ${b} → ${a}`)
    const columns=db.all<{name:string}>(`PRAGMA migration_backup.table_info(${table})`).map(r=>quoteName(r.name))
    const projection=columns.flatMap(c=>[`typeof(${c})`,`${c} COLLATE BINARY`]).join(',')
    const filter=name==='meta'?" WHERE k <> 'schema_version'":''
    const select=(schema:string)=>`SELECT ${projection},COUNT(*) FROM ${schema}.${table}${filter} GROUP BY ${projection}`
    const left=select('migration_backup'),right=select('main')
    if(db.get(`SELECT 1 FROM (${left} EXCEPT ${right}) UNION ALL SELECT 1 FROM (${right} EXCEPT ${left}) LIMIT 1`))
      throw new Error(`迁移对拍失败：${name} 旧列完整值或存储类型不一致`)
  }
  if(db.get<{v:string}>("SELECT v FROM migration_backup.meta WHERE k='schema_version'")?.v!=='2'
    ||db.get<{v:string}>("SELECT v FROM main.meta WHERE k='schema_version'")?.v!=='3')throw new Error('迁移对拍失败：版本号不是 2 → 3')
  return tables
}

export async function migrateV2File(path: string, backupPath: string): Promise<MigrationSummary> {
  const source = resolve(path), target = resolve(backupPath)
  if (source === target || !existsSync(source) || existsSync(target)) throw new Error('需要现存源库和全新备份路径')
  for (const suffix of ['-wal','-shm','-journal']) if (existsSync(source + suffix)) throw new Error('库仍被占用或有未合并日志，请先完整退出应用')
  // 拒绝不兼容文件前只读检查，不能为一个错误路径先改 journal_mode。
  const probe = openDb(source, { readonly: true, busyTimeoutMs: 0 })
  try {
    if (probe.get<{ v: string }>("SELECT v FROM meta WHERE k='schema_version'")?.v !== '2') throw new Error('迁移只接受 schema 2')
    if (probe.get<{ integrity_check: string }>('PRAGMA integrity_check')?.integrity_check !== 'ok') throw new Error('源库完整性检查失败')
  } finally { probe.close() }
  const db = openDb(source, { busyTimeoutMs: 0 })
  try {
    // 空写事务取得独占锁；EXCLUSIVE 模式在 COMMIT 后仍持锁至连接关闭，覆盖异步备份窗口。
    db.exec('PRAGMA locking_mode=EXCLUSIVE')
    db.tx(() => {
      if (db.get<{ v: string }>("SELECT v FROM meta WHERE k='schema_version'")?.v !== '2') throw new Error('迁移只接受 schema 2')
    })
    mkdirSync(dirname(target), { recursive: true })
    await db.backupTo(target)
    const backup = openDb(target, { readonly: true })
    try {
      if (backup.get<{ integrity_check: string }>('PRAGMA integrity_check')?.integrity_check !== 'ok') throw new Error('备份完整性检查失败')
      if (backup.get<{ v: string }>("SELECT v FROM meta WHERE k='schema_version'")?.v !== '2') throw new Error('备份版本不匹配')
    } finally { backup.close() }
    // 在线备份已结束并只读核验；immutable 避免源连接的 EXCLUSIVE 模式向只读 WAL 备份申请写锁。
    db.run('ATTACH DATABASE ? AS migration_backup',`${pathToFileURL(target).href}?mode=ro&immutable=1`)
    try {
      // DDL、版本与对拍同一提交边界；失败保留 schema 2 原库和只读备份。
      const tables=db.tx(()=>{migrateV2Db(db);return compareBackup(db)})
      return {backupPath:target,schemaVersion:'3',tables}
    } catch(e) {
      throw new Error(`迁移失败：${e instanceof Error?e.message:String(e)}；备份保留在 ${target}`,{cause:e})
    } finally {db.exec('DETACH DATABASE migration_backup')}
  } finally { db.close() }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [path, backupPath] = process.argv.slice(2)
  if (!path || !backupPath) { console.error('用法：npm run db:migrate:v3 -- <schema2库> <全新备份路径>'); process.exitCode = 2 }
  else migrateV2File(path, backupPath).then(r=>{
    console.log(`迁移成功；备份：${r.backupPath}`)
    for(const t of r.tables)console.log(`${t.name}：${t.before??'新表'} → ${t.after}`)
    console.log(`旧表旧列完整值对拍通过；schema_version：2 → ${r.schemaVersion}`)
  }).catch(e => { console.error(e); process.exitCode = 1 })
}
