import { testTempDir as mkdtempSync } from './temp-dir-node.ts'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync,readFileSync,rmSync} from 'node:fs'
import {join,relative,sep} from 'node:path'
import {openAppDb} from '../src/open-app-db.ts'
import {morningDue} from '../src/reminders.ts'
import {todayKey} from '../src/domain/date.ts'
import * as seed from '../../build/capture-p2e-seed.mjs'
import {tmpdir} from 'node:os'
const scratchRoot=mkdtempSync(join(tmpdir(),'shanji-capture-seed-'))
const root=join(scratchRoot,'agent-tmp','p2e')
mkdirSync(root,{recursive:true})
const schema=readFileSync(new URL('../schema/001-init.sql',import.meta.url),'utf8')
for(const [at,day] of [
 ['2026-10-05T02:46:02.424Z','2026-10-05'],
 ['2026-12-31T16:00:00.000Z','2027-01-01'],
 ['2026-02-28T15:59:59.999Z','2026-02-28'],
 ['2026-02-28T16:00:00.000Z','2026-03-01'],
] as const)test(`E-r6-R5I1 seed预置并读回+08业务日 ${at}`,async t=>{
 const dir=mkdtempSync(join(root,'seed-')),userData=join(dir,'user-data'),plan={dir,userData,dbPath:join(userData,'data.db')},now=Date.parse(at)
 t.after(()=>{const r=relative(root,dir);assert.ok(r&&!r.startsWith(`..${sep}`)&&r!=='..');rmSync(dir,{recursive:true,force:true})})
 t.mock.method(Date,'now',()=>now)
 const back=await seed.seedIsolatedDb(plan,43210)
 const {db}=openAppDb(plan.dbPath,schema)
 try{
  assert.equal(todayKey(now),day)
  assert.equal(db.get<{v:string}>('SELECT v FROM meta WHERE k = ?','reminder_morning_last')?.v,day)
  assert.equal(morningDue(db,now),false)
  assert.deepEqual(back.reminders,{businessDay:day,morningLast:day,morningDue:false})
  assert.deepEqual(back.capture,{text:seed.SEED_CAPTURE_TEXT})
  assert.equal(back.itemCount,0)
  assert.equal(await seed.readIsolatedItemCount(plan),0)
  assert.equal(db.get<{v:string}>('SELECT v FROM meta WHERE k = ?','capture_state')?.v,seed.seedCaptureState())
  assert.equal(db.get<{n:number}>('SELECT count(*) AS n FROM items')?.n,0)
 }finally{db.close()}
})
test('E-r7 seedCaptureState 与产品暂存格式一致且拒绝空串',()=>{
 assert.equal(typeof seed.seedCaptureState,'function')
 assert.equal(typeof seed.readSeedCapture,'function')
 const raw=seed.seedCaptureState()
 const parsed=JSON.parse(raw)
 assert.equal(parsed.v,1)
 assert.equal(parsed.text,'测试原话 r7')
 assert.equal(parsed.phase,'input')
 assert.deepEqual(parsed.rows,[])
 assert.equal(parsed.type,'WORK_TASK')
 assert.equal(parsed.typeManual,false)
 assert.equal(parsed.side,'work')
 assert.equal(parsed.sideManual,false)
 assert.equal(parsed.rowsFor,'')
 assert.equal(parsed.batchId,'')
 assert.deepEqual(seed.readSeedCapture(raw),{text:'测试原话 r7'})
 assert.equal(seed.readSeedCapture(JSON.stringify({v:1,text:''})),null)
 assert.equal(seed.readSeedCapture(''),null)
 assert.equal(seed.readSeedCapture('{'),null)
 assert.equal(seed.SEED_CAPTURE_TEXT,'测试原话 r7')
})
test('E-r6-R5I1 跨业务日启动必须拒绝旧seed并重建隔离计划',()=>{
 assert.equal(typeof seed.assertSeedBusinessDay,'function')
 const result={reminders:{businessDay:'2026-12-31',morningLast:'2026-12-31',morningDue:false}}
 assert.doesNotThrow(()=>seed.assertSeedBusinessDay(result,Date.parse('2026-12-31T15:59:59.999Z')))
 assert.throws(()=>seed.assertSeedBusinessDay(result,Date.parse('2026-12-31T16:00:00.000Z')),/跨业务日.*重新生成隔离计划/)
 assert.throws(()=>seed.assertSeedBusinessDay({...result,reminders:{...result.reminders,morningDue:true}},Date.parse('2026-12-31T15:59:59.999Z')),/预置/)
})
