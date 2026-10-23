import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeHarness } from './helpers.ts'
import { AgentWriter, WRITE_METHODS, DELAY_REASONS } from '../src/agent/writer.ts'
import { RpcError } from '../src/errors.ts'
import type { Item } from '../src/types.ts'
import { ingestUplink } from '../src/sync/ingest.ts'
import type { ItemPatch } from '../src/domain/item.ts'

const ai = { opId: 'l2b-fields', provider: '本机测试', model: '测试模型' }
const actor = { client: ai.provider, model: ai.model, opId: ai.opId }
function setup(t: import('node:test').TestContext) {
  const h = makeHarness()
  t.after(() => h.db.close())
  let changes = 0
  const writer = new AgentWriter(h.db, h.svc, h.clock, () => changes++)
  const call = (method: string, params: unknown, a: unknown = actor) => writer.dispatch(method, params, a) as any
  return { ...h, call, changes: () => changes }
}
const bad = (fn: () => unknown, code = 'BAD_PARAMS') => assert.throws(fn, (e: unknown) => e instanceof RpcError && e.code === code)

test('全部十个写入及审计方法有明确白名单；删除和通用批量不存在', t => {
  const h = setup(t)
  assert.equal(WRITE_METHODS.length, 10)
  for (const method of ['items.delete', 'items.remove', 'items.batch', 'items.clear', 'photos.add', 'memory.set', 'constructor', '__proto__']) {
    bad(() => h.call(method, {}), 'UNKNOWN_METHOD')
  }
  assert.equal(h.svc.list().length, 0)
})

test('create 完整字段、强制工程问题、记录和 records.add 业务日；所有行记 AI 信封', t => {
  const h = setup(t)
  const result = h.call('items.create', { type: 'issue', title: '问题', dueAt: '2026-02-09', planDate: '2026-02-03',
    category: '质量', severity: 'high', note: '说明', steps: [{ text: '核查', done: true }], tags: ['现场'], remindAt: '2026-02-03 09:00' })
  assert.equal(result.opId, ai.opId)
  assert.equal(result.items[0].domain, 'work')
  assert.equal(result.items[0].notePreview, '说明')
  assert.deepEqual(result.items[0].steps, { done: 1, total: 1 })
  assert.equal(result.items[0].dueAt, '2026-02-09')
  assert.equal(result.items[0].planDate, '2026-02-03')
  assert.equal(result.items[0].remindAt, '2026-02-03 09:00')
  assert.equal(result.items[0].severity, 'high'); assert.deepEqual(result.items[0].tags, ['现场'])
  const task = h.call('items.create', { type: 'task', title: '日常', domain: 'daily' })
  assert.equal(task.items[0].domain, 'daily')
  const record = h.call('records.add', { text: '记录', date: '2026-01-20' })
  assert.equal(record.items[0].type, 'record'); assert.equal(record.items[0].businessDate, '2026-01-20')
  assert.equal(h.call('items.create', { type: 'record', title: '新记录' }).items[0].dueAt, null)
  const rows = h.db.all<{ source: string; batch_id: string; result: string }>('SELECT * FROM edit_log')
  assert.ok(rows.every(r => r.source === 'ai' && r.batch_id === ai.opId))
  assert.ok(rows.every(r => JSON.parse(r.result).provider === ai.provider && JSON.parse(r.result).model === ai.model))
  assert.equal(h.call('ai.ops', { limit: 1 })[0].changedItems, 4)
  assert.deepEqual(h.call('ai.ops', { limit: 0 }), [])
  assert.equal(h.call('ai.undo', { opId: ai.opId }).undone, 4)
  assert.equal(h.svc.list().length, 0)
})

test('一次请求生成一个 opId，批量所有项共享；默认厂商模型 unknown，opId 厂商不可变', t => {
  const h = setup(t)
  const ids = [h.seed(), h.seed()]
  const r = h.call('items.setStatus', { ids, status: 'follow' }, {})
  assert.equal(typeof r.opId, 'string'); assert.equal(r.updated, 2)
  const rows = h.db.all<{ batch_id: string; result: string }>("SELECT * FROM edit_log WHERE source='ai'")
  assert.ok(rows.every(row => row.batch_id === r.opId))
  // 显式空 actor 使用缺省来源。
  const next = h.call('items.patch', { id: ids[0], note: '无模型声明' }, {})
  const op = h.call('ai.ops', {}).find((o: any) => o.opId === next.opId)
  assert.equal(op.provider, 'unknown'); assert.equal(op.model, 'unknown')
  bad(() => h.call('items.patch', { id: ids[0], note: '别的来源' }, { client: '别的厂商', opId: next.opId }), 'BAD_FIELD')
})

test('延期往后或清空均要求原因，列出可选项；其他需说明，正常延期保留时间线并可撤回', t => {
  const h = setup(t)
  const id = h.seed({ dueAt: '2026-02-03' })
  for (const dueAt of ['2026-02-04', null]) {
    bad(() => h.call('items.setDue', { id, dueAt }), 'DELAY_REASON_REQUIRED')
    bad(() => h.call('items.setDue', { id, dueAt, delayNote: '只有说明' }), 'DELAY_REASON_REQUIRED')
    bad(() => h.call('items.setDue', { id, dueAt, delayReason: '其他' }), 'DELAY_REASON_REQUIRED')
  }
  try { h.call('items.setDue', { id, dueAt: null }) } catch (e) {
    for (const reason of DELAY_REASONS) assert.ok((e as Error).message.includes(reason))
  }
  h.call('items.setDue', { id, dueAt: null, delayReason: '等材料' })
  const stamp = h.svc.get(id).dueUpdatedAtMs!
  assert.equal(h.svc.get(id).timeline.filter(e => e.action === 'delay').length, 1)
  assert.equal(h.call('ai.undo', { opId: ai.opId }).undone, 1)
  const after = h.svc.get(id)
  assert.equal(after.dueAt, '2026-02-03'); assert.ok(after.dueUpdatedAtMs! > stamp)
  assert.equal(after.timeline.length, 2); assert.equal(after.timeline[0]!.action, 'delay')
  assert.match(after.timeline[1]!.content, /撤回/)
  assert.equal(h.db.all<{ event: string }>('SELECT event FROM sync_outbox').at(-1)!.event, 'due')
})

test('截止提前与从无到有不用延期；日期、原因及记录截止严格拒绝', t => {
  const h = setup(t)
  const id = h.seed({ dueAt: '2026-02-08' })
  h.call('items.setDue', { id, dueAt: '2026-02-04' })
  assert.equal(h.svc.get(id).dueAt, '2026-02-04')
  const empty = h.seed()
  h.call('items.setDue', { id: empty, dueAt: '2026-02-03' })
  assert.equal(h.svc.get(empty).dueAt, '2026-02-03')
  bad(() => h.call('items.setDue', { id, dueAt: '2026-02-30' }))
  bad(() => h.call('items.setDue', { id, dueAt: null, delayReason: '未声明原因' }))
  bad(() => h.call('items.setDue', { id: h.seed({ type: 'WORK_NOTE' }), dueAt: null }), 'BAD_FIELD')
})

const fields: { field: keyof Item; value: unknown; human: unknown; event?: string; version?: keyof Item }[] = [
  { field: 'text', value: 'AI 标题', human: '人工标题', event: 'create', version: 'updatedAtMs' },
  { field: 'note', value: 'AI 备注', human: '人工备注' },
  { field: 'steps', value: [{ id: 'a', text: 'AI 步骤', done: true }], human: [{ id: 'b', text: '人工步骤', done: false }] },
  { field: 'tags', value: ['AI'], human: ['人工'] },
  { field: 'category', value: '质量', human: '进度', event: 'create', version: 'updatedAtMs' },
  { field: 'severity', value: 'high', human: 'low' },
  { field: 'priority', value: 'high', human: 'normal' },
  { field: 'dueAt', value: '2026-02-08', human: '2026-02-09', event: 'due', version: 'dueUpdatedAtMs' },
  { field: 'remindAt', value: '2026-02-04T01:00:00.000Z', human: '2026-02-05T01:00:00.000Z', event: 'remind', version: 'remindUpdatedAtMs' },
  { field: 'myDayDate', value: '2026-02-04', human: '2026-02-05', event: 'my_day', version: 'myDayUpdatedAtMs' },
  { field: 'status', value: 'DONE', human: 'FOLLOW_UP', event: 'status', version: 'statusUpdatedAtMs' },
  { field: 'domain', value: 'daily', human: 'work', event: 'domain', version: 'domainUpdatedAtMs' },
]
function change(h: ReturnType<typeof setup>, id: string, field: keyof Item, value: unknown, origin?: typeof ai) {
  if (field === 'myDayDate') return h.svc.setPlanDate(id, value as string, origin)
  if (field === 'status') return h.svc.setStatus(id, value as Item['status'], origin)
  if (field === 'domain') return h.svc.setDomain(id, value as Item['domain'], origin)
  return h.svc.patch(id, { [field]: value } as ItemPatch, origin)
}
for (const c of fields) {
  test(`字段 ${c.field}：AI 改后撤回恢复原值，正常记 ui 和同步`, t => {
    const h = setup(t)
    const id = h.seed(c.field === 'category' ? { type: 'SITE_ISSUE', category: '安全' } : {})
    const original = h.svc.get(id)
    change(h, id, c.field, c.value, ai)
    const beforeUndo = h.svc.get(id)
    const count = h.db.all('SELECT * FROM sync_outbox').length
    const outcome = h.call('ai.undo', { opId: ai.opId })
    assert.equal(outcome.undone, 1); assert.deepEqual(outcome.skipped, [])
    const restored = h.svc.get(id)
    assert.deepEqual(restored[c.field], original[c.field], c.field)
    if (c.field === 'status') for (const field of ['closedAtMs', 'closedBy', 'result'] as const) assert.equal(restored[field], original[field])
    assert.equal(h.db.get<{ source: string }>('SELECT source FROM edit_log ORDER BY id DESC')!.source, 'ui')
    const outbox = h.db.all<{ event: string }>('SELECT event FROM sync_outbox ORDER BY rowid').slice(count)
    if (c.event) { assert.ok(outbox.some(e => e.event === c.event)); assert.ok(Number(restored[c.version!]) > Number(beforeUndo[c.version!])) }
    else assert.equal(outbox.length, 0, '本地字段保持既有同步协议')
  })
  test(`字段 ${c.field}：人工再次修改后撤回跳过，人工改回同值也跳过`, t => {
    const h = setup(t)
    const id = h.seed(c.field === 'category' ? { type: 'SITE_ISSUE', category: '安全' } : {})
    change(h, id, c.field, c.value, ai)
    change(h, id, c.field, c.human)
    const afterHuman = h.svc.get(id)
    const r = h.call('ai.undo', { opId: ai.opId })
    assert.equal(r.undone, 0); assert.ok(r.skipped.some((s: any) => s.field === c.field && s.reason === 'value_changed'))
    assert.deepEqual(h.svc.get(id), afterHuman)
    change(h, id, c.field, c.value)
    assert.equal(h.call('ai.undo', { opId: ai.opId }).undone, 0)
    assert.deepEqual(h.svc.get(id)[c.field], c.value)
  })
}

test('原闭环被 AI 打开后撤回，原状态、结果、闭环时间与作者一起恢复', t => {
  const h = setup(t)
  const id = h.seed({ type: 'SITE_ISSUE', category: '质量', status: 'DONE' })
  h.db.run("UPDATE items SET result='原结果',closed_at_ms=900,closed_by='sj' WHERE id=?", id)
  h.call('items.setStatus', { ids: [id], status: 'open' })
  assert.equal(h.call('ai.undo', { opId: ai.opId }).undone, 1)
  const restored = h.svc.get(id)
  assert.equal(restored.status, 'DONE'); assert.equal(restored.result, '原结果')
  assert.equal(restored.closedAtMs, 900); assert.equal(restored.closedBy, 'sj')
  assert.equal(h.db.all<{ event: string }>('SELECT event FROM sync_outbox').at(-1)!.event, 'close')
})

test('手机后续闭环信息改变无 edit_log，整组状态撤回跳过', t => {
  const h = setup(t)
  const id = h.seed()
  h.call('items.setStatus', { ids: [id], status: 'done' })
  h.db.run("UPDATE items SET result='手机结果',closed_by='sj' WHERE id=?", id)
  assert.equal(h.call('ai.undo', { opId: ai.opId }).undone, 0)
  assert.equal(h.svc.get(id).result, '手机结果'); assert.equal(h.svc.get(id).status, 'DONE')
})

test('闭环伴生字段审计缺失时明确阻塞，不能猜测旧值恢复状态', t => {
  const h = setup(t)
  const id = h.seed({ status: 'DONE' })
  h.db.run("UPDATE items SET result='原结果',closed_at_ms=900,closed_by='sj' WHERE id=?", id)
  h.call('items.setStatus', { ids: [id], status: 'open' })
  h.db.run("DELETE FROM edit_log WHERE source='ai' AND field='closedBy'")
  const op = h.call('ai.ops', {})[0]
  assert.equal(op.status, 'blocked'); assert.equal(op.reason, 'invalid_audit')
  bad(() => h.call('ai.undo', { opId: ai.opId }), 'INTERNAL')
  assert.equal(h.svc.get(id).status, 'OPEN')
})

test('手机截止修改后回到同值但版本已更新：没有 edit_log 也跳过', t => {
  const h = setup(t)
  const id = h.seed()
  h.call('items.setDue', { id, dueAt: '2026-02-06' })
  h.db.run('UPDATE items SET due_updated_at_ms=due_updated_at_ms+100 WHERE id=?', id)
  assert.equal(h.call('ai.undo', { opId: ai.opId }).undone, 0)
  assert.equal(h.svc.get(id).dueAt, '2026-02-06')
})

test('真实手机摄取在 AI 后改正文和状态，撤回跳过；独立备注仍能恢复', t => {
  const h = setup(t)
  const id = h.seed()
  h.call('items.patch', { id, title: 'AI 正文', note: 'AI 备注' })
  h.call('items.setStatus', { ids: [id], status: 'follow' })
  const item = h.svc.get(id)
  const result = ingestUplink({ db: h.db, nowMs: () => h.clock.nowMs(), today: () => h.clock.today() }, {
    schema_version: '1.0', protocol_version: '1.1',
    capabilities: { canonical_three_types: true, canonical_three_statuses: true, field_presence: true, tombstones: true },
    generated_at: '2026-02-02T12:00:00+08:00',
    items: [{ id, canonical_type: item.type, canonical_status: 'OPEN', text: '手机人工正文',
      business_date: item.businessDate, created_by: item.createdBy, created_at_ms: item.createdAtMs,
      updated_at_ms: item.updatedAtMs + 1000, status_updated_at_ms: item.statusUpdatedAtMs + 1000, photos: [] }], recent_closed: [],
  })
  assert.equal(result.updated, 1)
  const undone = h.call('ai.undo', { opId: ai.opId })
  assert.equal(undone.undone, 1)
  assert.deepEqual(undone.skipped.map((s: any) => s.field).toSorted(), ['status', 'text'])
  assert.equal(h.svc.get(id).text, '手机人工正文'); assert.equal(h.svc.get(id).status, 'OPEN')
  assert.equal(h.svc.get(id).note, undefined)
})

test('批量三种设置共享 opId 整批撤回；50 条成功、51 条拒绝且不写入', t => {
  const h = setup(t)
  const ids = Array.from({ length: 50 }, () => h.seed())
  for (const [method, params] of [
    ['items.setPlanDate', { date: '2026-02-03' }], ['items.setStatus', { status: 'follow' }], ['items.setDomain', { domain: 'daily' }],
  ] as const) {
    const r = h.call(method, { ids, ...params })
    assert.equal(r.updated, 50); assert.equal(r.items.length, 50)
    const before = h.svc.revision
    bad(() => h.call(method, { ids: [...ids, ids[0]], ...params }))
    assert.equal(h.svc.revision, before)
  }
  assert.equal(h.call('ai.undo', { opId: ai.opId }).undone, 150)
  assert.ok(h.svc.list().every(i => i.status === 'OPEN' && i.domain === 'work' && !i.myDayDate))
})

test('批量遇记录闭环、问题归日常或缺失 id 整批回滚，无广播、无审计残留', t => {
  const h = setup(t)
  const task = h.seed(), record = h.seed({ type: 'WORK_NOTE' }), issue = h.seed({ type: 'SITE_ISSUE', category: '安全' })
  for (const [method, params, code] of [
    ['items.setStatus', { ids: [task, record], status: 'done' }, 'NOT_CLOSABLE'],
    ['items.setDomain', { ids: [task, issue], domain: 'daily' }, 'BAD_FIELD'],
    ['items.setPlanDate', { ids: [task, 'missing'], date: '2026-02-03' }, 'NOT_FOUND'],
  ] as const) {
    bad(() => h.call(method, params), code)
    assert.equal(h.svc.get(task).status, 'OPEN'); assert.equal(h.svc.get(task).domain, 'work')
    assert.equal(h.svc.get(task).myDayDate, undefined)
    assert.equal(h.svc.revision, 0); assert.equal(h.changes(), 0)
    assert.equal(h.db.all('SELECT * FROM edit_log').length, 0)
    assert.equal(h.db.all('SELECT * FROM sync_outbox').length, 0)
  }
})

test('每个方法的参数失败、长度、日期、枚举、隐藏字段和 actor 信封拒绝', t => {
  const h = setup(t)
  const id = h.seed()
  const invalid: [string, unknown][] = [
    ['items.create', { type: 'task', title: 'x'.repeat(5001) }],
    ['items.create', { type: 'task', title: 'x', dueAt: '2026-02-30' }],
    ['items.create', { type: 'task', title: 'x', planDate: '2026-02-30' }],
    ['items.create', { type: 'delete', title: 'x' }],
    ['items.patch', { id, note: 'x'.repeat(20001) }], ['items.patch', { id, priority: 'urgent' }],
    ['items.patch', { id, tags: ['x'.repeat(41)] }], ['items.patch', { id, steps: [{ text: 'x'.repeat(501), done: true }] }],
    ['items.patch', { id, manualUrgent: true }], ['items.patch', { id, dueAt: null }],
    ['items.patch', { id, status: 'done' }], ['items.patch', { id, remindAt: '不是真实时间' }],
    ['items.setDue', { id, dueAt: '2026-13-01' }],
    ['items.setPlanDate', { ids: [id], date: '2026-02-30' }],
    ['items.setStatus', { ids: [id], status: 'OPEN' }], ['items.setDomain', { ids: [id], domain: 'all' }],
    ['records.add', { text: 'x'.repeat(5001) }], ['records.add', { text: 'x', date: '2026-02-30' }],
    ['records.add', { text: 'x', status: 'done' }], ['ai.ops', { limit: 101 }], ['ai.undo', { opId: '' }],
  ]
  for (const [method, params] of invalid) bad(() => h.call(method, params))
  for (const a of [{ client: 1 }, { opId: '' }, { model: {} }, { opId: null }]) bad(() => h.call('items.patch', { id, note: 'x' }, a))
  bad(() => h.call('items.create', { type: 'issue', title: 'x', domain: 'daily' }), 'BAD_FIELD')
  bad(() => h.call('items.create', { type: 'record', title: 'x', dueAt: '2026-02-03' }), 'BAD_FIELD')
  bad(() => h.call('ai.undo', { opId: 'unknown' }), 'NOT_FOUND')
  assert.equal(h.db.all('SELECT * FROM edit_log').length, 0)
})

test('显式清空备注、步骤、标签、提醒和安排日后可撤回，其他批次同字段编辑仍跳过', t => {
  const h = setup(t)
  const id = h.seed({ myDayDate: '2026-02-04' })
  h.svc.patch(id, { note: '原备注', steps: [{ id: 's', text: '原步骤', done: true }], tags: ['原标签'], remindAt: '2026-02-04 09:00' })
  const original = h.svc.get(id)
  h.call('items.patch', { id, note: '', steps: [], tags: [], remindAt: null })
  h.call('items.setPlanDate', { ids: [id], date: null })
  assert.equal(h.call('ai.undo', { opId: ai.opId }).undone, 5)
  const restored = h.svc.get(id)
  for (const field of ['note', 'steps', 'tags', 'remindAt', 'myDayDate'] as const) assert.deepEqual(restored[field], original[field])
  const other = { client: '其他 AI', opId: 'other-operation' }
  h.call('items.patch', { id, note: '第一个 AI' }, { ...actor, opId: 'first-operation' })
  h.call('items.patch', { id, note: '后一个 AI' }, other)
  assert.equal(h.call('ai.undo', { opId: 'first-operation' }).undone, 0)
  assert.equal(h.svc.get(id).note, '后一个 AI')
})

test('L2b 标题、备注、步骤、标签、分类、严重度均可按 AI 批次撤回', t => {
  const h = makeHarness()
  t.after(() => h.db.close())
  const id = h.seed({ type: 'SITE_ISSUE', category: '安全' })
  const before = h.svc.get(id)
  h.svc.patch(id, { text: '新标题', note: '备注', steps: [{ id: 's', text: '核对', done: true }],
    tags: ['标签'], category: '质量', severity: 'high' }, ai)
  assert.equal(h.svc.undoAi(ai.opId).undone, 6)
  const after = h.svc.get(id)
  for (const field of ['text', 'note', 'steps', 'tags', 'category', 'severity'] as const) {
    assert.deepEqual(after[field], before[field], field)
  }
})

test('I2 重复待办经接口设为完成：和界面勾选一样推进到下一次，不闭环；可按 opId 撤回', t => {
  const h = setup(t)
  const today = h.clock.today()
  const { item } = h.svc.create({ type: 'WORK_TASK', text: '每周安全巡检', dueAt: today })
  h.svc.patch(item.id, { repeat: { kind: 'weekly' } })
  const result = h.call('items.setStatus', { ids: [item.id], status: 'done' }, { ...actor, opId: 'repeat-done' })
  assert.equal(result.updated, 1)
  const after = h.svc.get(item.id)
  assert.equal(after.status, 'OPEN', '重复待办不应闭环')
  assert.notEqual(after.dueAt, today, '截止日应推进到下一次')
  assert.deepEqual(after.repeat, { kind: 'weekly' })
  const undo = h.call('ai.undo', { opId: 'repeat-done' })
  assert.ok(undo.undone >= 1)
  assert.equal(h.svc.get(item.id).dueAt, today, '撤回后截止日恢复')
  assert.equal(h.svc.get(item.id).status, 'OPEN')
})

test('I2 非重复待办和问题设为完成仍照常闭环', t => {
  const h = setup(t)
  const task = h.svc.create({ type: 'WORK_TASK', text: '一次性待办' }).item
  const issue = h.svc.create({ type: 'SITE_ISSUE', text: '临边防护缺失' }).item
  h.call('items.setStatus', { ids: [task.id, issue.id], status: 'done' })
  assert.equal(h.svc.get(task.id).status, 'DONE')
  assert.equal(h.svc.get(issue.id).status, 'DONE')
})
