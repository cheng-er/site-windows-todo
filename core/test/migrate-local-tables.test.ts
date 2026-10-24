import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync, writeFileSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { testTempDir } from './temp-dir-node.ts'
import { openDb, type Db } from '../src/db.ts'
import { migrateV4Db, migrateV4File, V5_TABLES_SQL } from '../migrate/v4-to-v5.ts'
import { migrateV5Db, migrateV5File, V6_TABLES_SQL } from '../migrate/v5-to-v6.ts'
import { migrateTablesFile } from '../migrate/add-local-tables.ts'
import { checkDataFile } from '../src/service/check-data.ts'
import { exportDataPackage } from '../src/service/data-package.ts'
import { openAppDb, SchemaVersionError } from '../src/open-app-db.ts'

const sql = (name:string) => readFileSync(new URL(`../schema/${name}`,import.meta.url),'utf8').replaceAll('\r\n','\n')
const current = sql('001-init.sql'), v4 = sql('004-frozen-v4.sql'), v5 = sql('005-frozen-v5.sql')
const dirs = new Set<string>()
afterEach(() => { for (const dir of dirs) rmSync(dir,{recursive:true,force:true,maxRetries:10,retryDelay:50}); dirs.clear() })
const version = (db:Db) => db.get<{v:string}>("SELECT v FROM meta WHERE k='schema_version'")?.v
const steps = [
  { from:4, to:5, old:v4, next:v5, ddl:V5_TABLES_SQL, db:migrateV4Db, file:migrateV4File, tables:['projects','item_projects'] },
  { from:5, to:6, old:v5, next:current, ddl:V6_TABLES_SQL, db:migrateV5Db, file:migrateV5File, tables:['note_template_snapshots','notes','note_links','note_edit_log','op_batches','request_keys'] },
]
function fixture(old:string) {
  const dir=testTempDir(join(tmpdir(),'n17-local-migrate-')); dirs.add(dir)
  const path=join(dir,'数据 # %25.db'), backup=join(dir,'before.db')
  const db=openDb(path)
  try {
    db.exec(old)
    db.run("INSERT INTO items(id,canonical_type,canonical_status,text,business_date,created_at_ms,updated_at_ms,status_updated_at_ms,manual_urgent) VALUES ('task','WORK_TASK','OPEN',?,'2026-10-22',1,2,3,1)",'完整\u0000尾值')
    db.run("INSERT INTO timeline(item_id,at_ms,action,content,event_id) VALUES ('task',1,'note','流水','ev')")
    db.run("INSERT INTO sync_outbox(at_ms,event,item_id,payload,event_id) VALUES (1,'create','task','{}','out')")
    db.run("INSERT INTO edit_log(at_ms,source,item_id,field,op,old_value,new_value,batch_id) VALUES (1,'ui','task','note','set',NULL,?,'b')",new Uint8Array([0,255,1]))
    db.run("INSERT INTO meta VALUES ('custom',?)",'原样\u0000尾值')
    db.run("INSERT INTO sync_v2_events VALUES ('event','{}')")
    if (old === v5) {
      db.run("INSERT INTO projects(id,name,name_key,created_at_ms,updated_at_ms) VALUES ('p','原工程','原工程',1,2)")
      db.run("INSERT INTO item_projects VALUES ('task','p',3)")
    }
  } finally { db.close() }
  return {path,backup}
}
const schema = (db:Db) => db.all("SELECT type,name,tbl_name,sql FROM sqlite_master ORDER BY type,name")

for (const step of steps) {
  test(`v${step.from} 备份/数据包旧库：启动明确提示逐级升级，检查和打包拒绝冒充当前版本，不改原文件`,async()=>{
    const {path}=fixture(step.old), before=readFileSync(path)
    assert.throws(()=>openAppDb(path,current),(error:unknown)=>error instanceof SchemaVersionError&&error.commands.some(command=>command.includes('db:migrate:v6')))
    const checked=checkDataFile(path)
    assert.equal(checked.ok,false)
    assert.ok(checked.issues.some(issue=>issue.field==='schema_version'&&issue.reason==='数据库版本不符'))
    const db=openDb(path,{immutable:true}), output=path+'.zip'
    try {
      const result=await exportDataPackage({db,photoRoot:join(path,'unused'),dictionaryPath:new URL('../../docs/data/数据字典-v6.md',import.meta.url),appVersion:'test'},output)
      assert.equal(result.ok,false)
      assert.match(result.error!,/schema 版本不符/)
    }finally{db.close()}
    assert.deepEqual(readFileSync(path),before)
    assert.equal(existsSync(output),false)
  })
  test(`v${step.from}→v${step.to}：DDL 常量与新建库逐字一致，冻结旧库迁移结构等于目标结构`, () => {
    assert.ok(current.includes(step.ddl.trim()))
    const db=openDb(':memory:'), fresh=openDb(':memory:')
    try { db.exec(step.old); step.db(db); fresh.exec(step.next); assert.deepEqual(schema(db),schema(fresh)) }
    finally { db.close(); fresh.close() }
  })
  test(`v${step.from}→v${step.to}：旧列值和类型、行数不变，新表为空，备份只读且原版本，完整性和外键通过`, async () => {
    const {path,backup}=fixture(step.old)
    const result=await step.file(path,backup)
    assert.equal(result.schemaVersion,String(step.to))
    const db=openDb(path,{immutable:true}), old=openDb(backup,{immutable:true})
    try {
      assert.equal(version(db),String(step.to)); assert.equal(version(old),String(step.from))
      assert.throws(()=>old.run("UPDATE meta SET v='bad'"),/readonly/)
      assert.equal(old.get<{integrity_check:string}>('PRAGMA integrity_check')?.integrity_check,'ok')
      for (const {name} of old.all<{name:string}>("SELECT name FROM sqlite_master WHERE type='table'")) {
        const projection=old.all<{name:string}>(`PRAGMA table_info("${name}")`).flatMap(c=>[`typeof("${c.name}") AS "type_${c.name}"`,`"${c.name}"`]).join(',')
        const where=name==='meta'?" WHERE k <> 'schema_version'":''
        assert.deepEqual(db.all(`SELECT ${projection} FROM "${name}"${where} ORDER BY rowid`),old.all(`SELECT ${projection} FROM "${name}"${where} ORDER BY rowid`),name)
      }
      for (const name of step.tables) { assert.equal(db.all(`SELECT * FROM ${name}`).length,0); assert.ok(result.tables.some(t=>t.name===name&&t.before===null&&t.after===0)) }
      assert.equal(db.get<{integrity_check:string}>('PRAGMA integrity_check')?.integrity_check,'ok')
      assert.deepEqual(db.all('PRAGMA foreign_key_check'),[])
    } finally { db.close(); old.close() }
    for (const p of [path,backup]) for (const suffix of ['-wal','-shm','-journal']) assert.equal(existsSync(p+suffix),false)
  })
  test(`v${step.from}→v${step.to}：源版本不对、伴随文件、已存在备份均拒绝，字节不变且错误含备份路径`, async () => {
    for (const kind of ['version','-wal','-shm','-journal','backup']) {
      const {path,backup}=fixture(step.old)
      if (kind==='version') { const db=openDb(path); db.run("UPDATE meta SET v='99' WHERE k='schema_version'"); db.close() }
      if (kind.startsWith('-')) writeFileSync(path+kind,'现场')
      if (kind==='backup') writeFileSync(backup,'不得覆盖')
      const bytes=readFileSync(path)
      await assert.rejects(()=>step.file(path,backup),(error:Error)=>{assert.ok(error.message.includes(backup)); return true})
      assert.deepEqual(readFileSync(path),bytes)
      assert.equal(existsSync(backup),kind==='backup')
      if (kind==='backup') assert.equal(readFileSync(backup,'utf8'),'不得覆盖')
    }
  })
  for (const sabotage of ["UPDATE meta SET v='改' WHERE k='protocol_version'","UPDATE sqlite_sequence SET seq=CAST(seq AS REAL)","UPDATE items SET text='丢失'",'DELETE FROM timeline',"UPDATE edit_log SET new_value=CAST(new_value AS TEXT)",`INSERT INTO ${step.tables[0]} ${step.from===4?"(id,name,name_key,created_at_ms,updated_at_ms) VALUES ('p','工程','工程',1,1)":"VALUES ('"+'a'.repeat(64)+"','t',1,'name','{}',1)"}`]) {
    test(`v${step.from}→v${step.to}：对拍发现 ${sabotage} 时整体回滚，原库不变且备份保留`,async()=>{
      const {path,backup}=fixture(step.old), db=openDb(path)
      db.exec(`CREATE TRIGGER sabotage AFTER UPDATE OF v ON meta WHEN NEW.k='schema_version' AND NEW.v='${step.to}' BEGIN ${sabotage}; END`); db.close()
      await assert.rejects(()=>step.file(path,backup),(error:Error)=>{assert.match(error.message,/对拍/);assert.ok(error.message.includes(backup));return true})
      const after=openDb(path,{immutable:true}), before=openDb(backup,{immutable:true})
      try { assert.equal(version(after),String(step.from));assert.deepEqual(schema(after),schema(before));assert.deepEqual(after.all('SELECT * FROM items'),before.all('SELECT * FROM items'));assert.deepEqual(after.all('SELECT * FROM edit_log'),before.all('SELECT * FROM edit_log')) }
      finally {after.close();before.close()}
    })
  }
  test(`v${step.from}→v${step.to}：迁移中途抛错，DDL 和版本同事务回滚，备份保留且报告路径`, async () => {
    const {path,backup}=fixture(step.old)
    await assert.rejects(()=>migrateTablesFile(path,backup,{from:String(step.from),to:String(step.to),ddl:step.ddl+'\nSELECT * FROM injected_missing_table;',newTables:step.tables}), (error:Error)=>{assert.ok(error.message.includes(backup));return true})
    const db=openDb(path,{immutable:true})
    try { assert.equal(version(db),String(step.from));for(const name of step.tables) assert.equal(db.get("SELECT 1 FROM sqlite_master WHERE name=?",name),undefined) } finally {db.close()}
    assert.ok(existsSync(backup))
  })
  test(`v${step.from}→v${step.to}：CLI 成功报告备份和版本、退出 0，缺参数退出 2`,()=>{
    const {path,backup}=fixture(step.old), cli=new URL(`../migrate/v${step.from}-to-v${step.to}.ts`,import.meta.url)
    const run=spawnSync(process.execPath,[fileURLToPath(cli),path,backup],{encoding:'utf8',windowsHide:true})
    assert.equal(run.status,0,run.stderr);assert.ok(run.stdout.includes(backup));assert.match(run.stdout,new RegExp(`schema_version：${step.from} → ${step.to}`))
    assert.equal(spawnSync(process.execPath,[fileURLToPath(cli)],{windowsHide:true}).status,2)
  })
}

test('检查数据：v6 缺新表被报告，新增表外键损坏被定位',()=>{
  const {path}=fixture(current), db=openDb(path)
  try {
    db.exec('DROP TABLE request_keys')
    db.exec('PRAGMA foreign_keys=OFF')
    db.run("INSERT INTO item_projects VALUES ('task','missing',1)")
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    const result=checkDataFile(path)
    assert.equal(result.ok,false)
    assert.ok(result.issues.some(issue=>issue.table==='request_keys'&&issue.reason==='数据库缺少必需表'))
    assert.ok(result.issues.some(issue=>issue.table==='item_projects'&&issue.field==='project_id'&&issue.reason.includes('projects')))
  }finally{db.close()}
})
