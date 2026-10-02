import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeHarness } from './helpers.ts'
import { ingestUplink } from '../src/sync/ingest.ts'

const note = (id: string, businessDay: string, instant: string) => ({
  id, canonical_type: 'WORK_NOTE', canonical_status: 'OPEN', text: id,
  business_date: businessDay, created_by: 'sj', created_at_ms: Date.parse(instant),
  updated_at_ms: Date.parse(instant), status_updated_at_ms: Date.parse(instant),
})
const envelope = (entries: unknown[]) => ({
  schema_version: '1.0', protocol_version: '1.1', generated_at: '2026-10-02T12:00:00+08:00',
  capabilities: { canonical_three_types: true, canonical_three_statuses: true, field_presence: true, tombstones: true },
  items: entries, recent_closed: [], tombstones: [],
})

test('1.1 手机记录：上海 23:59/00:01 的业务日原样摄取，不按电脑时区重算', () => {
  const h = makeHarness()
  try {
    const result = ingestUplink({ db: h.db, nowMs: () => Date.parse('2026-10-02T12:00:00+08:00'), today: () => '2026-10-02' }, envelope([
      note('before', '2026-10-01', '2026-10-01T23:59:00+08:00'),
      note('after', '2026-10-02', '2026-10-02T00:01:00+08:00'),
    ]))
    assert.equal(result.inserted, 2)
    assert.deepEqual(result.malformed, [])
    for (const [id, date] of [['before', '2026-10-01'], ['after', '2026-10-02']]) {
      const entry = h.svc.get(id)!
      assert.equal(entry.type, 'WORK_NOTE')
      assert.equal(entry.createdBy, 'sj')
      assert.equal(entry.businessDate, date)
      assert.equal(entry.myDayDate, undefined)
    }
  } finally { h.db.close() }
})

test('1.1 手机补记：业务日可早于创建日，摄取与 mapper 保留原业务日', () => {
  const h = makeHarness()
  try {
    ingestUplink({ db: h.db, nowMs: () => Date.parse('2026-10-02T12:00:00+08:00'), today: () => '2026-10-02' }, envelope([
      note('backdated', '2026-10-01', '2026-10-02T09:00:00+08:00'),
    ]))
    const entry = h.svc.get('backdated')!
    assert.equal(entry.businessDate, '2026-10-01')
    assert.equal(entry.createdAtMs, Date.parse('2026-10-02T09:00:00+08:00'))
  } finally { h.db.close() }
})

test('1.1 手机记录：空或缺失 business_date 被明确拒收，不会成为业务日为空的可见条目', () => {
  const h = makeHarness()
  try {
    const missing: Record<string, unknown> = note('missing', '2026-10-02', '2026-10-02T00:01:00+08:00')
    delete missing.business_date
    const result = ingestUplink({ db: h.db, nowMs: () => Date.parse('2026-10-02T12:00:00+08:00'), today: () => '2026-10-02' }, envelope([
      note('empty', '', '2026-10-02T00:01:00+08:00'), missing,
    ]))
    assert.equal(result.inserted, 0)
    assert.deepEqual(result.malformed.map(entry => entry.reason), ['缺 business_date', '缺 business_date'])
    assert.equal(h.svc.list({}).length, 0)
  } finally { h.db.close() }
})
