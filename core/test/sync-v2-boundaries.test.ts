import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeHarness, SeqIds, seqDeliveryId } from './helpers.ts'
import { ItemService } from '../src/service/items.ts'
import { ingestV2 } from '../src/sync/v2-ingest.ts'
import { buildDownlink } from '../src/sync/export.ts'
import { runSync } from '../src/sync/engine.ts'
import { readPendingDownlink } from '../src/sync/pending.ts'
import { canonical, ownCapabilities } from '../src/sync/v2-protocol.ts'
import { parseCapabilities } from '../src/sync/protocol.ts'
import { readSession, saveSession } from '../src/sync/v2-protocol.ts'
import { configureForceLegacy, visibleV2 } from '../src/sync/v2-storage.ts'
import { compatible, snapshot, v2Harness } from './v2-harness.ts'
import { saveLocalSnooze } from '../src/sync/local-actions.ts'

const now=1790812860000
const item=(id:string, extra:Record<string,unknown>={}) => ({ id, canonical_type:'WORK_TASK', canonical_status:'OPEN',
  business_date:'2026-10-01',text:'原事项',updated_at_ms:1000,status_updated_at_ms:1000,...extra })

test('S1-12 时钟倒退：每个新字段仅使用自己旧版本，不抬正文或另一字段',()=>{
  const h=makeHarness(),id=h.seed()
  h.db.run('UPDATE items SET domain_updated_at_ms=?,my_day_updated_at_ms=? WHERE id=?',now+20,now+40,id)
  h.clock.tick(-now)
  h.svc.setDomain(id,'daily')
  h.svc.setPlanDate(id,'2026-10-08')
  const row=h.svc.get(id)
  assert.equal(row.domainUpdatedAtMs,now+21);assert.equal(row.myDayUpdatedAtMs,now+41)
  assert.equal(row.updatedAtMs,1000);assert.equal(row.statusUpdatedAtMs,1000)
  h.db.run('UPDATE items SET my_day_updated_at_ms=? WHERE id=?',Number.MAX_SAFE_INTEGER,id)
  assert.throws(()=>h.svc.setPlanDate(id,null),/版本/)
  assert.equal(h.svc.get(id).myDayDate,'2026-10-08')
  assert.equal(h.db.all('SELECT * FROM sync_outbox').length,2)
  h.db.close()
})

test('新建给归属和初始空安排日正版本；延期、toggle、batch 都通过服务事务',()=>{
  const h=makeHarness()
  const {item:created}=h.svc.create({type:'WORK_TASK',text:'新建',dueAt:'2026-10-03',myDayDate:'2026-10-02'})
  assert.ok(created.domainUpdatedAtMs!>0);assert.ok(created.myDayUpdatedAtMs!>0)
  const empty=h.svc.create({type:'WORK_NOTE',text:'初始空'})
  assert.equal(empty.item.myDayAsserted,1);assert.ok(empty.item.myDayUpdatedAtMs!>0)
  assert.throws(() => h.svc.delay(created.id, { trigger: 'plan', toDue: '2026-10-10', planDate: '2026-10-08', reason: '等材料', note: '' } as unknown as Parameters<ItemService['delay']>[1]),
    (e: { code?: string }) => e.code === 'BAD_FIELD')
  h.svc.setPlanDate(created.id, '2026-10-08')
  h.svc.delay(created.id, { trigger: 'due', toDue: '2026-10-10', reason: '等材料', note: '' })
  assert.equal(h.svc.get(created.id).myDayDate, '2026-10-08')
  assert.equal(h.svc.get(created.id).dueAt, '2026-10-10')
  h.svc.toggleMyDay(created.id)
  assert.equal(h.svc.get(created.id).myDayDate,h.clock.today())
  const other=h.seed(), result=h.svc.batch([other,'不存在'],'myDay')
  assert.deepEqual(result.done,[other]);assert.equal(result.failed[0]?.id,'不存在')
  assert.ok(h.db.all<{event_id:string}>('SELECT event_id FROM sync_outbox').every(r=>r.event_id.startsWith('pce-')))
  h.db.close()
})

test('安排日和发起端联动提醒的任一出箱失败：业务、版本、审计、时间线全部回滚',()=>{
  const h=makeHarness(),id=h.seed({myDayDate:'2026-10-01'})
  h.db.run("UPDATE items SET remind_at='2026-10-01T01:00:00.000Z',remind_updated_at_ms=1000 WHERE id=?",id)
  const tables=['items','timeline','edit_log','sync_outbox']
  const before=canonical(tables.map(t=>h.db.all(`SELECT * FROM ${t}`)))
  const db={...h.db,run(sql:string,...args:Parameters<typeof h.db.run> extends [string,...infer P]?P:never){
    if(sql.startsWith('INSERT INTO sync_outbox')&&args[1]==='remind')throw new Error('提醒出箱失败')
    return h.db.run(sql,...args)
  }}
  const svc=new ItemService({db,clock:h.clock,ids:new SeqIds()})
  assert.throws(()=>svc.setPlanDate(id,'2026-10-08'),/提醒出箱失败/)
  assert.equal(canonical(tables.map(t=>h.db.all(`SELECT * FROM ${t}`))),before)
  h.db.close()
})

test('接收不再联动提醒；回送陈旧断言的胜者保留 sj 作者',()=>{
  const h=v2Harness(),id=h.seed({myDayDate:'2026-10-01'})
  h.db.run("UPDATE items SET domain='daily',domain_asserted=1,domain_updated_at_ms=2000,domain_updated_by='sj',my_day_asserted=1,my_day_updated_at_ms=1000,remind_at='2026-10-01T01:00:00.000Z' WHERE id=?",id)
  const stats=ingestV2({db:h.db,nowMs:()=>now,today:()=> '2026-10-01'},snapshot('echo','session-original',{items:[item(id,{
    domain:'work',domain_updated_at_ms:1500,domain_updated_by:'pc',my_day_date:'2026-10-08',my_day_updated_at_ms:3000,my_day_updated_by:'sj'})]}))
  assert.equal(stats.partial,true)
  assert.equal(h.svc.get(id).remindAt,'2026-10-01T01:00:00.000Z')
  h.db.run("UPDATE sync_outbox SET event_id='echo-event' WHERE item_id=?",id)
  const wire=buildDownlink({db:h.db,session:readSession(h.db),caps:parseCapabilities(ownCapabilities()),nowMs:()=>now}).envelope
  assert.equal(wire.events.find(e=>e.event==='domain')?.payload.domain_updated_by,'sj')
  assert.equal(wire.events.find(e=>e.event==='domain')?.payload.domain_updated_at_ms,2000)
  h.db.close()
})

test('旧时间字段在 v2 拆分幂等、陈旧、闭环/类型拒绝和版本碰撞；拒绝不阻止归属采用',()=>{
  for(const [status,type,value,version,outcome,reason] of [
    ['DONE','WORK_TASK','2026-10-03',1000,'IDEMPOTENT',undefined],
    ['DONE','WORK_TASK','2026-10-04',900,'STALE',undefined],
    ['DONE','WORK_TASK','2026-10-04',2000,'REJECTED','TARGET_CLOSED'],
    ['OPEN','WORK_NOTE','2026-10-04',2000,'REJECTED','TYPE_NOT_SCHEDULABLE'],
    ['OPEN','WORK_TASK','2026-10-04',1000,'REJECTED','VERSION_COLLISION'],
  ] as const) {
    const h=v2Harness(),id=h.seed({status,type,dueAt:'2026-10-03'})
    h.db.run('UPDATE items SET due_updated_at_ms=1000 WHERE id=?',id)
    const stats=ingestV2({db:h.db,nowMs:()=>now,today:()=> '2026-10-01'},snapshot('time','session-original',{items:[item(id,{
      canonical_type:type,canonical_status:status,due_at:value,due_updated_at_ms:version,
      domain:'daily',domain_updated_at_ms:2000,domain_updated_by:'sj'})]}))
    const r=(stats.receipt.results as any[])[0].field_results.find((f:any)=>f.field==='due_at')
    assert.equal(r.outcome,outcome);assert.equal(r.reason,reason)
    assert.equal(h.svc.get(id).dueAt,'2026-10-03');assert.equal(h.svc.get(id).domain,'daily')
    h.db.close()
  }
})

test('用户重编辑仅处理对应字段提示，原拒绝和冲突证据仍保存',()=>{
  const h=makeHarness(),id=h.seed()
  for(const field of ['domain','my_day_date']) {
    h.db.run('INSERT INTO sync_v2_rejections(identity,item_id,field,reason,evidence) VALUES (?,?,?,?,?)',field,id,field,'VERSION_COLLISION','{}')
    h.db.run('INSERT INTO sync_v2_conflicts(identity,item_id,field,evidence) VALUES (?,?,?,?)',field,id,field,'{}')
  }
  h.svc.setDomain(id,'daily')
  assert.deepEqual(visibleV2(h.db).rejections.map(r=>r.field),['my_day_date'])
  assert.deepEqual(visibleV2(h.db).conflicts.map(r=>r.field),['my_day_date'])
  assert.equal(h.db.all('SELECT * FROM sync_v2_rejections').length,2)
  h.db.close()
})

test('本机撤回特性暂停原批，兼容控制帧无 ACK；新会话允许对端有更多已实现能力',async()=>{
  const h=v2Harness();h.svc.create({type:'WORK_TASK',text:'暂停'});await h.run()
  const p=readPendingDownlink(h.db)!,caps={...ownCapabilities(),my_day_date_v1:false}
  const r=await runSync({db:h.db,dav:h.dav,protocolV2:true,localCapabilities:caps,nowMs:()=>now,today:()=> '2026-10-01',makeDeliveryId:seqDeliveryId()})
  assert.equal(r.downlink?.envelope.schema_version,'1.0');assert.deepEqual(r.downlink?.envelope.events,[])
  assert.equal(visibleV2(h.db).pausedCount,1);assert.equal(readPendingDownlink(h.db),null)
  assert.equal(h.db.get<{settled:number}>('SELECT settled FROM sync_v2_deliveries WHERE delivery_id=?',p.deliveryId)?.settled,0)
  saveSession(h.db,{state:'ACTIVE',offerId:'one-feature',offered:['domain_v1'],features:['domain_v1'],revoked:['session-original']})
  h.setRaw(snapshot('subset','one-feature',{features:['domain_v1']}))
  const next=await runSync({db:h.db,dav:h.dav,protocolV2:true,localCapabilities:caps,nowMs:()=>now,today:()=> '2026-10-01',makeDeliveryId:seqDeliveryId()})
  assert.notEqual(next.outcome,'FAILURE',next.errors.join(','))
  assert.equal(next.downlink?.envelope.capabilities.my_day_date_v1,false)
  h.db.close()
})

test('v2 dry-run 摄取但不铸 ID、不结算或变更 pending/outbox，也不 PUT',async()=>{
  const h=v2Harness(),id=h.seed()
  h.db.run("INSERT INTO sync_outbox(at_ms,event,item_id,payload) VALUES (1,'create',?,'{}')",id)
  const before=canonical(h.db.all('SELECT * FROM sync_outbox'))
  const r=await runSync({db:h.db,dav:{...h.dav,writable:false},protocolV2:true,nowMs:()=>now,today:()=> '2026-10-01',makeDeliveryId:seqDeliveryId()})
  assert.notEqual(r.outcome,'FAILURE',r.errors.join(','));assert.ok(r.downlink?.envelope.events.length)
  assert.equal(canonical(h.db.all('SELECT * FROM sync_outbox')),before);assert.equal(readPendingDownlink(h.db),null)
  assert.equal(h.puts.length,0);h.db.close()
})

test('S1-25 新双栈对旧手机保持 1.1，仍公布 OFFER，新字段保留且永不混入旧业务',async()=>{
  const h=v2Harness(false),id=h.seed();h.svc.setPlanDate(id,'2026-10-08');h.svc.setDomain(id,'daily')
  h.setRaw(compatible({capabilities:parseCapabilities(null)}))
  const r=await h.run()
  assert.equal(r.downlink?.envelope.schema_version,'1.0')
  assert.ok(r.downlink?.envelope.v2_offer)
  assert.equal(canonical(r.downlink?.envelope).includes('my_day_date"'),false)
  assert.equal(h.svc.get(id).myDayDate,'2026-10-08');assert.equal(h.svc.get(id).domain,'daily')
  assert.ok(h.db.all('SELECT * FROM sync_outbox WHERE delivered=0').length>=2)
  configureForceLegacy(h.db,true)
  assert.equal(readSession(h.db).state,'INACTIVE');h.db.close()
})

test('强制 1.1 暂停事件和值原样保留；跨快照重复永久拒绝只保留一条证据',async()=>{
  const h=v2Harness(),id=h.seed({type:'SITE_ISSUE',category:'安全'})
  for(const snapshotId of ['refused-one','refused-two']) {
    ingestV2({db:h.db,nowMs:()=>now,today:()=> '2026-10-01'},snapshot(snapshotId,'session-original',{items:[item(id,{
      canonical_type:'SITE_ISSUE',domain:'daily',domain_updated_at_ms:2000,domain_updated_by:'sj'})]}))
  }
  assert.equal(visibleV2(h.db).rejections.length,1)
  const task=h.svc.create({type:'WORK_TASK',text:'强制保留',myDayDate:'2026-10-08'}).item
  h.svc.setDomain(task.id,'daily');await h.run()
  const original=readPendingDownlink(h.db)!,values=canonical(h.db.all('SELECT * FROM items'))
  configureForceLegacy(h.db,true)
  assert.equal(visibleV2(h.db).pausedCount,1)
  assert.equal(visibleV2(h.db).paused[0]?.reason,'FORCED_LEGACY_1_1')
  assert.equal(canonical(h.db.all('SELECT * FROM items')),values)
  assert.deepEqual(JSON.parse(h.db.get<{pending:string}>('SELECT pending FROM sync_v2_paused')!.pending).envelope,original.envelope)
  h.db.close()
})

test('v2 发送标识必须 ASCII 且非空，坏存档不会被投递',()=>{
  const h=v2Harness();h.svc.create({type:'WORK_TASK',text:'合法本地数据'})
  const deps={db:h.db,session:readSession(h.db),caps:parseCapabilities(ownCapabilities()),nowMs:()=>now}
  assert.throws(()=>buildDownlink({...deps,deliveryId:'非ASCII'}),/ASCII/)
  h.db.run("UPDATE sync_outbox SET event_id='坏ID'")
  assert.throws(()=>buildDownlink(deps),/event_id 非法/)
  assert.equal(readPendingDownlink(h.db),null);h.db.close()
})

test('本机仓储重新读取通知时刻、版本、状态、类型、归档与删除：失效按钮不写任何表',()=>{
  const instant=1790825400000,occurrence={item_id:'old-notification',remind_at_ms:instant,remind_updated_at_ms:1000}
  for(const changed of ['instant','clear','version','closed','note','archived','deleted']) {
    const h=makeHarness(),id=h.seed({id:occurrence.item_id})
    h.db.run('UPDATE items SET remind_at=?,remind_updated_at_ms=1000 WHERE id=?',new Date(instant).toISOString(),id)
    if(changed==='instant')h.db.run('UPDATE items SET remind_at=? WHERE id=?',new Date(instant+3600000).toISOString(),id)
    if(changed==='clear')h.db.run('UPDATE items SET remind_at=NULL WHERE id=?',id)
    if(changed==='version')h.db.run('UPDATE items SET remind_updated_at_ms=1001 WHERE id=?',id)
    if(changed==='closed')h.db.run("UPDATE items SET canonical_status='DONE' WHERE id=?",id)
    if(changed==='note')h.db.run("UPDATE items SET canonical_type='WORK_NOTE' WHERE id=?",id)
    if(changed==='archived')h.db.run('UPDATE items SET archived=1 WHERE id=?',id)
    if(changed==='deleted')h.db.run('DELETE FROM items WHERE id=?',id)
    const before=canonical(['items','sync_outbox','sync_local_snooze'].map(t=>h.db.all(`SELECT * FROM ${t}`)))
    assert.deepEqual(saveLocalSnooze(h.db,occurrence,instant),{saved:false,message:'提醒已更新'},changed)
    assert.equal(canonical(['items','sync_outbox','sync_local_snooze'].map(t=>h.db.all(`SELECT * FROM ${t}`))),before)
    h.db.close()
  }
})
