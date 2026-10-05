import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { makeHarness, seqDeliveryId } from './helpers.ts'
import { openDb } from '../src/db.ts'
import { V2_SCHEMA } from './v1-db.ts'
import { migrateV2Db } from '../migrate/v2-to-v3.ts'
import { ingestUplink } from '../src/sync/ingest.ts'
import { ingestV2, checkSnapshot } from '../src/sync/v2-ingest.ts'
import { runSync } from '../src/sync/engine.ts'
import { buildDownlink } from '../src/sync/export.ts'
import { readPendingDownlink, writePendingDownlink, type PendingDownlink } from '../src/sync/pending.ts'
import { canonical, inactive, ownCapabilities, parseV2Uplink, readSession, saveSession, type Session } from '../src/sync/v2-protocol.ts'
import { projectPaused, resumePaused, revokeSession, settleReceipt, storeV2Pending, visibleV2 } from '../src/sync/v2-storage.ts'
import { notificationActionDecision, saveLocalSnooze } from '../src/sync/local-actions.ts'
import { rowToItem, FIELD_TO_COLUMN, toSqlValue, type ItemRow } from '../src/service/mapper.ts'
import { setPlanDate } from '../src/domain/item.ts'

const fixture = (path: string) => JSON.parse(readFileSync(new URL('./fixtures/contract-v2/'+path,import.meta.url),'utf8'))
const spec=fixture('场景断言.json')
const NOW=1790812860000, FEATURES=['domain_v1','my_day_date_v1'] as Session['features']
type H=ReturnType<typeof makeHarness>
function records(h:H) { return h.db.all<Record<string,unknown>>('SELECT * FROM items ORDER BY id') }
function outbox(h:H) { return h.db.all('SELECT * FROM sync_outbox ORDER BY id') }
function seedRecord(h:H, record:Record<string,unknown>) {
  const id=String(record.id)
  h.seed({id,type:String(record.canonical_type??'WORK_TASK'),status:String(record.canonical_status??'OPEN'),category:record.category as string??null})
  const value={...record}; delete value.id
  delete value.deleted; delete value.remind_at_ms
  const columns=new Set(h.db.all<{name:string}>('PRAGMA table_info(items)').map(x=>x.name))
  for(const [key,v] of Object.entries(value)) if(columns.has(key)) h.db.run(`UPDATE items SET ${key}=? WHERE id=?`,v as string|number|null,id)
  if ('domain_updated_at_ms' in record || record.domain==='daily') h.db.run('UPDATE items SET domain_asserted=1 WHERE id=?',id)
  if ('my_day_updated_at_ms' in record || record.my_day_date) h.db.run('UPDATE items SET my_day_asserted=1 WHERE id=?',id)
}
function installPending(h:H,wire:PendingDownlink['envelope']) {
  const rowIds=wire.events.map((event,index)=>Number(h.db.run('INSERT INTO sync_outbox(at_ms,event,item_id,payload,event_id) VALUES (?,?,?,?,?)',
    NOW+index,event.event,event.item_id,JSON.stringify(event.payload),event.event_id??null).lastInsertRowid))
  const pending:PendingDownlink={version:wire.schema_version==='2.0'?2:1,deliveryId:wire.delivery_id,rowIds,envelope:wire,
    createdAtMs:NOW,successfulPuts:0,lastPutAtMs:0}
  if(pending.version===2) storeV2Pending(h.db,pending); else writePendingDownlink(h.db,pending)
  return pending
}
function setup(h:H,pre:Record<string,any>) {
  for(const record of pre.records??[]) seedRecord(h,record)
  const session:Session=pre.session?{state:pre.session.state,offerId:pre.session.sync_session_id,
    offered:FEATURES,features:pre.session.features,revoked:[]}:pre.offer_id||pre.v2_state?{state:pre.v2_state??'OFFER_SAVED',
    offerId:pre.offer_id??'p4-session-golden',offered:pre.offered_features??FEATURES,features:[],revoked:pre.revoked_offer_ids??[]}:inactive()
  saveSession(h.db,session)
  if(pre.pending) installPending(h,pre.pending)
  if(pre.pending_delivery_id) installPending(h,{schema_version:'2.0',protocol_version:'2.0',capabilities:ownCapabilities(),
    generated_at:'x',sync_session_id:session.offerId!,features:session.features,delivery_id:pre.pending_delivery_id,
    events:[{event_id:'another-event',event:'domain',item_id:'another',payload:{domain:'daily',domain_updated_at_ms:NOW,domain_updated_by:'pc'}}]})
  if(pre.paused_delivery) {installPending(h,pre.paused_delivery);revokeSession(h.db,'fixture');saveSession(h.db,session)}
  for(const receipt of pre.settled_receipts??[]) {
    h.db.run('INSERT INTO sync_v2_deliveries(delivery_id,session_id,content,receipt,settled) VALUES (?,?,?,?,1)',receipt.delivery_id,receipt.sync_session_id,'[]',JSON.stringify(receipt))
    for(const r of receipt.results) if(r.outcome==='REJECTED') h.db.run('INSERT INTO sync_v2_rejections(identity,item_id,field,reason,evidence) VALUES (?,?,?,?,?)','event:'+r.event_id,r.item_id,r.event,r.reason,JSON.stringify(r))
  }
  if(pre.stored_snapshot) ingestV2({db:h.db,nowMs:()=>NOW,today:()=> '2026-10-01'},pre.stored_snapshot)
}
function subset(actual:unknown,expected:unknown,label:string) {
  if(Array.isArray(expected)) {assert.ok(Array.isArray(actual),label);assert.equal(actual.length,expected.length,label);expected.forEach((x,i)=>subset(actual[i],x,label+'.'+i));return}
  if(expected!==null&&typeof expected==='object') {assert.ok(actual!==null&&typeof actual==='object',label);for(const [k,v]of Object.entries(expected))subset((actual as Record<string,unknown>)[k],v,label+'.'+k);return}
  assert.deepEqual(actual,expected,label)
}

for(const c of spec.cases) {
  const pc=c.reader.includes('电脑')||c.reader.includes('两端')
  test(`金标 ${c.id} · ${c.reader}`,{skip:pc?false:'手机端读取、Room/通知行为由手机 P4-2/P4-3 实施；本仓不含手机运行时'},async(t)=>{
    if(c.expected_file) assert.deepEqual(fixture(c.expected_file),c.expected,'配对期望不能漂移')
    const input=fixture(c.input),pre=c.precondition??{},h=makeHarness()
    try {
      if(c.id==='S1-14-非法旧安排日迁移') {
        const db=openDb(':memory:');db.exec(V2_SCHEMA)
        const rec=pre.records[0];db.run(`INSERT INTO items(id,canonical_type,canonical_status,business_date,created_at_ms,updated_at_ms,status_updated_at_ms,my_day_date) VALUES (?,'WORK_TASK','OPEN','2026-10-01',1,1,1,?)`,rec.id,rec.myDayDate)
        migrateV2Db(db)
        const row=db.get<any>('SELECT * FROM items WHERE id=?',rec.id)!,r=db.get<any>('SELECT * FROM sync_v2_rejections')!
        subset({stored_legacy_value:row.my_day_date,migration_diagnostics:[{item_id:r.item_id,field:r.field,original_value:JSON.parse(r.evidence).original_value,reason:r.reason}],
          my_day_outbound_paused:row.my_day_outbound_paused===1,new_positive_version_created:row.my_day_updated_at_ms>0,
          replacement_with_today:row.my_day_date==='2026-10-01',correction_visible:visibleV2(db).rejections.length>0},c.expected,c.id)
        db.close();return
      }
      setup(h,pre)
      const before=records(h),boxBefore=outbox(h),pendingBefore=readPendingDownlink(h.db),sessionBefore=readSession(h.db)
      const rejectBefore=visibleV2(h.db).rejections.length,auditBefore=h.db.all('SELECT * FROM sync_v2_conflicts').length
      if(input.kind==='local_action' && ['snooze','notification_actions'].includes(input.action.op)) {
        const record=pre.records[0],occurrence=input.action.notification_occurrence
        const decision=notificationActionDecision(record,occurrence)
        // 先验证纯动作策略的失效输入，再验证合法动作在真实仓储只写本机子任务。
        if(decision.valid) assert.equal(saveLocalSnooze(h.db,occurrence,input.action.click_at_ms).saved,true)
        else assert.equal(notificationActionDecision(record,occurrence).valid,false)
        const snooze=h.db.get<any>('SELECT * FROM sync_local_snooze')
        const actual={records:pre.records,snoozed_until:snooze?.snoozed_until,snooze_occurrence:snooze?{item_id:snooze.item_id,remind_at_ms:snooze.occurrence_ms}:undefined,
          snooze_created:!!snooze,shared_field_writes:records(h).filter((r,i)=>canonical(r)!==canonical(before[i])).length,
          shared_version_increments:records(h).filter((r,i)=>r.my_day_updated_at_ms!==before[i]?.my_day_updated_at_ms||r.domain_updated_at_ms!==before[i]?.domain_updated_at_ms).length,
          new_outbox_events:outbox(h).slice(boxBefore.length),shared_snapshot_dirty:outbox(h).length!==boxBefore.length,
          upload_requested:outbox(h).length!==boxBefore.length,other_device_occurrence_unchanged:!h.db.get('SELECT * FROM sync_outbox'),
          message:decision.message,both_buttons_disabled:!decision.valid}
        assert.deepEqual(records(h),before);subset(actual,c.expected,c.id);return
      }
      if(input.kind==='local_action' && input.action.op==='set_plan_date') {
        const id=input.action.item_id,row=h.db.get<ItemRow>('SELECT * FROM items WHERE id=?',id)!
        const change=setPlanDate(rowToItem(row),input.action.value,{nowMs:input.action.now_ms,today:'2026-10-01',writer:'sj'})
        h.db.tx(()=>{for(const [k,v]of Object.entries(change.patch))h.db.run(`UPDATE items SET ${FIELD_TO_COLUMN[k]}=? WHERE id=?`,toSqlValue(k,v),id)})
        const after=h.db.get<any>('SELECT * FROM items WHERE id=?',id)!
        subset({records:[{...after,remind_at_ms:Date.parse(after.remind_at)}],remind_recalculation_calls:change.outbox.filter(x=>x.event==='remind').length,
          independent_versions_written:change.outbox.map(x=>x.event).toSorted(),due_unchanged:after.due_at===row.due_at&&after.due_updated_at_ms===row.due_updated_at_ms,
          shared_changes_one_transaction:change.patch.myDayUpdatedAtMs===change.patch.remindUpdatedAtMs},c.expected,c.id);return
      }
      if(input.kind==='local_action' && ['project_paused_delivery_to_1_1','resume_paused_delivery'].includes(input.action.op)) {
        const restored=input.action.op==='resume_paused_delivery'
        const p=restored?resumePaused(h.db,readSession(h.db),input.action.new_delivery_id,NOW):projectPaused(h.db,input.action.new_delivery_id,NOW)
        const original=JSON.parse(h.db.get<any>('SELECT pending FROM sync_v2_paused')!.pending) as PendingDownlink
        const mapping=h.db.get<any>('SELECT mapping FROM sync_v2_projection')
        const ledger=h.db.all<any>('SELECT * FROM sync_v2_events')
        const senderExpected={...c.expected}
        if (Object.hasOwn(senderExpected,'receiver_replay_uses_ledger')) {
          await t.test('receiver_replay_uses_ledger 手机接收侧 Room 账本命中', {skip:'电脑只保留稳定 event_id/content；手机 P4-2 负责验证接收侧账本重放'},()=>{})
          delete senderExpected.receiver_replay_uses_ledger
          assert.ok(original.envelope.events.every(e=>ledger.some(x=>x.event_id===e.event_id&&x.content===canonical(e))), '电脑原事件身份和内容必须仍在持久账本')
        }
        subset({original_paused_delivery:original.envelope,projected_downlink:!restored?p?.envelope:undefined,next_downlink:restored?p?.envelope:undefined,
          source_event_mapping:mapping?JSON.parse(mapping.mapping):undefined,paused_new_field_event_ids:original.envelope.events.filter(e=>['domain','my_day'].includes(e.event)).map(e=>e.event_id),
          source_v2_outbox_settled:original.rowIds.some(id=>h.db.get<any>('SELECT delivered FROM sync_outbox WHERE id=?',id)?.delivered===1),
          original_event_ids_preserved:canonical(p?.envelope.events.map(e=>e.event_id))===canonical(original.envelope.events.map(e=>e.event_id)),
          original_payloads_unchanged:canonical(p?.envelope.events)===canonical(original.envelope.events)},senderExpected,c.id);return
      }
      if(input.kind==='local_action' && input.action.op==='build_downlink') {
        for(const event of input.action.outbox_events) {
          if(!h.db.get('SELECT id FROM items WHERE id=?',event.item_id))h.seed({id:event.item_id,type:event.event==='create'?'WORK_NOTE':'WORK_TASK'})
          if(event.event==='domain')h.db.run("UPDATE items SET domain='daily',domain_asserted=1,domain_updated_at_ms=? WHERE id=?",event.version,event.item_id)
          if(event.event==='my_day')h.db.run("UPDATE items SET my_day_date='2026-10-08',my_day_asserted=1,my_day_updated_at_ms=? WHERE id=?",event.version,event.item_id)
          h.db.run('INSERT INTO sync_outbox(at_ms,event,item_id,payload,event_id) VALUES (?,?,?,?,?)',event.version??NOW,event.event,event.item_id,JSON.stringify(event.event==='delete'?{deleted_at_ms:NOW}:{}),'e-'+seqDeliveryId()()+h.db.all('SELECT id FROM sync_outbox').length)
        }
        const wire=buildDownlink({db:h.db,nowMs:()=>NOW,caps:parseV2Uplink({...fixture('上行-04-v2新字段.json'),items:[]},readSession(h.db)).caps,session:readSession(h.db)}).envelope
        const groups=[['create'],['promote'],['domain','my_day','due','remind'],['close','status'],['delete']].map(g=>wire.events.filter(e=>g.includes(e.event)).map(e=>e.event))
        const order=wire.events.map(e => [['create'],['promote'],['domain','my_day','due','remind'],['close','status'],['delete']].findIndex(g => g.includes(e.event)))
        assert.deepEqual(order,order.toSorted((a,b)=>a-b),'所有事件必须按组顺序实际出现在信封内')
        // 契约仅规定组间顺序，组内顺序不作额外约束。
        groups[2]=groups[2]!.toSorted((a,b)=>['domain','my_day','due','remind'].indexOf(a)-['domain','my_day','due','remind'].indexOf(b))
        subset({ordered_event_groups:groups,independent_slots:Object.fromEntries(['domain','my_day','due','remind'].map(e=>[e,wire.events.filter(x=>x.event===e).length])),
          domain_winning_version:wire.events.find(e=>e.event==='domain')?.payload.domain_updated_at_ms,promote_target_id:wire.events.find(e=>e.event==='promote')?.item_id,
          delete_last:wire.events.at(-1)?.event==='delete'},c.expected,c.id);return
      }
      let report:any,stats:any,settled:any,wire:any,reason:string|undefined
      const legacy=c.reader==='旧电脑-1.1'
      const control=input.schema_version==='1.0' && c.reader==='新电脑-v2' || input.kind==='local_action' || legacy&&input.schema_version==='1.0'
      if(control) {
        const writes:any[]=[]
        report=await runSync({db:h.db,protocolV2:!legacy,dav:{writable:true,where:'内存假远端',get:async()=>input.kind==='local_action'?null:JSON.stringify(input),put:async(_name,body)=>{writes.push(JSON.parse(body))}},
          nowMs:()=>NOW,today:()=> '2026-10-01',makeDeliveryId:seqDeliveryId('new-offer')})
        wire=writes.at(-1)??report.downlink?.envelope
        stats=report.ingest
      } else try {
        if(c.reader==='旧电脑-1.1'||input.schema_version==='1.0') stats=ingestUplink({db:h.db,nowMs:()=>NOW,today:()=> '2026-10-01'},input)
        else {parseV2Uplink(input,readSession(h.db));checkSnapshot(h.db,input);stats=ingestV2({db:h.db,nowMs:()=>NOW,today:()=> '2026-10-01'},input);settled=settleReceipt(h.db,input,readPendingDownlink(h.db))}
      } catch(e:any) {reason=e.code??e.message}
      const state=readSession(h.db),after=records(h),visibility=visibleV2(h.db),entries=stats?.receipt?.results??[]
      const fields=entries.flatMap((r:any)=>r.field_results??[]),conflicts=h.db.all<any>('SELECT * FROM sync_v2_conflicts')
      const dbReceipt=h.db.get<any>('SELECT receipt FROM sync_v2_snapshots WHERE snapshot_id=?',input.snapshot_id??'none')?.receipt
      const settledReceipt=settled?.settled?h.db.get<{receipt:string}>('SELECT receipt FROM sync_v2_deliveries WHERE delivery_id=? AND settled=1',pendingBefore?.deliveryId??'none'):undefined
      const settledResults=settledReceipt?JSON.parse(settledReceipt.receipt).results:[]
      const paused=h.db.get<any>('SELECT pending FROM sync_v2_paused')
      const actual:any={outcome:reason?'FAILURE':report?.outcome??(stats?.partial||stats?.malformed.length||settled?.rejected||settled?.reason?'PARTIAL':'SUCCESS'),
        records:after.map(r=>({...r,remind_at_ms:r.remind_at?Date.parse(String(r.remind_at)):null})),inserted_ids:after.filter(r=>!before.some(b=>b.id===r.id)).map(r=>r.id),protocol_used:wire?.protocol_version,
        reason:reason??settled?.reason??stats?.malformed[0]?.reason??fields.find((f:any)=>f.reason)?.reason??(conflicts.length?JSON.parse(conflicts[0].evidence).reason:undefined)
          ??report?.errors.find((e:string)=>e.startsWith('STALE_V2_ACCEPT')||e.startsWith('LEGACY_PENDING_NOT_SETTLED')),
        new_field_writes:after.filter(r=>{const original=before.find(b=>b.id===r.id);return original&&(r.domain!==original.domain||r.my_day_date!==original.my_day_date)}).length,
        business_writes:after.filter((r,i)=>canonical(r)!==canonical(before[i])).length,
        duplicate_audit_writes:conflicts.length-auditBefore,field_outcomes:Object.fromEntries(fields.map((f:any)=>[f.field,f.outcome])),
        resolved_conflicts:conflicts.length,echo_events:h.db.all<any>("SELECT event FROM sync_outbox WHERE event IN ('domain','my_day') ORDER BY id").map(x=>x.event),
        migration_backup:conflicts.length?{my_day_date:JSON.parse(conflicts.find(x=>x.field==='my_day_date')?.evidence??'{}').local?.value}:undefined,
        malformed_count:stats?.malformed.length??report?.ingest?.malformed.length??0,uplink_receipt_outcomes:entries.map((r:any)=>r.outcome),uplink_receipt_outcome:entries[0]?.outcome,
        uplink_receipt_required:!!dbReceipt,v2_state:state.state,offer_id:state.offerId,sync_session_id:wire?.sync_session_id,
        session_equals_accepted_offer_id:wire?.sync_session_id===pre.offer_id,next_downlink_schema:wire?.schema_version,next_downlink:wire,
        activation:['ACTIVE_WAIT_UPLINK','ACTIVE'].includes(state.state),new_offer_required:!!state.offerId&&!state.revoked.includes(state.offerId),reuse_revoked_id:state.revoked.includes(state.offerId!),
        pending:readPendingDownlink(h.db),pending_retained:!!readPendingDownlink(h.db),new_pending_retained:readPendingDownlink(h.db)?.deliveryId===pre.pending_delivery_id,
        pending_unchanged:canonical(readPendingDownlink(h.db)?.envelope)===canonical(pendingBefore?.envelope),outbox_unchanged:canonical(outbox(h))===canonical(boxBefore),
        outbox_writes:outbox(h).filter((r,i)=>canonical(r)!==canonical(boxBefore[i])).length,
        settled_delivery_id:settled?.settled?pendingBefore?.deliveryId:report?.acknowledgedDeliveryId,settled_delivery_ids:settled?.settled?[pendingBefore?.deliveryId]:[],
        business_success_count:settledResults.filter((r:any)=>r.outcome!=='REJECTED').length,
        rejected_event_ids:visibility.rejections.filter(r=>r.evidence.includes('event_id')).map(r=>JSON.parse(r.evidence).event.event_id),
        new_rejection_records:visibility.rejections.length-rejectBefore,old_rejected_visible:visibility.rejections.length>0,rejected_visible:visibility.rejections.length>0,
        v2_pending_paused:!!paused,paused_delivery:paused?JSON.parse(paused.pending).envelope:undefined,
        new_fields_preserved:pre.records?.every((b:any)=>{const current=after.find(r=>r.id===b.id);return current?.domain===b.domain&&current?.my_day_date===b.my_day_date})??true,
        no_v2_outbox_settlement:boxBefore.every((b:any)=>h.db.get<any>('SELECT delivered FROM sync_outbox WHERE id=?',b.id)?.delivered===b.delivered),
        records_unchanged:canonical(after)===canonical(before),session_unchanged:canonical(state)===canonical(sessionBefore),acked_delivery_id:report?.acknowledgedDeliveryId??null,
        resend_original_uplink_receipt:!!dbReceipt&&canonical(JSON.parse(dbReceipt))===canonical(stats?.receipt),ack_processed_despite_snapshot_cache:!!settled?.settled,
        settled_outcomes:settledResults.map((r:any)=>r.outcome),
        remind_at:after[0]?.remind_at,due_at:after[0]?.due_at,my_day_date:after[0]?.my_day_date,
        status_authority:after.find(r=>r.id===input.recent_closed?.[0]?.id)?.canonical_status==='DONE'?'recent_closed':undefined,
        resolved_conflicts_visible:visibility.conflicts.length>0,offer_persisted:state.state==='OFFER_SAVED',offer_added_to_replay:!!wire?.v2_offer,
        empty_offer_put:wire?.events?.length===0&&!!wire?.v2_offer}
      const expected={...c.expected}
      if(Object.hasOwn(expected,'notification_calls')) {
        await t.test('notification_calls 本机通知运行时', {skip:'P4-3 负责真实通知调度计数；P4-2 只校验共享提醒值落库，核心摄取测试没有通知运行时'},()=>{})
        delete expected.notification_calls
      }
      subset(actual,expected,c.id)
    } finally {h.db.close()}
  })
}
