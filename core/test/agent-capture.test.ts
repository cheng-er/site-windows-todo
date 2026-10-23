import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeHarness } from './helpers.ts'
import { AgentReader } from '../src/agent/reader.ts'
import { AgentWriter } from '../src/agent/writer.ts'
import { RpcError } from '../src/errors.ts'
import { businessDateTimeParts, todayKey } from '../src/domain/date.ts'

test('随手记预览只读、业务日与时钟一致；写入共享 AI 批次并可整批撤回', t => {
  const h = makeHarness(); t.after(() => h.db.close())
  h.clock.setDay('2026-10-18')
  const reader = new AgentReader(h.svc, h.clock, () => h.svc.revision)
  let changes = 0
  const writer = new AgentWriter(h.db, h.svc, h.clock, () => changes++)
  const params = { text: '明天下午三点提醒交资料\n后天前验收模板', domain: 'work' }
  const drafts = reader.dispatch('capture.preview', params) as any[]
  assert.equal(drafts.length, 2)
  assert.equal(drafts[0].type, 'task'); assert.equal(drafts[0].planDate, '2026-10-19')
  assert.equal(drafts[0].remindAt, '2026-10-19 15:00'); assert.equal(drafts[1].dueAt, '2026-10-20')
  assert.equal(typeof drafts[0].unsure, 'boolean'); assert.ok(Object.hasOwn(drafts[0], 'category'))
  assert.equal(h.svc.list().length, 0); assert.equal(h.svc.revision, 0)
  h.db.run('INSERT INTO meta(k,v) VALUES (?,?)', 'capture_state', '历史草稿')
  const result = writer.dispatch('items.capture', params, { opId: 'capture-batch', client: '测试客户端', model: 'unknown' }) as any
  assert.equal(result.opId, 'capture-batch'); assert.equal(result.items.length, 2); assert.equal(changes, 1)
  assert.equal(result.items[0].remindAt, drafts[0].remindAt)
  assert.equal(h.db.get<{ v: string }>('SELECT v FROM meta WHERE k=?', 'capture_state')!.v, '历史草稿')
  assert.equal(h.svc.aiOps()[0]!.provider, '测试客户端')
  assert.equal(h.svc.undoAi(result.opId).undone, 2); assert.equal(h.svc.list().length, 0)
})

test('随手记拒绝空白、超限和隐藏字段；失败不留部分写入', t => {
  const h = makeHarness(); t.after(() => h.db.close())
  const reader = new AgentReader(h.svc, h.clock, () => 0)
  const writer = new AgentWriter(h.db, h.svc, h.clock, () => assert.fail('不应广播'))
  for (const params of [{ text: ' ' }, { text: 'a'.repeat(5001) }, { text: '测试', domain: 'all' }, { text: '测试', path: '文件' }]) {
    for (const run of [() => reader.dispatch('capture.preview', params), () => writer.dispatch('items.capture', params)]) {
      assert.throws(run, (e: unknown) => e instanceof RpcError && e.code === 'BAD_PARAMS')
    }
  }
  assert.equal(h.svc.list().length, 0)
})

test('随手记不确定标记与归属、问题分类返回；时区提醒保持一致', t => {
  const h = makeHarness(); t.after(() => h.db.close())
  const reader = new AgentReader(h.svc, h.clock, () => 0)
  const writer = new AgentWriter(h.db, h.svc, h.clock, () => {})
  const drafts = reader.dispatch('capture.preview', { text: '改天交资料' }) as any[]
  assert.equal(drafts[0].unsure, true)
  assert.equal(drafts[0].domainUnsure, true)
  const issue = reader.dispatch('capture.preview', { text: '外架防护缺失' }) as any[]
  assert.equal(issue[0].type, 'issue'); assert.equal(issue[0].category, '安全')
  const result = writer.dispatch('items.capture', { text: '明天下午三点提醒买菜', domain: 'daily' }) as any
  const saved = h.svc.get(result.items[0].id)
  const p = businessDateTimeParts(Date.parse(saved.remindAt!))
  assert.equal(p.hour, 15); assert.equal(saved.domain, 'daily')
})

test('随手记事务中途失败整批回滚；超过 50 条不写入，原草稿保留', t => {
  const h = makeHarness(); t.after(() => h.db.close())
  let changes = 0
  const writer = new AgentWriter(h.db, h.svc, h.clock, () => changes++)
  h.db.exec("CREATE TEMP TRIGGER reject_capture BEFORE INSERT ON items WHEN NEW.text='失败项' BEGIN SELECT RAISE(ABORT,'测试回滚'); END")
  assert.throws(() => writer.dispatch('items.capture', { text: '正常项\n失败项' }), (e: unknown) => e instanceof RpcError && e.code === 'INTERNAL')
  assert.equal(h.svc.list().length, 0); assert.equal(h.svc.revision, 0); assert.equal(changes, 0)
  for (const table of ['edit_log', 'timeline', 'sync_outbox']) assert.equal(h.db.all(`SELECT * FROM ${table}`).length, 0)
  assert.throws(() => writer.dispatch('items.capture', { text: Array.from({ length: 51 }, () => '事项').join('\n') }), (e: unknown) => e instanceof RpcError && e.code === 'BAD_PARAMS')
})

test('省略日期的提醒用注入时钟的业务钟点判断今天是否已过；create 和 patch 同一时区', t => {
  const h = makeHarness(); t.after(() => h.db.close())
  h.clock.tick(Date.parse('2026-10-18T23:30:00Z') - h.clock.nowMs())
  h.clock.setDay(todayKey(h.clock.nowMs()))
  const reader = new AgentReader(h.svc, h.clock, () => 0)
  const now = businessDateTimeParts(h.clock.nowMs())
  const drafts = reader.dispatch('capture.preview', { text: `${now.hour}点提醒交资料` }) as any[]
  assert.ok(drafts[0].planDate > h.clock.today())
  const writer = new AgentWriter(h.db, h.svc, h.clock, () => {})
  const created = writer.dispatch('items.create', { type: 'task', title: '提醒', remindAt: '2026-10-19 15:00' }) as any
  assert.equal(created.items[0].remindAt, '2026-10-19 15:00')
  const patched = writer.dispatch('items.patch', { id: created.items[0].id, remindAt: '2026-10-20 09:30' }) as any
  assert.equal(patched.items[0].remindAt, '2026-10-20 09:30')
})
