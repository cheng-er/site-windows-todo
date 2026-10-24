import { migrateV4File } from '../migrate/v4-to-v5.ts'
import { migrateV5File } from '../migrate/v5-to-v6.ts'
import { testTempDir as mkdtempSync } from './temp-dir-node.ts'
import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openDb } from '../src/db.ts'
import { migrateV2Db, migrateV2File } from '../migrate/v2-to-v3.ts'
import { V2_SCHEMA, makeV1Db } from './v1-db.ts'
import { migrateV1ToV2 } from '../migrate/v1-to-v2.ts'
import { openAppDb } from '../src/open-app-db.ts'
import { migrateV3File } from '../migrate/v3-to-v4.ts'

// v2→v3 的产物对拍冻结的 v3；现行 001-init.sql 已是 v4（四象限手动紧急），由 migrate-v3-to-v4.test.ts 对拍。
const frozenV3 = readFileSync(new URL('../schema/003-frozen-v3.sql', import.meta.url),'utf8')
const current = readFileSync(new URL('../schema/001-init.sql', import.meta.url),'utf8')
const cli=fileURLToPath(new URL('../migrate/v2-to-v3.ts',import.meta.url))
const testDirectories = new Set<string>()
function testDirectory(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  testDirectories.add(dir)
  return dir
}
afterEach(() => {
  try {
    for (const dir of testDirectories) {
      if (dir.includes('p4-v3-race-')) assert.equal(existsSync(dir), false, '每次竞态尝试必须自行清理临时目录')
    }
  } finally {
    for (const dir of testDirectories) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
    testDirectories.clear()
  }
})
function oldFile() {
  const dir=testDirectory('p4-v3-rework-'),path=join(dir,'source.db'),backup=join(dir,'backup.db')
  const db=openDb(path);db.exec(V2_SCHEMA)
  db.run("INSERT INTO items(id,canonical_type,canonical_status,text,business_date,created_at_ms,updated_at_ms,status_updated_at_ms) VALUES ('old','WORK_TASK','OPEN',?,'2026-10-01',1,2,3)",'完整\u0000尾值')
  db.close();return {path,backup}
}
// 保留字符串字面值；忽略注释、词间空白、大小写和 SQLite ALTER 添加的标识符引号。
const normalize=(sql:string|null)=>sql?.match(/--[^\r\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:""|[^"])*"|\w+|[^\s;]/g)
    ?.filter(t=>!t.startsWith('--')&&!t.startsWith('/*')).map(t=>t.startsWith("'")?t:t.replace(/^"|"$/g,'').toLowerCase()).join(' ')
function schema(db:ReturnType<typeof openDb>) {
  return db.all<{type:string;name:string;tbl_name:string;sql:string|null}>("SELECT type,name,tbl_name,sql FROM sqlite_master ORDER BY type,name").map(r=>({...r,sql:normalize(r.sql)}))
}
test('M3 新建/迁移 schema 的所有表、CHECK 与索引 sqlite_master 等价，单边漂移会被拦截',()=>{
  const db=openDb(':memory:'),fresh=openDb(':memory:')
  try {
    db.exec(V2_SCHEMA);const oldNames=new Set(schema(db).map(r=>r.name));migrateV2Db(db);fresh.exec(frozenV3)
    const actual=schema(db),expected=schema(fresh)
    assert.deepEqual(actual,expected)
    assert.equal(actual.filter(r=>r.type==='table'&&!oldNames.has(r.name)).length,10)
    assert.ok(actual.some(r=>r.name==='idx_outbox_event_id'&&r.sql?.includes('unique')))
    for(const sql of [frozenV3.replace('domain_asserted IN (0,1)','domain_asserted IN (0,1,2)'),
      frozenV3.replace('CREATE UNIQUE INDEX idx_outbox_event_id','CREATE INDEX idx_outbox_event_id'),
      frozenV3.replace('snapshot_id TEXT PRIMARY KEY, content TEXT NOT NULL','snapshot_id TEXT PRIMARY KEY, content TEXT')]) {
      const drift=openDb(':memory:')
      try {drift.exec(sql);assert.notDeepEqual(schema(drift),actual,'约束/索引/新表定义任一单边改动必须被发现')}finally{drift.close()}
    }
  } finally {db.close();fresh.close()}
})
test('M1/L8 CLI 成功报告备份、所有表前后行数及新版本；退出码 0，备份逐值不变',()=>{
  const {path,backup}=oldFile(),r=spawnSync(process.execPath,[cli,path,backup],{encoding:'utf8'})
  assert.equal(r.status,0,r.stderr);assert.match(r.stdout,/备份/);assert.ok(r.stdout.includes(backup))
  assert.match(r.stdout,/items\s*[:：]\s*1\s*→\s*1/);assert.match(r.stdout,/sync_outbox/)
  assert.match(r.stdout,/timeline/);assert.match(r.stdout,/edit_log/);assert.match(r.stdout,/schema_version\s*[:：]\s*2\s*→\s*3/)
  const db=openDb(path,{readonly:true}),old=openDb(backup,{readonly:true})
  try {assert.deepEqual(Buffer.from(db.get<{bytes:Uint8Array}>('SELECT CAST(text AS BLOB) AS bytes FROM items')!.bytes),Buffer.from('完整\u0000尾值'));assert.equal(old.get<{v:string}>("SELECT v FROM meta WHERE k='schema_version'")?.v,'2')}
  finally{db.close();old.close()}
})
for(const sabotage of ["UPDATE items SET text='丢失'","UPDATE items SET text='完整'||char(0)||'另一个尾值'",'UPDATE items SET text=CAST(text AS BLOB)','DELETE FROM items']) test(`M1 正式文件迁移对拍发现${sabotage}时整体回滚，CLI 不报成功且备份可恢复`,()=>{
  const {path,backup}=oldFile(),db=openDb(path)
  db.exec(`CREATE TRIGGER sabotage AFTER UPDATE OF v ON meta WHEN NEW.k='schema_version' AND NEW.v='3' BEGIN ${sabotage}; END`);db.close()
  const r=spawnSync(process.execPath,[cli,path,backup],{encoding:'utf8'})
  assert.equal(r.status,1);assert.match(r.stderr,/对拍/);assert.ok(r.stderr.includes(backup));assert.doesNotMatch(r.stdout,/迁移成功/)
  const after=openDb(path,{readonly:true}),old=openDb(backup,{readonly:true})
  try {assert.equal(after.get<{v:string}>("SELECT v FROM meta WHERE k='schema_version'")?.v,'2');assert.equal(after.all('PRAGMA table_info(items)').length,32)
    assert.deepEqual(after.all('SELECT * FROM items'),old.all('SELECT * FROM items'))}
  finally{after.close();old.close()}
})
test('L8 迁后完整性检查故障发生在提交前，schema 与全部新增结构回滚',()=>{
  const db=openDb(':memory:');db.exec(V2_SCHEMA)
  const before=schema(db),proxy={...db,get<T>(sql:string,...params:Parameters<typeof db.run> extends [string,...infer P]?P:never):T|undefined {
    if(sql==='PRAGMA integrity_check'&&db.get<{v:string}>("SELECT v FROM meta WHERE k='schema_version'")?.v==='3')return {integrity_check:'注入完整性失败'} as T
    return db.get<T>(sql,...params)
  }}
  try {assert.throws(()=>migrateV2Db(proxy),/完整性/);assert.deepEqual(schema(db),before);assert.equal(db.get<{v:string}>("SELECT v FROM meta WHERE k='schema_version'")?.v,'2')}
  finally{db.close()}
})
for(const suffix of ['-wal','-shm','-journal'])test(`L8 伴随文件 ${suffix} 存在时 CLI 拒绝、源库字节不变、不建备份`,()=>{
  const {path,backup}=oldFile(),before=readFileSync(path);writeFileSync(path+suffix,'测试伴随文件')
  const r=spawnSync(process.execPath,[cli,path,backup],{encoding:'utf8'})
  assert.equal(r.status,1);assert.match(r.stderr,/未合并日志/);assert.deepEqual(readFileSync(path),before);assert.equal(existsSync(backup),false)
})
test('L8 CLI 用法退出码 2；备份路径存在拒绝并保留两文件原字节',()=>{
  assert.equal(spawnSync(process.execPath,[cli],{encoding:'utf8'}).status,2)
  const {path,backup}=oldFile();writeFileSync(backup,'不得覆盖');const before=readFileSync(path)
  const r=spawnSync(process.execPath,[cli,path,backup],{encoding:'utf8'})
  assert.equal(r.status,1);assert.match(r.stderr,/全新备份/);assert.deepEqual(readFileSync(path),before);assert.equal(readFileSync(backup,'utf8'),'不得覆盖')
})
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
  const fresh = openDb(':memory:'); fresh.exec(frozenV3)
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
test('旧 schema 1 经五个独立迁移升级，备份可恢复，重启读取 schema 6', async () => {
  const dir=testDirectory('p4-v3-'), path=join(dir,'test.db'), backup=join(dir,'before-v3.db')
  makeV1Db(path)
  assert.equal((await migrateV1ToV2(path,{log:()=>{}})).outcome,'migrated')
  await migrateV2File(path,backup)
  await migrateV3File(path,join(dir,'before-v4.db'))
  await migrateV4File(path,join(dir,'before-v5.db'))
  await migrateV5File(path,join(dir,'before-v6.db'))
  const old=openDb(backup,{readonly:true})
  assert.equal(old.get<{v:string}>("SELECT v FROM meta WHERE k='schema_version'")?.v,'2')
  const {db}=openAppDb(path,current)
  assert.equal(db.get<{n:number}>('SELECT COUNT(*) AS n FROM items')?.n,6)
  for(const before of old.all<Record<string,unknown>>('SELECT * FROM items')) {
    const after=db.get<Record<string,unknown>>('SELECT * FROM items WHERE id=?',before.id as string)!
    for(const [key,value] of Object.entries(before)) assert.deepEqual(after[key],value,key)
  }
  assert.equal(db.get<{v:string}>("SELECT v FROM meta WHERE k='schema_version'")?.v,'6')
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

test('迁移成功后，源库与备份旁都不留 -wal/-shm/-journal，备份仍是可用的 schema 2',async()=>{
  const {path,backup}=oldFile()
  await migrateV2File(path,backup)
  /* 先断言伴随文件，再开库验证——只读打开 WAL 库本身就会留下 -shm/-wal。 */
  for(const p of [path,backup]) for(const s of ['-wal','-shm','-journal'])
    assert.equal(existsSync(p+s),false,`${p}${s} 不应残留`)
  const old=openDb(backup,{readonly:true})
  try{assert.equal(old.get<{integrity_check:string}>('PRAGMA integrity_check')?.integrity_check,'ok')
    assert.equal(old.get<{v:string}>("SELECT v FROM meta WHERE k='schema_version'")?.v,'2')}
  finally{old.close()}
})
test('锁内完整性复查失败时拒绝迁移，原库不变且备份尚未建立', () => {
  const { path, backup } = oldFile()
  const before = readFileSync(path)
  // 故障仅注入真实 EXCLUSIVE 写事务中的检查；探针、备份与迁后检查仍用真实 SQLite。
  // 独立进程内替换适配层底层方法，避免影响同文件其他测试。
  const script = `
    const { DatabaseSync } = await import('node:sqlite')
    const { default: assert } = await import('node:assert/strict')
    const { existsSync } = await import('node:fs')
    const { migrateV2File } = await import(${JSON.stringify(new URL('../migrate/v2-to-v3.ts', import.meta.url).href)})
    const exec = DatabaseSync.prototype.exec, prepare = DatabaseSync.prototype.prepare
    const exclusive = new WeakSet(), transaction = new WeakSet(), checked = new WeakSet()
    let injected = 0
    DatabaseSync.prototype.exec = function(sql) {
      const result = exec.call(this, sql)
      if (sql === 'PRAGMA locking_mode=EXCLUSIVE') exclusive.add(this)
      if (sql === 'BEGIN IMMEDIATE' && !checked.has(this)) transaction.add(this)
      if (sql === 'COMMIT' || sql === 'ROLLBACK') { transaction.delete(this); checked.add(this) }
      return result
    }
    DatabaseSync.prototype.prepare = function(sql) {
      if (sql === 'PRAGMA integrity_check' && exclusive.has(this) && transaction.has(this)) {
        return { get() { injected++; return { integrity_check: '锁内故障' } } }
      }
      return prepare.call(this, sql)
    }
    const [path, backup] = process.argv.slice(1)
    await assert.rejects(() => migrateV2File(path, backup), /源库完整性检查失败/)
    assert.equal(injected, 1)
    assert.equal(existsSync(backup), false)
  `
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script, path, backup], { encoding: 'utf8', timeout: 10000 })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(readFileSync(path), before)
  assert.equal(existsSync(backup), false)
})
/* r1-M1：复现终验报告的竞态——迁移探针期间，另一个进程提交事务后**正常退出但没能
 * checkpoint**（老实现里探针持 SHARED 锁挡住了它），已提交的帧留在 -wal。
 * 修前：probe.close() 后的 removeCompanions 把这份 -wal 删掉 → 数据丢。
 * 修后：immutable 探针不持锁不建文件；写方的帧由读写连接打开时自动恢复进主库。
 *
 * 时序：写方预加载 SQLite 后发 ready，收到 go 才打开源库，避免进程启动吃掉窗口。
 * 64MB pad 拉长真实 integrity_check；延迟按实测探针耗时计算，不靠 300MB 大库。
 * 判定：sentinel 证明写方已提交；用 immutable 连接读主库镜像（不读 -wal），
 * 能看到 marker 说明帧被迁移并进主库；sentinel 在而 marker/-wal 一起没了 = 被删。 */
test('竞态：探针期间另一进程提交后退出，已提交数据不随 -wal 丢失', async (t) => {
  const WRITER = `const{DatabaseSync}=require('node:sqlite'),{writeFileSync}=require('node:fs')
const[p,delay,wrote]=process.argv.slice(1)
process.stdin.resume();process.stdout.write('ready');process.stdin.once('data',()=>{setTimeout(()=>{try{
  const db=new DatabaseSync(p)
  try{db.exec('PRAGMA wal_autocheckpoint=0');db.exec("INSERT INTO meta(k,v) VALUES('race_marker','kept')")}
  finally{db.close()}
  writeFileSync(wrote,'ok');process.exit(0)
}catch(e){console.error(e);process.exit(1)}},Number(delay))})`
  let attempts = 0
  let lastFailure = ''
  for (; attempts < 6; attempts++) {
    const dir = testDirectory('p4-v3-race-')
    const path = join(dir, 'source.db'), backup = join(dir, 'backup.db'), wrote = path + '.wrote'
    let writer: ReturnType<typeof spawn> | undefined
    let writerDone: Promise<{ code: number | null; error?: Error }> | undefined
    try {
      const db = openDb(path)
      try {
        db.exec(V2_SCHEMA)
        db.exec('CREATE TABLE pad(v BLOB); INSERT INTO pad VALUES(zeroblob(64000000))')
      } finally { db.close() }
      const probe = openDb(path, { immutable: true })
      const t0 = performance.now()
      try { probe.get('PRAGMA integrity_check') } finally { probe.close() }
      const probeMs = performance.now() - t0
      const delay = Math.max(1, Math.floor(probeMs * 0.1))
      writer = spawn(process.execPath, ['-e', WRITER, path, String(delay), wrote], { stdio: ['pipe', 'pipe', 'pipe'] })
      writerDone = new Promise(resolve => {
        let spawnError: Error | undefined
        writer!.once('error', error => { spawnError = error })
        writer!.once('close', code => resolve({ code, error: spawnError }))
      })
      let writerError = ''
      writer.stderr!.on('data', data => { writerError += data.toString() })
      await once(writer.stdout!, 'data', { signal: AbortSignal.timeout(5000) })
      writer.stdin!.end('go\n')
      let migrationError: unknown
      try { await migrateV2File(path, backup) } catch (error) { migrationError = error }
      const result = await writerDone
      if (result.error) throw result.error
      if (migrationError || result.code !== 0) {
        lastFailure = String(migrationError ?? writerError)
        if (!/locked|busy/i.test(lastFailure)) throw new Error(lastFailure)
        continue // 只重试已知的持锁时序冲突；其他异常不能被藏掉。
      }
      assert.equal(existsSync(wrote), true, '写方必须提交并正常 close 后发完成标记')
      const walGone = !existsSync(path + '-wal')
      const im = openDb(path, { immutable: true })
      let marker: string | undefined
      try { marker = im.get<{ v: string }>("SELECT v FROM meta WHERE k='race_marker'")?.v } finally { im.close() }
      if (marker === 'kept') {
        for (const s of ['-wal', '-shm', '-journal']) {
          assert.equal(existsSync(path + s), false, `${path}${s} 不应残留`)
          assert.equal(existsSync(backup + s), false, `${backup}${s} 不应残留`)
        }
        const old = openDb(backup, { immutable: true })
        let backupMarker: string | undefined
        try { backupMarker = old.get<{ v: string }>("SELECT v FROM meta WHERE k='race_marker'")?.v } finally { old.close() }
        if (backupMarker !== 'kept') {
          lastFailure = '写方落在迁移结束后，提交未进入备份'
          continue
        }
        t.diagnostic(`attempt=${attempts + 1}, pad=64000000, probeMs=${probeMs.toFixed(2)}, delay=${delay}`)
        return
      }
      assert.ok(!walGone, `写方已提交的 -wal 帧在迁移后凭空消失（第 ${attempts + 1} 次尝试）`)
      lastFailure = '写方落在迁移关闭之后，WAL 帧仍保留'
    } finally {
      // Windows 必须先等子进程退出及 stdio 关闭，再删自己创建的目录；占用冲突由 rmSync 重试。
      try {
        if (writer && writer.exitCode === null && writer.signalCode === null) writer.kill()
        if (writerDone) await writerDone
      } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }) }
    }
  }
  assert.fail(`写方 ${attempts} 次尝试都没落进探针窗口：${lastFailure}`)
})

test('版本不符被拒时，源库旁也不留伴随文件，备份不建立',async()=>{
  const dir=testDirectory('p4-v3-refside-'),path=join(dir,'foreign.db'),backup=join(dir,'backup.db')
  const db=openDb(path);db.exec("CREATE TABLE meta(k TEXT PRIMARY KEY,v TEXT); INSERT INTO meta VALUES ('schema_version','99')");db.close()
  await assert.rejects(()=>migrateV2File(path,backup),/schema 2/)
  for(const s of ['-wal','-shm','-journal']) assert.equal(existsSync(path+s),false,`${path}${s} 不应残留`)
  assert.equal(existsSync(backup),false)
})
test('拒绝版本不兼容的迁移文件时，源文件逐字不变且不建立备份',async()=>{
  const dir=testDirectory('p4-v3-refuse-'),path=join(dir,'foreign.db'),backup=join(dir,'backup.db')
  const db=openDb(path);db.exec("CREATE TABLE meta(k TEXT PRIMARY KEY,v TEXT); INSERT INTO meta VALUES ('schema_version','99')");db.close()
  const bytes=readFileSync(path)
  await assert.rejects(()=>migrateV2File(path,backup),/schema 2/)
  assert.deepEqual(readFileSync(path),bytes)
  assert.throws(()=>readFileSync(backup),/ENOENT/)
})
