import type { SyncDeps, SyncReport } from './engine.ts'
import { runLegacySync, notifyIngestCommitted, DOWNLINK_FILE, UPLINK_FILE } from './engine.ts'
import { buildDownlink, countWaitingOutbox, type DownlinkEnvelope, type ExportResult } from './export.ts'
import { readPendingDownlink, writePendingDownlink, type PendingDownlink } from './pending.ts'
import { EnvelopeError, parseCapabilities, parseUplink } from './protocol.ts'
import { ingestUplink } from './ingest.ts'
import { checkSnapshot, ingestV2 } from './v2-ingest.ts'
import { basicV2, enabledFeatures, forceLegacy, identifier, object, ownCapabilities, parseV2Uplink,
  readSession, same, saveSession, type Session } from './v2-protocol.ts'
import { projectPaused, resumePaused, revokeSession, settleReceipt, storeV2Pending, visibleV2 } from './v2-storage.ts'

export async function runV2Sync(deps: SyncDeps): Promise<SyncReport> {
  const start = deps.nowMs(), dryRun = !deps.dav.writable
  const report: SyncReport = { outcome: 'SUCCESS', dryRun, peer: parseCapabilities(null), ingest: null, uplink: null,
    downlink: null, pushed: false, acknowledgedDeliveryId: null, pendingDeliveryId: null, pendingAgeMs: 0, pendingPuts: 0,
    backlogCount: 0, backlogTrusted: true, errors: [], startedMs: start, endedMs: start }
  const finish = (): SyncReport => {
    Object.assign(report, visibleV2(deps.db))
    const p = readPendingDownlink(deps.db)
    report.pendingDeliveryId = p?.deliveryId ?? null
    report.pendingAgeMs = p ? Math.max(0,deps.nowMs()-p.createdAtMs) : 0
    report.pendingPuts = p?.successfulPuts ?? 0
    const session=readSession(deps.db)
    try {
      Object.assign(report,countWaitingOutbox({db:deps.db,caps:session.state==='ACTIVE'?parseCapabilities(ownCapabilities()):report.peer,
        session:!forceLegacy(deps.db)&&session.state==='ACTIVE'?session:undefined,pendingRowIds:p?.rowIds??[]}))
    } catch(e) {
      report.backlogTrusted=false;report.gatedCount=undefined
      console.warn('积压/门控条数暂时算不准：',e instanceof Error?e.message:String(e))
    }
    report.endedMs = deps.nowMs()
    return report
  }
  const partial = (reason: string): void => { report.outcome = 'PARTIAL'; report.errors.push(reason) }
  const put = async (envelope: DownlinkEnvelope, pending: PendingDownlink | null = null): Promise<void> => {
    report.downlink ??= { envelope, rowIds: pending?.rowIds ?? [], mergedRowIds: [], gated: [], errors: [] }
    if (dryRun) return
    await deps.dav.put(DOWNLINK_FILE, JSON.stringify(envelope, null, 1))
    report.pushed = true
    if (pending) {
      deps.db.tx(() => writePendingDownlink(deps.db, { ...pending, successfulPuts: pending.successfulPuts+1, lastPutAtMs: deps.nowMs() }))
      partial(`下行已 PUT，等待手机 durable ACK（${pending.deliveryId}）`)
    }
  }
  try {
    const text = await deps.dav.get(UPLINK_FILE)
    let session = readSession(deps.db), pending = readPendingDownlink(deps.db)
    const forced = forceLegacy(deps.db)
    const configuredCaps = deps.localCapabilities ?? ownCapabilities(forced)
    const localCaps = { ...configuredCaps, item_pool_v2: !forced && configuredCaps.item_pool_v2 === true }
    const localFeatures = enabledFeatures(localCaps)
    const localChanged = session.state !== 'INACTIVE' && (!basicV2(localCaps) || !same(session.offered,localFeatures))
    let raw: unknown = null
    if (text !== null) {
      try { raw = JSON.parse(text) } catch { throw new EnvelopeError('BAD_JSON','上行不是合法 JSON，保留原会话和批次') }
      // 对端能力撤回须先完成信封预检；本机显式撤回只发送退闸通知，不处理旧会话。
      if (!object(raw)) throw new EnvelopeError('BAD_ENVELOPE','上行不是对象')
      if (raw.schema_version === '2.0') {
        // 本机主动撤回先发兼容通知；旧会话已被设置开关撤销，不能用它阻挡退闸。
        // 此路径不摄取旧业务、快照或 ACK。其它路径仍须整份预检后才能撤销会话。
        if (!forced && !localChanged) {
          parseV2Uplink(raw, session)
          checkSnapshot(deps.db, raw)
        }
      } else parseUplink(raw)
    }
    if (forced || localChanged) {
      if (!dryRun) session = revokeSession(deps.db, forced ? 'FORCED_LEGACY_1_1' : 'LOCAL_CAPABILITY_CHANGED')
      else session = { ...session, state: 'INACTIVE', offerId: null }
      if (object(raw) && raw.schema_version === '2.0') {
        // 本机能力变动只能用兼容控制帧重新协商，不摄取旧会话或携带它的 ACK。
        // 已有 1.1 pending 时原样重投，它本身也是兼容退闸通知，不能被空控制帧覆盖。
        pending=readPendingDownlink(deps.db)
        if (pending?.version===1) await put(pending.envelope,pending)
        else await put({ schema_version:'1.0', protocol_version:'1.1', capabilities:localCaps,
          generated_at:new Date(deps.nowMs()).toISOString(), events:[] })
        return finish()
      }
    }
    pending = readPendingDownlink(deps.db)
    if (object(raw) && raw.schema_version === '2.0') {
      const env = parseV2Uplink(raw, session)
      report.peer = env.caps; report.uplink = raw
      const ingest = ingestV2({ db: deps.db, nowMs: deps.nowMs, today: deps.today }, raw, session)
      notifyIngestCommitted(deps)
      report.ingest = ingest
      if (ingest.partial) partial(ingest.retryable ? 'RETRYABLE_ERROR' : '上行有条目未采用或两端同时改过')
      report.errors.push(...ingest.retryErrors.map(e => `${e.id}：${e.reason}`))
      if (ingest.retryable && !ingest.inserted && !ingest.updated && !ingest.tombstoned) report.outcome = 'FAILURE'
      // 业务摄取失败时不结算附带 ACK；已提交兄弟通过账本在下轮恢复。
      if (!ingest.retryable && !dryRun) {
        const settled = settleReceipt(deps.db, raw, pending)
        if (settled.reason) partial(settled.reason)
        if (settled.rejected) partial('这条没采用，拒绝/冲突已保存')
        if (settled.settled) { report.acknowledgedDeliveryId = pending!.deliveryId; pending = null }
      }
      session = { ...session, state: 'ACTIVE' }
      if (!dryRun) deps.db.tx(() => saveSession(deps.db, session))
      if (pending) await put(pending.envelope, pending)
      else {
        if (!dryRun) pending = resumePaused(deps.db, session, deps.makeDeliveryId(), deps.nowMs())
        if (pending) await put(pending.envelope, pending)
        else {
          // 首次激活将有主张的迁移基线排出；按字段去重，保留其原作者。
          if (!dryRun) deps.db.tx(() => {
            for (const row of deps.db.all<{ id: string; domain_asserted: number; my_day_asserted: number }>('SELECT id,domain_asserted,my_day_asserted FROM items WHERE archived=0')) {
              for (const [event, asserted] of [['domain',row.domain_asserted],['my_day',row.my_day_asserted]] as const) {
                if (!asserted || deps.db.get('SELECT id FROM sync_outbox WHERE item_id=? AND event=?',row.id,event)) continue
                deps.db.run('INSERT INTO sync_outbox(at_ms,event,item_id,payload) VALUES (?,?,?,?)', deps.nowMs(),event,row.id,'{}')
              }
            }
            for (const row of deps.db.all<{ id: number }>('SELECT id FROM sync_outbox WHERE delivered=0 AND event_id IS NULL')) {
              const id = 'pce-' + deps.makeDeliveryId()
              if (!identifier(id)) throw new Error('BAD_EVENT_ID')
              deps.db.run('UPDATE sync_outbox SET event_id=? WHERE id=?',id,row.id)
            }
          })
          const downlink = buildDownlink({ db: deps.db, nowMs: deps.nowMs, caps: report.peer, session, localCapabilities:localCaps, preview:dryRun,
            deliveryId: dryRun ? undefined : deps.makeDeliveryId() })
          downlink.envelope.uplink_receipt = ingest.receipt
          report.downlink = downlink
          if (downlink.errors.length || downlink.gated.length) partial([...downlink.errors,...downlink.gated.map(g => g.why)].join('；'))
          if (downlink.envelope.events.length && !dryRun) {
            pending = makePending(downlink, deps.nowMs())
            deps.db.tx(() => {
              for (const id of downlink.mergedRowIds) deps.db.run('UPDATE sync_outbox SET delivered=1 WHERE id=?',id)
              storeV2Pending(deps.db,pending!)
            })
          }
          await put(downlink.envelope,pending)
        }
      }
      return finish()
    }

    let staleAccept = false, accepted = false, mayOffer = !forced && basicV2(localCaps)
    if (object(raw)) {
      report.peer = parseCapabilities(raw.capabilities)
      const accept = raw.v2_accept
      if (object(accept) && identifier(accept.offer_id) && session.revoked.includes(accept.offer_id)) {
        staleAccept = true; partial('STALE_V2_ACCEPT')
      } else if (object(accept) && accept.offer_id === session.offerId && basicV2(raw.capabilities) && mayOffer
        && same(accept.features, session.offered.filter(f => enabledFeatures(raw.capabilities).includes(f)))
        && same(session.offered,localFeatures)) {
        session = { ...session, state: ['ACTIVE','ACTIVE_WAIT_UPLINK'].includes(session.state) ? session.state : 'ACCEPT_SAVED', features: accept.features as Session['features'] }
        if (!dryRun) deps.db.tx(() => saveSession(deps.db,session))
        accepted = true
      } else if (['ACTIVE','ACTIVE_WAIT_UPLINK','ACCEPT_SAVED'].includes(session.state)) {
        if (!dryRun) session = revokeSession(deps.db,'PEER_CAPABILITY_WITHDRAWN')
        else session = { ...session, state: 'INACTIVE', offerId: null }
        pending = readPendingDownlink(deps.db)
        // 兼容回退帧本轮先刷新 1.1；新的 OFFER 下一轮再产生。
        mayOffer = false
      }
    }
    if (mayOffer && session.state === 'INACTIVE') {
      const id = deps.makeDeliveryId()
      if (!identifier(id) || session.revoked.includes(id)) throw new Error('OFFER_ID_REUSED')
      session = { ...session, state: 'OFFER_SAVED', offerId: id, offered: localFeatures, features: [] }
      if (!dryRun) deps.db.tx(() => saveSession(deps.db,session))
    }
    if (!pending && !dryRun && (forced || session.state === 'INACTIVE')) pending = projectPaused(deps.db,deps.makeDeliveryId(),deps.nowMs())
    if (pending?.version === 2) {
      // 迟到的兼容 ACCEPT 不撤销当前会话；其中的裸旧 ACK 也永远不能结算 v2。
      if (object(raw)) {
        report.uplink = raw
        report.ingest = ingestUplink({db:deps.db,nowMs:deps.nowMs,today:deps.today},raw)
        notifyIngestCommitted(deps)
        if (report.ingest.malformed.length) partial('兼容上行有畸形条目')
        if (raw.acked_delivery_id !== undefined) partial('ACK_GENERATION_MISMATCH')
      }
      await put(pending.envelope,pending)
      return finish()
    }
    if (object(raw) && accepted && session.state === 'ACTIVE' && !pending) {
      // 对端又发兼容 ACCEPT 时重发激活控制，等它恢复 v2 上行；不倒写新的 1.1 业务批。
      report.uplink=raw
      report.ingest=ingestUplink({db:deps.db,nowMs:deps.nowMs,today:deps.today},raw)
      notifyIngestCommitted(deps)
      if (report.ingest.malformed.length) partial('兼容上行有畸形条目')
      session={...session,state:'ACTIVE_WAIT_UPLINK'}
      if (!dryRun) deps.db.tx(()=>saveSession(deps.db,session))
      await put({schema_version:'2.0',protocol_version:'2.0',capabilities:localCaps,generated_at:new Date(deps.nowMs()).toISOString(),
        sync_session_id:session.offerId!,features:session.features,events:[]})
      return finish()
    }
    if (object(raw)) {
      // 兼容业务与旧 ACK 使用原引擎，不改已跑通的 1.1 判据。
      const legacy = await runLegacySync({ ...deps, protocolV2: false,
        dav: { ...deps.dav, get: async () => text, put: async (name,body) => {
          const wire = JSON.parse(body) as DownlinkEnvelope
          // 未结清重投必须逐字业务不变，也不附 OFFER。
          await deps.dav.put(name,body)
          report.downlink = { envelope: wire, rowIds: [], mergedRowIds: [], gated: [], errors: [] }
        } } })
      report.peer=legacy.peer; report.ingest=legacy.ingest; report.uplink=legacy.uplink
      report.pushed=legacy.pushed; report.acknowledgedDeliveryId=legacy.acknowledgedDeliveryId
      report.downlink=legacy.downlink
      if (legacy.outcome !== 'SUCCESS') report.outcome=legacy.outcome
      report.errors.push(...legacy.errors)
      pending=readPendingDownlink(deps.db)
      if (legacy.outcome === 'FAILURE') return finish()
    }
    if (pending) {
      if (accepted || (pending.version === 1 && session.state === 'OFFER_SAVED')) partial('LEGACY_PENDING_NOT_SETTLED')
      if (!object(raw)) await put(pending.envelope,pending)
      return finish()
    }
    if (accepted && !staleAccept && session.state !== 'ACTIVE') {
      session = { ...session, state:'ACTIVE_WAIT_UPLINK' }
      if (!dryRun) deps.db.tx(() => saveSession(deps.db,session))
    }
    const active = ['ACTIVE_WAIT_UPLINK','ACTIVE'].includes(session.state)
    const envelope: DownlinkEnvelope = { schema_version: active ? '2.0' : '1.0', protocol_version: active ? '2.0' : '1.1',
      capabilities: { ...localCaps, item_pool_v2: !forced && localCaps.item_pool_v2 === true },
      generated_at: new Date(deps.nowMs()).toISOString(), events: [],
      ...(active ? { sync_session_id: session.offerId!, features: session.features } : {}),
      ...(session.state === 'OFFER_SAVED' ? { v2_offer: { offer_id: session.offerId!, features: session.offered } } : {}) }
    // 本轮已有 1.1 业务 PUT 且已无 pending（只有 dry-run 会发生）时不覆盖；真实控制帧无 outbox 改动。
    report.downlink = { envelope,rowIds:[],mergedRowIds:[],gated:[],errors:[] }
    await put(envelope)
    return finish()
  } catch (e) {
    report.outcome='FAILURE'
    report.errors.push(e instanceof EnvelopeError ? `${e.code}：${e.message}` : e instanceof Error ? e.message : String(e))
    try { return finish() } catch { report.backlogTrusted=false;report.endedMs=deps.nowMs();return report }
  }
}
function makePending(result: ExportResult, nowMs: number): PendingDownlink {
  return { version:2,deliveryId:result.envelope.delivery_id!,rowIds:result.rowIds,
    envelope:result.envelope as PendingDownlink['envelope'],createdAtMs:nowMs,successfulPuts:0,lastPutAtMs:0 }
}
