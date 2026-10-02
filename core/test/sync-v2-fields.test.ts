import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeHarness } from './helpers.ts'
import { buildDownlink, countWaitingOutbox } from '../src/sync/export.ts'
import { canonical, type Session } from '../src/sync/v2-protocol.ts'
import { ingestUplink } from '../src/sync/ingest.ts'
import { parseCapabilities } from '../src/sync/protocol.ts'

const caps = parseCapabilities({ canonical_three_types: true, canonical_three_statuses: true,
  field_presence: true, tombstones: true, downlink_ack_v1: true })

test('1.1 安排日不下发，新字段事件保留待同步', () => {
  const h = makeHarness()
  const { item } = h.svc.create({ type: 'WORK_TASK', text: '安排', myDayDate: '2026-10-08' })
  h.svc.setPlanDate(item.id, '2026-10-09')
  const { envelope } = buildDownlink({ db: h.db, nowMs: h.clock.nowMs.bind(h.clock), caps })
  assert.equal(JSON.stringify(envelope).includes('my_day'), false)
  h.db.close()
})

test('1.1 安排日不上行：缺失、赋值、清空都不覆盖本地安排日', () => {
  const h = makeHarness()
  const id = h.seed({ myDayDate: '2026-10-08' })
  for (const extra of [{}, { my_day_date: '2026-10-09' }, { my_day_date: null }]) {
    ingestUplink({ db: h.db, nowMs: () => 2000, today: () => '2026-10-02' }, {
      schema_version: '1.0', items: [{ id, canonical_type: 'WORK_TASK', canonical_status: 'OPEN',
        business_date: '2026-10-02', text: '来自手机', updated_at_ms: 2000, ...extra }], recent_closed: [],
    })
    assert.equal(h.svc.get(id).myDayDate, '2026-10-08')
  }
  h.db.close()
})

test('v2 领域独立铸戳，不改正文版本，两个独立事件同事务入箱', () => {
  const h = makeHarness()
  const id = h.seed()
  h.svc.setDomain(id, 'daily')
  h.svc.setPlanDate(id, '2026-10-08')
  const item = h.svc.get(id)
  assert.equal(item.updatedAtMs, 1000)
  assert.equal(item.domainUpdatedBy, 'pc')
  assert.equal(item.myDayUpdatedBy, 'pc')
  assert.deepEqual(h.db.all<{ event: string }>('SELECT event FROM sync_outbox ORDER BY id').map(x => x.event), ['domain', 'my_day'])
  h.db.close()
})

test('M2 特性缺位、旧日期、暂停原行与旧能力门控单独计数；失效 pending 不报可信零',()=>{
  const h=makeHarness()
  try {
    const id=h.seed()
    const events=['create','domain','my_day','status','promote','delete','due','my_day']
    const ids=events.map(event=>Number(h.db.run('INSERT INTO sync_outbox(at_ms,event,item_id,payload) VALUES (1,?,?,?)',event,id,'{}').lastInsertRowid))
    h.db.run('INSERT INTO sync_v2_hold(row_id) VALUES (?)',ids[6]!)
    h.db.run('UPDATE items SET my_day_outbound_paused=1 WHERE id=?',id)
    const session:Session={state:'ACTIVE',offerId:'test',offered:['domain_v1','my_day_date_v1'],features:['my_day_date_v1'],revoked:[]}
    const before=canonical(h.db.all('SELECT * FROM sync_outbox'))
    assert.deepEqual(countWaitingOutbox({db:h.db,caps:parseCapabilities(null),session,pendingRowIds:[ids[0]!]}),{backlogCount:0,gatedCount:7,backlogTrusted:true})
    h.db.run('UPDATE items SET my_day_outbound_paused=0 WHERE id=?',id)
    assert.deepEqual(countWaitingOutbox({db:h.db,caps,session:{...session,features:session.offered},pendingRowIds:[ids[0]!]}),{backlogCount:6,gatedCount:1,backlogTrusted:true})
    assert.equal(countWaitingOutbox({db:h.db,caps,session,pendingRowIds:[9999]}).backlogTrusted,false)
    assert.equal(canonical(h.db.all('SELECT * FROM sync_outbox')),before)
  } finally {h.db.close()}
})
