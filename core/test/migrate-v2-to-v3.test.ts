import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openDb } from '../src/db.ts'
import { migrateV2Db, migrateV2File } from '../migrate/v2-to-v3.ts'
import { V2_SCHEMA, makeV1Db } from './v1-db.ts'
import { migrateV1ToV2 } from '../migrate/v1-to-v2.ts'
import { openAppDb } from '../src/open-app-db.ts'

const current = readFileSync(new URL('../schema/001-init.sql', import.meta.url),'utf8')
test('schema 2→3 保留全部旧列、时间线、发件箱及 meta；迁移有主张基线，不伪造正戳', () => {
  const db = openDb(':memory:'); db.exec(V2_SCHEMA)
  db.run(`INSERT INTO items(id,canonical_type,canonical_status,text,business_date,created_at_ms,updated_at_ms,status_updated_at_ms,domain,my_day_date)
    VALUES ('x','WORK_TASK','OPEN',?,'2026-10-01',1,2,3,'daily','2026-10-08')`, '保留\u0000全文')
  db.run("INSERT INTO sync_outbox(at_ms,event,item_id,payload) VALUES (1,'create','x','{}')")
  db.run("INSERT INTO timeline(item_id,at_ms,action,content,event_id) VALUES ('x',1,'note','旧时间线','old-event')")
  db.run("INSERT INTO edit_log(at_ms,source,item_id,field,op,old_value,new_value,batch_id) VALUES (1,'ui','x','text','set','原文','新文','old-batch')")
  db.run("INSERT INTO meta(k,v) VALUES ('user-setting','原样保留')")
  const audit=['timeline','edit_log'].map(t=>db.all(`SELECT * FROM ${t}`))
  const before = db.all<Record<string,unknown>>('SELECT * FROM items')[0]!
  const outbox = db.all('SELECT * FROM sync_outbox')
  migrateV2Db(db)
  const row = db.get<Record<string,unknown>>('SELECT * FROM items WHERE id=?','x')!
  for (const [k,v] of Object.entries(before)) assert.deepEqual(row[k],v,k)
  assert.deepEqual(db.all('SELECT id,at_ms,event,item_id,payload,delivered FROM sync_outbox'),outbox)
  assert.equal(row.domain_asserted,1); assert.equal(row.my_day_asserted,1)
  assert.equal(row.domain_updated_at_ms,0); assert.equal(row.my_day_updated_at_ms,0)
  const fresh = openDb(':memory:'); fresh.exec(current)
  assert.deepEqual(db.all('PRAGMA table_info(items)'),fresh.all('PRAGMA table_info(items)'))
  assert.deepEqual(db.all('PRAGMA foreign_key_check'),[])
  assert.deepEqual(['timeline','edit_log'].map(t=>db.all(`SELECT * FROM ${t}`)),audit)
  assert.equal(db.get<{v:string}>("SELECT v FROM meta WHERE k='user-setting'")?.v,'原样保留')
  fresh.close(); db.close()
})
test('任一迁移 DDL 失败回滚，原 schema 2 和数据不变', () => {
  const db=openDb(':memory:'); db.exec(V2_SCHEMA)
  const proxy={ ...db, exec(sql: string) { if(sql.includes('sync_v2_snapshots')) throw new Error('注入'); db.exec(sql) } }
  assert.throws(()=>migrateV2Db(proxy),/注入/)
  assert.equal(db.get<{v:string}>("SELECT v FROM meta WHERE k='schema_version'")?.v,'2')
  assert.equal(db.all('PRAGMA table_info(items)').length,32)
  db.close()
})
test('旧 schema 1 经两个独立迁移升级，备份可恢复，重启读取 schema 3', async () => {
  const dir=mkdtempSync(join(tmpdir(),'p4-v3-')), path=join(dir,'test.db'), backup=join(dir,'before-v3.db')
  makeV1Db(path)
  assert.equal((await migrateV1ToV2(path,{log:()=>{}})).outcome,'migrated')
  await migrateV2File(path,backup)
  const old=openDb(backup,{readonly:true})
  assert.equal(old.get<{v:string}>("SELECT v FROM meta WHERE k='schema_version'")?.v,'2')
  const {db}=openAppDb(path,current)
  assert.equal(db.get<{n:number}>('SELECT COUNT(*) AS n FROM items')?.n,6)
  for(const before of old.all<Record<string,unknown>>('SELECT * FROM items')) {
    const after=db.get<Record<string,unknown>>('SELECT * FROM items WHERE id=?',before.id as string)!
    for(const [key,value] of Object.entries(before)) assert.deepEqual(after[key],value,key)
  }
  assert.equal(db.get<{v:string}>("SELECT v FROM meta WHERE k='schema_version'")?.v,'3')
  old.close(); db.close()
})

test('无主张默认值省略；非法旧日期保留字面值并暂停，不生成清空或正版本',()=>{
  const db=openDb(':memory:');db.exec(V2_SCHEMA)
  for(const [id,domain,date] of [['default','work',null],['daily','daily','2026-10-08'],['invalid','work','2026-02-30']] as const)
    db.run("INSERT INTO items(id,canonical_type,canonical_status,text,business_date,created_at_ms,updated_at_ms,status_updated_at_ms,domain,my_day_date) VALUES (?,'WORK_TASK','OPEN','原值','2026-10-01',1,1,1,?,?)",id,domain,date)
  migrateV2Db(db)
  assert.deepEqual({...db.get('SELECT domain_asserted,my_day_asserted FROM items WHERE id=?','default') as object},{domain_asserted:0,my_day_asserted:0})
  assert.equal(db.get<{my_day_date:string}>('SELECT my_day_date FROM items WHERE id=?','invalid')?.my_day_date,'2026-02-30')
  assert.equal(db.get<{my_day_outbound_paused:number}>('SELECT my_day_outbound_paused FROM items WHERE id=?','invalid')?.my_day_outbound_paused,1)
  assert.equal(db.get<{reason:string}>('SELECT reason FROM sync_v2_rejections')?.reason,'INVALID_LEGACY_MY_DAY_DATE')
  assert.equal(db.all('SELECT * FROM sync_outbox').length,0)
  db.close()
})

test('拒绝版本不兼容的迁移文件时，源文件逐字不变且不建立备份',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'p4-v3-refuse-')),path=join(dir,'foreign.db'),backup=join(dir,'backup.db')
  const db=openDb(path);db.exec("CREATE TABLE meta(k TEXT PRIMARY KEY,v TEXT); INSERT INTO meta VALUES ('schema_version','99')");db.close()
  const bytes=readFileSync(path)
  await assert.rejects(()=>migrateV2File(path,backup),/schema 2/)
  assert.deepEqual(readFileSync(path),bytes)
  assert.throws(()=>readFileSync(backup),/ENOENT/)
})
