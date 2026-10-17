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
  for (const suffix of ['-wal','-shm','-journal']) if (existsSync(source + suffix)) throw new Error('库仍被占用或有未合并日志，请先完整退出应用。请用软件里的「备份并升级」，它会先安全合并临时文件。')
  /* immutable 探针：不读 WAL、不建 -shm/-wal、不上锁。
   * 普通只读连接会建伴随文件并持 SHARED 锁——锁会挡住别的进程 close 时的
   * checkpoint，人家已提交的帧留在 -wal 里；事后再删伴随文件就是把那些帧删掉，
   * 是实打实的丢数据（终验 r1-M1）。**迁移命令不删除任何文件。**
   * 代价：immutable 看到的是打开时刻的主库镜像——探针期间的并发提交它看不见，
   * 那部分由拿锁之后的复查兜底（版本 + 完整性在下面读写连接上再查一遍）。 */
  const probe = openDb(source, { immutable: true })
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
      /* immutable 探针漏看的并发帧此刻已全部并入主库，版本复查旁边把完整性也复查掉。 */
      if (db.get<{ integrity_check: string }>('PRAGMA integrity_check')?.integrity_check !== 'ok') throw new Error('源库完整性检查失败')
    })
    mkdirSync(dirname(target), { recursive: true })
    await db.backupTo(target)
    /* 备份核验与对拍共用同一个 ATTACH。
     * mode=ro&immutable=1：immutable 让 SQLite 不建 -shm/-wal、不上锁——
     * 原先用独立只读连接（openDb readonly）做核验，就是它把
     * `<备份>-shm`/`<备份>-wal` 留在备份旁边的。 */
    db.run('ATTACH DATABASE ? AS migration_backup',`${pathToFileURL(target).href}?mode=ro&immutable=1`)
    try {
      if (db.get<{ integrity_check: string }>('PRAGMA migration_backup.integrity_check')?.integrity_check !== 'ok') throw new Error('备份完整性检查失败')
      if (db.get<{ v: string }>("SELECT v FROM migration_backup.meta WHERE k='schema_version'")?.v !== '2') throw new Error('备份版本不匹配')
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
