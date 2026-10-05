import { makeHarness, seqDeliveryId } from './helpers.ts'
import { ownCapabilities, saveSession, type Session } from '../src/sync/v2-protocol.ts'
import { runSync } from '../src/sync/engine.ts'
import type { WebdavClient } from '../src/sync/webdav.ts'

export function v2Harness(active=true) {
  const h=makeHarness()
  const session:Session={state:'ACTIVE',offerId:'session-original',offered:['domain_v1','my_day_date_v1'],features:['domain_v1','my_day_date_v1'],revoked:[]}
  if(active)saveSession(h.db,session)
  let raw:string|null=active?JSON.stringify(snapshot('snapshot-original',session.offerId!)):null
  const puts:string[]=[]
  let getError:Error|null=null,putError:Error|null=null
  const dav:WebdavClient={writable:true,where:'内存假远端',get:async()=>{if(getError)throw getError;return raw},
    put:async(_name,body)=>{if(putError)throw putError;puts.push(body)}}
  const ids=seqDeliveryId('anonymous')
  const run=()=>runSync({db:h.db,dav,protocolV2:true,nowMs:()=>1790812860000,today:()=> '2026-10-01',makeDeliveryId:ids})
  return {...h,session,dav,puts,run,setRaw:(v:unknown)=>{raw=typeof v==='string'?v:JSON.stringify(v)},
    failGet:(v:Error|null)=>{getError=v},failPut:(v:Error|null)=>{putError=v}}
}
export function snapshot(id:string,sessionId='session-original',extra:Record<string,unknown>={}) {
  return {schema_version:'2.0',protocol_version:'2.0',capabilities:ownCapabilities(),generated_at:'2026-10-01T00:01:00.000Z',
    sync_session_id:sessionId,features:['domain_v1','my_day_date_v1'],snapshot_id:id,items:[],recent_closed:[],tombstones:[],...extra}
}
export function compatible(extra:Record<string,unknown>={}) {
  return {schema_version:'1.0',protocol_version:'1.1',capabilities:ownCapabilities(),generated_at:'2026-10-01T00:01:00.000Z',items:[],recent_closed:[],...extra}
}
