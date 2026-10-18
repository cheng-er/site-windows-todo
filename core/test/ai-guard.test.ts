import { describe, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { makeHarness, SeqIds, type Harness } from './helpers.ts'
import { METHODS, Rpc, RpcError } from '../src/rpc.ts'
import { ItemService } from '../src/service/items.ts'
import { FilterService } from '../src/service/filters.ts'
import { TemplateService } from '../src/service/templates.ts'
import type { Db } from '../src/db.ts'
import type { Item } from '../src/types.ts'
import { ingestUplink } from '../src/sync/ingest.ts'

const origin = { opId: 'ai-confirmation-1', provider: 'test-provider', model: 'test-model' }
const envelope = { __ai: origin }
const drafts = [1, 2, 3].map(n => ({ type: 'WORK_TASK', text: `草稿${n}`, domain: 'daily' }))

function harness(t: TestContext): Harness {
  const h = makeHarness()
  t.after(() => h.db.close())
  return h
}

function snapshot(db: Db): unknown {
  return db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .map(({ name }) => ({ name, rows: db.all(`SELECT * FROM ${name} ORDER BY rowid`) }))
}

function forbidden(fn: () => unknown): void {
  assert.throws(fn, (e: unknown) => e instanceof RpcError && e.code === 'FORBIDDEN')
}

function save(h: Harness, ai = origin): Item[] {
  return (h.rpc.dispatch('items.createDrafts', { drafts, __ai: ai }) as { items: Item[] }).items
}

interface UndoResult {
  undone: number
  skipped: { itemId: string; field: string | null; reason: string }[]
  alreadyUndone?: true
}

interface OpView {
  opId: string
  atMs: number
  provider: string
  model: string
  changedItems: number
  status: 'available' | 'partial' | 'blocked' | 'undone'
  canUndo: boolean
  reason?: string
}

const undo = (h: Harness, opId = origin.opId): UndoResult =>
  h.rpc.dispatch('ai.undo', { opId }) as UndoResult
const ops = (h: Harness, limit = 20): OpView[] => h.rpc.dispatch('ai.ops', { limit }) as OpView[]

describe('AI 方法权限', () => {
  test('AI 读写标记集合等于显式清单，撤回与操作列表不开放', () => {
    for (const [kind, expected] of [
      ['read', ['items.counts', 'items.delays', 'items.get', 'items.list', 'items.search']],
      ['write', ['items.batch', 'items.createDrafts', 'items.patch', 'items.setPlanDate']],
    ] as const) {
      assert.deepEqual(Object.entries(METHODS).filter(([, d]) => d.ai === kind).map(([n]) => n).toSorted(), expected)
    }
    for (const name of ['ai.undo', 'ai.ops']) {
      assert.equal(METHODS[name]?.permission, 'local-only')
      assert.equal(METHODS[name]?.ai, undefined)
    }
    for (const def of Object.values(METHODS)) {
      if (def.ai) assert.equal(def.ai, def.kind)
    }
  })

  test('遍历 METHODS：每个未标记写方法都先拒绝信封，数据库与广播不变', t => {
    const h = harness(t)
    h.seed()
    const before = snapshot(h.db)
    const checked: string[] = []
    for (const [name, def] of Object.entries(METHODS)) {
      if (def.kind !== 'write' || def.ai) continue
      forbidden(() => h.rpc.dispatch(name, envelope))
      assert.deepEqual(snapshot(h.db), before, name)
      checked.push(name)
    }
    assert.ok(checked.includes('items.delete'))
    assert.ok(checked.includes('ai.undo'))
    assert.deepEqual(h.broadcasts, [])
  })

  test('未标记读方法也不能带信封，包括有副作用的 kind=read 门面', t => {
    const h = harness(t)
    const before = snapshot(h.db)
    for (const [name, def] of Object.entries(METHODS)) {
      if (def.kind !== 'read' || def.ai) continue
      forbidden(() => h.rpc.dispatch(name, envelope))
      assert.deepEqual(snapshot(h.db), before, name)
    }
  })

  test('五个允许的读方法剥离信封后正常读取，不写库', t => {
    const h = harness(t)
    const id = h.seed()
    const before = snapshot(h.db)
    for (const [name, params] of [
      ['items.list', {}], ['items.get', { id }], ['items.counts', {}],
      ['items.search', { q: '测试', domain: 'all' }], ['items.delays', {}],
    ] as const) assert.deepEqual(h.rpc.dispatch(name, { ...params, ...envelope }), h.rpc.dispatch(name, params))
    assert.deepEqual(snapshot(h.db), before)
  })

  test('priority 以外的 patch 字段和空 patch 一律 FORBIDDEN', t => {
    const h = harness(t)
    const id = h.seed()
    const before = snapshot(h.db)
    for (const params of [
      { id }, { id, text: '新正文' }, { id, priority: 'high', dueAt: '2026-02-03' },
      { id, priority: 'high', status: 'DONE' }, { id, priority: 'high', note: undefined },
    ]) forbidden(() => h.rpc.dispatch('items.patch', { ...params, ...envelope }))
    assert.deepEqual(snapshot(h.db), before)
  })

  test('batch 仅允许 myDay 与 priority，拒绝删除、状态和夹带参数', t => {
    const h = harness(t)
    const id = h.seed()
    const before = snapshot(h.db)
    for (const params of [
      { op: 'delete' }, { op: 'status', status: 'DONE' },
      { op: 'priority', priority: 'high', status: 'DONE' }, { op: 'myDay', priority: 'high' },
    ]) forbidden(() => h.rpc.dispatch('items.batch', { ids: [id], ...params, ...envelope }))
    assert.deepEqual(snapshot(h.db), before)
  })

  test('允许的 AI 写方法夹带字段或 priority 无有效值也 FORBIDDEN', t => {
    const h = harness(t)
    const id = h.seed()
    const before = snapshot(h.db)
    for (const [name, params] of [
      ['items.patch', { id, priority: undefined }],
      ['items.patch', { id, priority: 'urgent' }],
      ['items.toggleMyDay', { id, status: 'DONE' }],
    ] as const) forbidden(() => h.rpc.dispatch(name, { ...params, ...envelope }))
    assert.deepEqual(snapshot(h.db), before)
  })

  test('远程带信封遍历所有方法均 FORBIDDEN，且优先于参数校验', t => {
    const h = harness(t)
    const before = snapshot(h.db)
    for (const name of Object.keys(METHODS)) forbidden(() => h.rpc.dispatch(name, envelope, 'remote'))
    for (const unknownName of ['items.unknown', 'constructor', null, 42]) {
      forbidden(() => h.rpc.dispatch(unknownName, envelope, 'remote'))
    }
    assert.deepEqual(snapshot(h.db), before)
  })

  test('ai.undo 和 ai.ops 不带信封也拒绝远程调用', t => {
    const h = harness(t)
    forbidden(() => h.rpc.dispatch('ai.undo', { opId: origin.opId }, 'remote'))
    forbidden(() => h.rpc.dispatch('ai.ops', {}, 'remote'))
  })

  test('畸形信封不能退成人工写入', t => {
    const h = harness(t)
    const id = h.seed()
    const before = snapshot(h.db)
    for (const bad of [null, undefined, {}, { ...origin, opId: '' }, { ...origin, provider: 3 }, { ...origin, extra: true }]) {
      assert.throws(() => h.rpc.dispatch('items.patch', { id, priority: 'high', __ai: bad }),
        (e: unknown) => e instanceof RpcError && e.code === 'BAD_PARAMS')
    }
    assert.deepEqual(snapshot(h.db), before)
  })
})

describe('AI 来源审计', () => {
  test('同一 opId 跨全部允许写方法，所有审计行标 ai 并记录厂商模型', t => {
    const h = harness(t)
    const items = save(h)
    h.rpc.dispatch('items.patch', { id: items[0]!.id, priority: 'high', ...envelope })
    h.rpc.dispatch('items.setPlanDate', { id: items[0]!.id, date: '2026-02-04', ...envelope })
    h.rpc.dispatch('items.batch', { ids: [items[1]!.id], op: 'myDay', ...envelope })
    h.rpc.dispatch('items.batch', { ids: [items[2]!.id], op: 'priority', priority: 'high', ...envelope })
    h.rpc.dispatch('items.batch', { ids: [items[2]!.id], op: 'myDay', ...envelope })
    const rows = h.db.all<{ source: string; batch_id: string; result: string }>('SELECT * FROM edit_log')
    assert.ok(rows.length > 10)
    for (const row of rows) {
      assert.equal(row.source, 'ai')
      assert.equal(row.batch_id, origin.opId)
      const { provider, model } = JSON.parse(row.result)
      assert.deepEqual({ provider, model }, { provider: origin.provider, model: origin.model })
    }
  })

  test('人工 create、patch、toggleMyDay、delete 的 edit_log 全行保持现行口径', t => {
    const h = harness(t)
    const { item } = h.rpc.dispatch('items.create', { type: 'WORK_TASK', text: '人工事项' }) as { item: Item }
    h.rpc.dispatch('items.patch', { id: item.id, priority: 'high' })
    h.rpc.dispatch('items.toggleMyDay', { id: item.id })
    h.rpc.dispatch('items.delete', { id: item.id })
    const base = { at_ms: 1_770_000_000_000, source: 'ui', item_id: 'it-1', result: null }
    // 本地优先级不再生成内容版本审计；安排日仍只记独立版本和伴生字段。
    // batch_id 会跳过时间线 id 和出箱 event_id 用掉的序号。
    assert.deepEqual(h.db.all<Record<string, unknown>>('SELECT * FROM edit_log ORDER BY id').map(row => ({ ...row })), [
      { ...base, id: 1, field: null, op: 'create', old_value: null, new_value: '人工事项', batch_id: 'b-4' },
      { ...base, id: 2, field: 'priority', op: 'set', old_value: 'normal', new_value: 'high', batch_id: 'b-5' },
      { ...base, id: 3, field: 'myDayDate', op: 'set', old_value: null, new_value: '2026-02-02', batch_id: 'b-7' },
      { ...base, id: 4, field: 'myDayUpdatedAtMs', op: 'set', old_value: '1770000000000', new_value: '1770000000001', batch_id: 'b-7' },
      { ...base, id: 5, field: 'myDayUpdatedBy', op: 'set', old_value: 'pc', new_value: 'pc', batch_id: 'b-7' },
      { ...base, id: 6, field: 'myDayAsserted', op: 'set', old_value: '1', new_value: '1', batch_id: 'b-7' },
      { ...base, id: 7, field: 'myDayOutboundPaused', op: 'set', old_value: '0', new_value: '0', batch_id: 'b-7' },
      { ...base, id: 8, field: null, op: 'delete', old_value: '人工事项', new_value: null, batch_id: 'b-11' },
    ])
  })

  test('失败的 AI 草稿保存整批回滚，下一笔人工写入仍是 ui', t => {
    const h = harness(t)
    const before = snapshot(h.db)
    assert.throws(() => h.rpc.dispatch('items.createDrafts', {
      drafts: [drafts[0], { type: 'SITE_ISSUE', text: '缺分类', domain: 'work' }], ...envelope,
    }))
    assert.deepEqual(snapshot(h.db), before)
    h.svc.create({ type: 'WORK_TASK', text: '人工' })
    assert.deepEqual(h.db.all<{ source: string }>('SELECT DISTINCT source FROM edit_log').map(r => r.source), ['ui'])
  })

  test('草稿归属、提醒与业务日期的初始化全部属于同一个 AI 操作', t => {
    const h = harness(t)
    const { items } = h.rpc.dispatch('items.createDrafts', {
      drafts: [{ ...drafts[0], planDate: '2026-02-04', dueAt: '2026-02-05',
        remindAt: '2026-02-04T09:00:00+08:00', businessDate: '2026-01-31' }], ...envelope,
    }) as { items: Item[] }
    const rows = h.db.all<{ field: string; source: string; batch_id: string }>('SELECT * FROM edit_log')
    assert.ok(rows.some(row => row.field === 'remindAt'))
    assert.ok(rows.some(row => row.field === 'businessDate'))
    assert.ok(rows.every(row => row.source === 'ai' && row.batch_id === origin.opId))
    h.svc.create({ type: 'WORK_TASK', text: '之后的人工新建' })
    assert.equal(h.db.get<{ source: string }>('SELECT source FROM edit_log ORDER BY id DESC LIMIT 1')!.source, 'ui')
    assert.deepEqual(undo(h), { undone: 1, skipped: [] })
    assert.ok(!h.db.get('SELECT 1 FROM items WHERE id = ?', items[0]!.id))
    assert.equal(h.svc.list().length, 1)
  })

  test('requestId 防重隔离人工来源与不同 AI 操作', t => {
    const h = harness(t)
    const id = h.seed()
    h.rpc.dispatch('items.patch', { id, priority: 'high' }, 'local', 'same-request')
    h.rpc.dispatch('items.patch', { id, priority: 'normal', ...envelope }, 'local', 'same-request')
    const before = snapshot(h.db)
    h.rpc.dispatch('items.patch', { id, priority: 'normal', ...envelope }, 'local', 'same-request')
    assert.deepEqual(snapshot(h.db), before)
    h.rpc.dispatch('items.patch', { id, priority: 'high', __ai: { ...origin, opId: 'ai-second' } }, 'local', 'same-request')
    assert.equal(h.svc.get(id).priority, 'high')
    assert.equal(ops(h).length, 2)
  })

  test('撤回只清除本 opId 的防重缓存，其他操作的重试不会重复新建', t => {
    const h = harness(t)
    const id = h.seed()
    h.rpc.dispatch('items.patch', { id, priority: 'high', ...envelope }, 'local', 'patch-request')
    const laterOrigin = { ...origin, opId: 'unrelated-op' }
    const params = { drafts, __ai: laterOrigin }
    h.rpc.dispatch('items.createDrafts', params, 'local', 'save-request')
    undo(h)
    const before = snapshot(h.db)
    h.rpc.dispatch('items.createDrafts', params, 'local', 'save-request')
    assert.deepEqual(snapshot(h.db), before)
    assert.throws(() => h.rpc.dispatch('items.patch', { id, priority: 'high', ...envelope }, 'local', 'patch-request'))
    assert.deepEqual(snapshot(h.db), before)
  })

  test('opId 不得混入人工批次、不同厂商模型或已撤回操作', t => {
    const h = harness(t)
    const id = h.seed()
    h.rpc.dispatch('items.patch', { id, priority: 'high' })
    const uiBatch = h.db.get<{ batch_id: string }>('SELECT batch_id FROM edit_log LIMIT 1')!.batch_id
    for (const ai of [{ ...origin, opId: uiBatch }]) {
      assert.throws(() => h.rpc.dispatch('items.patch', { id, priority: 'normal', __ai: ai }))
    }
    h.rpc.dispatch('items.patch', { id, priority: 'normal', ...envelope })
    const before = snapshot(h.db)
    assert.throws(() => h.rpc.dispatch('items.patch', { id, priority: 'high', __ai: { ...origin, model: 'other' } }))
    assert.deepEqual(snapshot(h.db), before)
    undo(h)
    const after = snapshot(h.db)
    assert.throws(() => h.rpc.dispatch('items.patch', { id, priority: 'normal', ...envelope }))
    assert.deepEqual(snapshot(h.db), after)
  })
})

describe('AI 整批撤回', () => {
  test('新建三条撤回：删除、墓碑和出站队列与手动删除一致', t => {
    const h = harness(t)
    const items = save(h)
    const manual = harness(t)
    const manualItems = save(manual)
    for (const it of manualItems.toReversed()) manual.svc.remove(it.id)
    assert.deepEqual(undo(h), { undone: 3, skipped: [] })
    assert.equal(h.svc.list().length, 0)
    assert.deepEqual(
      h.db.all('SELECT * FROM mobile_tombstones ORDER BY rowid'),
      manual.db.all('SELECT * FROM mobile_tombstones ORDER BY rowid'),
    )
    // 撤回先占一个 ui 批次号，删除出箱的 event_id 序号和手动删除不同；事件、事项和载荷必须相同。
    const strip = (rows: Record<string, unknown>[]) => rows.map(({ event_id: _eventId, ...rest }) => rest)
    const undone = h.db.all<Record<string, unknown>>('SELECT * FROM sync_outbox ORDER BY rowid')
    const byHand = manual.db.all<Record<string, unknown>>('SELECT * FROM sync_outbox ORDER BY rowid')
    assert.deepEqual(strip(undone), strip(byHand), 'sync_outbox')
    const ids = undone.map(row => row.event_id)
    assert.equal(ids.length, byHand.length)
    assert.ok(ids.every(id => typeof id === 'string' && id.startsWith('pce-')))
    assert.equal(new Set(ids).size, ids.length)
    const rows = h.db.all<{ source: string; batch_id: string }>("SELECT * FROM edit_log WHERE op = 'delete'")
    assert.equal(rows.length, items.length)
    assert.ok(rows.every(r => r.source === 'ui' && r.batch_id !== origin.opId))
    assert.equal(new Set(rows.map(r => r.batch_id)).size, 1)
  })

  test('新建后被人工或其他 AI 批次修改：只删两条并说明原因', t => {
    for (const otherAi of [false, true]) {
      const h = harness(t)
      const items = save(h)
      h.rpc.dispatch('items.patch', { id: items[1]!.id, priority: 'high',
        ...(otherAi ? { __ai: { ...origin, opId: 'other-op' } } : {}) })
      assert.deepEqual(undo(h), { undone: 2, skipped: [{ itemId: items[1]!.id, field: null, reason: 'changed_after_create' }] })
      assert.equal(h.svc.get(items[1]!.id).priority, 'high')
      assert.equal(h.svc.list().length, 1)
    }
  })

  test('新建后修改又改回原值也跳过', t => {
    const h = harness(t)
    const items = save(h)
    h.svc.patch(items[0]!.id, { priority: 'high' })
    h.svc.patch(items[0]!.id, { priority: 'normal' })
    assert.equal(undo(h).undone, 2)
    assert.equal(h.svc.list().length, 1)
  })

  test('按日志新到旧撤回同一本地字段的多次调用，共享戳不变', t => {
    const h = harness(t)
    const id = h.seed()
    h.rpc.dispatch('items.patch', { id, priority: 'high', ...envelope })
    h.rpc.dispatch('items.patch', { id, priority: 'normal', ...envelope })
    h.rpc.dispatch('items.patch', { id, priority: 'high', ...envelope })
    const before = h.svc.get(id).updatedAtMs
    assert.deepEqual(undo(h), { undone: 3, skipped: [] })
    assert.equal(h.svc.get(id).priority, 'normal')
    assert.equal(h.svc.get(id).updatedAtMs, before)
    const rows = h.db.all<{ source: string; batch_id: string }>("SELECT * FROM edit_log WHERE source = 'ui'")
    assert.equal(new Set(rows.map(r => r.batch_id)).size, 1)
  })

  test('安排日已经被改为第三个值：跳过而不覆盖', t => {
    const h = harness(t)
    const id = h.seed({ myDayDate: '2026-02-01' })
    h.rpc.dispatch('items.setPlanDate', { id, date: '2026-02-02', ...envelope })
    h.svc.setPlanDate(id, '2026-02-03')
    assert.deepEqual(undo(h), { undone: 0, skipped: [{ itemId: id, field: 'myDayDate', reason: 'value_changed' }] })
    assert.equal(h.svc.get(id).myDayDate, '2026-02-03')
  })

  test('安排日与跟随提醒都恢复旧值，提醒同步戳递增并正常出站', t => {
    const h = harness(t)
    const id = h.seed({ myDayDate: '2026-02-01' })
    h.svc.patch(id, { remindAt: '2026-02-01T09:00:00+08:00' })
    h.rpc.dispatch('items.setPlanDate', { id, date: '2026-02-03', ...envelope })
    const before = h.svc.get(id).remindUpdatedAtMs!
    assert.deepEqual(undo(h), { undone: 2, skipped: [] })
    assert.equal(h.svc.get(id).myDayDate, '2026-02-01')
    assert.equal(h.svc.get(id).remindAt, '2026-02-01T01:00:00.000Z')
    assert.ok(h.svc.get(id).remindUpdatedAtMs! > before)
    assert.equal(h.db.all<{ event: string }>('SELECT event FROM sync_outbox').filter(r => r.event === 'remind').length, 3)
  })

  test('撤回安排日不会清除已被用户改过的提醒，包括原安排日为空', t => {
    const h = harness(t)
    const id = h.seed()
    h.rpc.dispatch('items.setPlanDate', { id, date: '2026-02-03', ...envelope })
    h.svc.patch(id, { remindAt: '2026-02-03T10:00:00+08:00' })
    assert.deepEqual(undo(h), { undone: 1, skipped: [] })
    assert.equal(h.svc.get(id).myDayDate, undefined)
    assert.equal(h.svc.get(id).remindAt, '2026-02-03T02:00:00.000Z')
  })

  test('AI 改过的提醒后来变为第三个值：跳过该字段并保留提醒', t => {
    const h = harness(t)
    const id = h.seed({ myDayDate: '2026-02-01' })
    h.svc.patch(id, { remindAt: '2026-02-01T09:00:00+08:00' })
    h.rpc.dispatch('items.setPlanDate', { id, date: '2026-02-03', ...envelope })
    h.svc.patch(id, { remindAt: '2026-02-05T10:00:00+08:00' })
    assert.deepEqual(undo(h), { undone: 1, skipped: [{ itemId: id, field: 'remindAt', reason: 'value_changed' }] })
    assert.equal(h.svc.get(id).myDayDate, '2026-02-01')
    assert.equal(h.svc.get(id).remindAt, '2026-02-05T02:00:00.000Z')
  })

  test('事项已手动删除：跳过，不能重复写墓碑', t => {
    const h = harness(t)
    const items = save(h)
    h.svc.remove(items[0]!.id)
    assert.deepEqual(undo(h), { undone: 2, skipped: [{ itemId: items[0]!.id, field: null, reason: 'item_missing' }] })
    assert.equal(h.db.all('SELECT * FROM mobile_tombstones').length, 3)
  })

  test('重复撤回什么都不写，重建 RPC 后仍返回已撤回', t => {
    const h = harness(t)
    save(h)
    undo(h)
    const before = snapshot(h.db)
    const revision = h.svc.revision
    assert.deepEqual(undo(h), { undone: 0, skipped: [], alreadyUndone: true })
    assert.deepEqual(snapshot(h.db), before)
    assert.equal(h.svc.revision, revision)
    const restarted = new Rpc({
      items: new ItemService({ db: h.db, clock: h.clock, ids: new SeqIds() }),
      filters: new FilterService(h.db, () => 'unused-filter'),
      templates: new TemplateService(h.db, () => 'unused-template'),
      sync: null, saveFile: null, remote: null,
    })
    assert.deepEqual(restarted.dispatch('ai.undo', { opId: origin.opId }), { undone: 0, skipped: [], alreadyUndone: true })
    assert.equal((restarted.dispatch('ai.ops', {}) as OpView[])[0]!.status, 'undone')
    assert.deepEqual(snapshot(h.db), before)
  })

  test('同一个 requestId 重复撤回也返回已撤回', t => {
    const h = harness(t)
    save(h)
    assert.equal((h.rpc.dispatch('ai.undo', { opId: origin.opId }, 'local', 'undo-request') as UndoResult).undone, 3)
    const before = snapshot(h.db)
    assert.deepEqual(h.rpc.dispatch('ai.undo', { opId: origin.opId }, 'local', 'undo-request'),
      { undone: 0, skipped: [], alreadyUndone: true })
    assert.deepEqual(snapshot(h.db), before)
  })

  test('撤回中途数据库报错：整批删除、审计、出站、标记与 revision 全回滚', t => {
    const h = harness(t)
    const items = save(h)
    h.db.exec(`CREATE TRIGGER fail_undo BEFORE DELETE ON items WHEN OLD.id = '${items[1]!.id}'
      BEGIN SELECT RAISE(ABORT, 'injected undo failure'); END`)
    const before = snapshot(h.db)
    const revision = h.svc.revision
    const broadcasts = [...h.broadcasts]
    assert.throws(() => undo(h), (e: unknown) => e instanceof RpcError && e.code === 'INTERNAL')
    assert.deepEqual(snapshot(h.db), before)
    assert.equal(h.svc.revision, revision)
    assert.deepEqual(h.broadcasts, broadcasts)
    h.db.exec('DROP TRIGGER fail_undo')
    assert.equal(undo(h).undone, 3)
  })

  test('写撤回完成标记时失败也全回滚，随后可以正常重试', t => {
    const h = harness(t)
    save(h)
    h.db.exec("CREATE TRIGGER fail_marker BEFORE INSERT ON meta WHEN NEW.k LIKE 'ai.undo:%' BEGIN SELECT RAISE(ABORT, 'fail'); END")
    const before = snapshot(h.db)
    assert.throws(() => undo(h))
    assert.deepEqual(snapshot(h.db), before)
    h.db.exec('DROP TRIGGER fail_marker')
    assert.equal(undo(h).undone, 3)
  })

  test('不存在的操作返回 NOT_FOUND，不写撤回标记', t => {
    const h = harness(t)
    const before = snapshot(h.db)
    assert.throws(() => undo(h), (e: unknown) => e instanceof RpcError && e.code === 'NOT_FOUND')
    assert.deepEqual(snapshot(h.db), before)
  })
})

describe('AI 操作列表', () => {
  test('按时间倒序，记录厂商模型，按去重事项计数，limit 有效', t => {
    const h = harness(t)
    const items = save(h)
    h.rpc.dispatch('items.patch', { id: items[0]!.id, priority: 'high', ...envelope })
    h.clock.tick()
    save(h, { opId: 'later-op', provider: 'second-provider', model: 'second-model' })
    assert.deepEqual(ops(h).map(v => [v.opId, v.changedItems, v.provider, v.model, v.atMs]), [
      ['later-op', 3, 'second-provider', 'second-model', 1_770_000_001_000],
      [origin.opId, 3, origin.provider, origin.model, 1_770_000_000_000],
    ])
    assert.equal(ops(h, 1).length, 1)
    assert.deepEqual(ops(h, 0), [])
  })

  test('列表与撤回使用同一判定：可撤、部分受阻、全部受阻与已撤回', t => {
    const h = harness(t)
    const items = save(h)
    assert.equal(ops(h)[0]!.status, 'available')
    h.svc.patch(items[0]!.id, { priority: 'high' })
    assert.equal(ops(h)[0]!.status, 'partial')
    assert.equal(ops(h)[0]!.canUndo, true)
    assert.equal(undo(h).undone, 2)
    assert.equal(ops(h)[0]!.status, 'undone')
    assert.equal(ops(h)[0]!.canUndo, false)
    const later = save(h, { ...origin, opId: 'blocked-op' })
    for (const it of later) h.svc.patch(it.id, { priority: 'high' })
    assert.equal(ops(h)[0]!.status, 'blocked')
    assert.equal(ops(h)[0]!.canUndo, false)
  })

  test('列表只读且参数范围严格，默认 limit 可用', t => {
    const h = harness(t)
    save(h)
    const before = snapshot(h.db)
    assert.equal((h.rpc.dispatch('ai.ops', {}) as OpView[]).length, 1)
    assert.deepEqual(snapshot(h.db), before)
    for (const limit of [-1, 101, 1.5, '2']) {
      assert.throws(() => h.rpc.dispatch('ai.ops', { limit }), (e: unknown) => e instanceof RpcError && e.code === 'BAD_PARAMS')
    }
  })
})

/** 真实摄取路径，使用本地事项的协议字段构造手机快照；不连接同步服务。 */
function syncItem(h: Harness, id: string, patch: Record<string, unknown> = {}, closed: unknown[] = []) {
  const item = h.svc.get(id)
  return ingestUplink({ db: h.db, nowMs: () => h.clock.nowMs(), today: () => h.clock.today() }, {
    schema_version: '1.0', protocol_version: '1.1',
    capabilities: { canonical_three_types: true, canonical_three_statuses: true, field_presence: true, tombstones: true },
    generated_at: '2026-02-02T12:00:00+08:00',
    items: [{ id, canonical_type: item.type, canonical_status: item.status, text: item.text,
      business_date: item.businessDate, created_by: item.createdBy, created_at_ms: item.createdAtMs,
      updated_at_ms: item.updatedAtMs, status_updated_at_ms: item.statusUpdatedAtMs,
      photos: item.photos, ...patch }],
    recent_closed: closed,
  })
}

describe('返工 r1：同步修改与新建撤回', () => {
  test('B1 手机改正文无 edit_log：撤回跳过，ops 显示 partial', t => {
    const h = harness(t)
    const items = save(h)
    const id = items[0]!.id
    const count = h.db.all('SELECT * FROM edit_log').length
    const result = syncItem(h, id, { text: '手机修改的正文', updated_at_ms: items[0]!.updatedAtMs + 1000 })
    assert.equal(result.updated, 1)
    assert.equal(h.db.all('SELECT * FROM edit_log').length, count)
    assert.equal(ops(h)[0]!.status, 'partial')
    assert.deepEqual(undo(h), { undone: 2, skipped: [{ itemId: id, field: null, reason: 'changed_after_create' }] })
    assert.equal(h.svc.get(id).text, '手机修改的正文')
    assert.ok(!h.db.get('SELECT 1 FROM mobile_tombstones WHERE item_id = ?', id))
  })

  test('B1 手机改状态或闭环无 edit_log：撤回跳过且 ops 显示 blocked', t => {
    for (const closed of [false, true]) {
      const h = harness(t)
      const { items } = h.rpc.dispatch('items.createDrafts', {
        drafts: [{ type: 'SITE_ISSUE', text: '问题', category: '安全', domain: 'work' }], ...envelope,
      }) as { items: Item[] }
      const item = items[0]!
      const stamp = item.statusUpdatedAtMs + 1000
      syncItem(h, item.id, closed ? {} : { canonical_status: 'FOLLOW_UP', status_updated_at_ms: stamp },
        closed ? [{ id: item.id, canonical_type: item.type, status_updated_at_ms: stamp, closed_at_ms: stamp, result: '手机闭环结果' }] : [])
      assert.equal(h.svc.get(item.id).status, closed ? 'DONE' : 'FOLLOW_UP')
      if (closed) assert.equal(h.svc.get(item.id).result, '手机闭环结果')
      assert.equal(ops(h)[0]!.status, 'blocked')
      assert.equal(ops(h)[0]!.canUndo, false)
      const before = snapshot(h.db)
      assert.deepEqual(undo(h), { undone: 0, skipped: [{ itemId: item.id, field: null, reason: 'changed_after_create' }] })
      assert.deepEqual(snapshot(h.db), before)
    }
  })

  test('B1 只同步照片且版本戳完全相同：仍跳过新建撤回', t => {
    const h = harness(t)
    const items = save(h)
    const item = items[0]!
    const result = syncItem(h, item.id, { photos: [`2026-02-02/原图/${item.id}/photo.jpg`] })
    assert.equal(result.updated, 1)
    assert.equal(h.svc.get(item.id).updatedAtMs, item.updatedAtMs)
    assert.equal(h.svc.get(item.id).statusUpdatedAtMs, item.statusUpdatedAtMs)
    assert.equal(h.svc.get(item.id).photos.length, 1)
    assert.deepEqual(undo(h), { undone: 2, skipped: [{ itemId: item.id, field: null, reason: 'changed_after_create' }] })
  })

  test('B1 已下行且手机未修改：仍可正常撤回', t => {
    const h = harness(t)
    const items = save(h)
    h.db.run('UPDATE sync_outbox SET delivered = 1')
    for (const it of items) {
      h.db.run('INSERT INTO mobile_counterparts (local_item_id, mobile_item_id, observed_at_ms, source) VALUES (?, ?, ?, ?)',
        it.id, it.id, h.clock.nowMs(), 'test-delivery')
      const result = syncItem(h, it.id)
      assert.equal(result.malformed.length, 0)
    }
    assert.equal(ops(h)[0]!.status, 'available')
    assert.deepEqual(undo(h), { undone: 3, skipped: [] })
  })

  test('B1 插入初值叠加本 op 后续审计：归属日期提醒优先级正确且允许撤回', t => {
    const h = harness(t)
    const { items } = h.rpc.dispatch('items.createDrafts', {
      drafts: [{ type: 'WORK_TASK', text: '初值', domain: 'daily', dueAt: '2026-02-10',
        planDate: '2026-02-03', remindAt: '2026-02-03T09:00:00+08:00', businessDate: '2026-01-31' }], ...envelope,
    }) as { items: Item[] }
    const id = items[0]!.id
    h.rpc.dispatch('items.patch', { id, priority: 'high', ...envelope })
    h.rpc.dispatch('items.setPlanDate', { id, date: '2026-02-05', ...envelope })
    syncItem(h, id)
    assert.equal(ops(h)[0]!.status, 'available')
    assert.deepEqual(undo(h), { undone: 1, skipped: [] })
  })

  test('B1 所有可见业务列无审计改值：新建撤回都跳过', t => {
    const changed = {
      canonical_type: 'WORK_NOTE', canonical_status: 'FOLLOW_UP', text: '新正文', result: '闭环结果',
      photos: '["remote.jpg"]', due_at: '2026-02-06', remind_at: '2026-02-06T01:00:00.000Z', category: '安全',
      business_date: '2026-01-01', domain: 'daily', my_day_date: '2026-02-09', priority: 'high', severity: 'high',
      note: '备注', tags: '["新标签"]', next_steps: '[{"id":"s1","text":"新增步骤","done":false}]',
      repeat_rule: '{"kind":"daily"}', closed_at_ms: 2000, closed_by: 'sj',
    }
    for (const [column, value] of Object.entries(changed)) {
      const h = harness(t)
      const { items } = h.rpc.dispatch('items.createDrafts', {
        drafts: [{ type: 'WORK_TASK', text: '初值', domain: 'work' }], ...envelope,
      }) as { items: Item[] }
      const id = items[0]!.id
      h.db.run(`UPDATE items SET ${column} = ? WHERE id = ?`, value, id)
      assert.equal(ops(h)[0]!.status, 'blocked', column)
      assert.deepEqual(undo(h), { undone: 0, skipped: [{ itemId: id, field: null, reason: 'changed_after_create' }] }, column)
    }
  })

  test('B1 新增非本 op 的 timeline 或步骤记录：跳过且不能因戳相同漏检', t => {
    for (const kind of ['timeline', 'steps']) {
      const h = harness(t)
      const items = save(h)
      const id = items[0]!.id
      if (kind === 'timeline') {
        h.db.run('INSERT INTO timeline (item_id, at_ms, action, content, event_id) VALUES (?, ?, ?, ?, ?)',
          id, h.clock.nowMs(), 'note', '手机补充记录', 'foreign-event')
      } else h.db.run('UPDATE items SET next_steps = ? WHERE id = ?', '[{"id":"sj-step","text":"手机步骤","done":false}]', id)
      assert.equal(ops(h)[0]!.status, 'partial')
      assert.deepEqual(undo(h), { undone: 2, skipped: [{ itemId: id, field: null, reason: 'changed_after_create' }] })
    }
  })

  test('B1 创建审计缺少初值时显式标不可撤，不能拿当前值冒充初值', t => {
    const h = harness(t)
    save(h)
    h.db.run("UPDATE edit_log SET result = ? WHERE op = 'create'", JSON.stringify({ provider: origin.provider, model: origin.model }))
    assert.equal(ops(h)[0]!.status, 'blocked')
    assert.equal(ops(h)[0]!.reason, 'missing_create_snapshot')
    const before = snapshot(h.db)
    assert.throws(() => undo(h), (e: unknown) => e instanceof RpcError && e.code === 'INTERNAL')
    assert.deepEqual(snapshot(h.db), before)
  })
})

describe('返工 r1：AI 参数边界', () => {
  test('I1 带信封清空安排日或 toggle 被拒，库和提醒不变', t => {
    const h = harness(t)
    const id = h.seed({ myDayDate: h.clock.today() })
    h.svc.patch(id, { remindAt: '2026-02-09T09:00:00+08:00' })
    const before = snapshot(h.db)
    forbidden(() => h.rpc.dispatch('items.setPlanDate', { id, date: null, ...envelope }))
    forbidden(() => h.rpc.dispatch('items.toggleMyDay', { id, ...envelope }))
    assert.deepEqual(snapshot(h.db), before)
  })

  test('I1 batch myDay 幂等加入今天：同日提醒跟随，例外日提醒保持', t => {
    for (const reminder of ['2026-02-01T09:00:00+08:00', '2026-02-09T09:00:00+08:00']) {
      const h = harness(t)
      const id = h.seed({ myDayDate: '2026-02-01' })
      h.svc.patch(id, { remindAt: reminder })
      h.rpc.dispatch('items.batch', { ids: [id], op: 'myDay', ...envelope })
      assert.equal(h.svc.get(id).myDayDate, h.clock.today())
      assert.equal(h.svc.get(id).remindAt, reminder.startsWith('2026-02-01') ? '2026-02-02T01:00:00.000Z' : '2026-02-09T01:00:00.000Z')
      const before = snapshot(h.db)
      h.rpc.dispatch('items.batch', { ids: [id], op: 'myDay', ...envelope })
      assert.deepEqual(snapshot(h.db), before)
    }
  })

  test('m3 越权参数 FORBIDDEN，合法权限内的参数格式错误 BAD_PARAMS', t => {
    const h = harness(t)
    const id = h.seed()
    const before = snapshot(h.db)
    forbidden(() => h.rpc.dispatch('items.patch', { id, priority: 'high', text: '越权正文', ...envelope }))
    for (const [name, params] of [
      ['items.patch', { id: 42, priority: 'high' }],
      ['items.setPlanDate', { id, date: 'wrong-date' }],
      ['items.createDrafts', { drafts: [{ ...drafts[0], text: 'x'.repeat(5001) }] }],
    ] as const) {
      assert.throws(() => h.rpc.dispatch(name, { ...params, ...envelope }), (e: unknown) => e instanceof RpcError && e.code === 'BAD_PARAMS')
    }
    assert.deepEqual(snapshot(h.db), before)
  })
})

describe('返工 r1：列表故障隔离与全部跳过', () => {
  test('m5 单个 op 审计损坏或字段不支持：该 op 带原因阻塞，其余照常列出', t => {
    for (const corruption of ['json', 'null', 'first-json', 'first-null', 'unsupported']) {
      const h = harness(t)
      save(h)
      const id = h.seed()
      // 优先级不再有 generated 版本行；用安排日独立版本覆盖伴生审计损坏。
      h.rpc.dispatch('items.patch', { id, priority: 'high', __ai: { ...origin, opId: 'broken-op' } })
      h.rpc.dispatch('items.setPlanDate', { id, date: '2026-02-03', __ai: { ...origin, opId: 'broken-op' } })
      if (corruption === 'unsupported') h.db.run("UPDATE edit_log SET field = 'futureField' WHERE batch_id = ? AND field = 'priority'", 'broken-op')
      else h.db.run('UPDATE edit_log SET result = ? WHERE batch_id = ? AND field = ?',
        corruption.endsWith('null') ? null : 'not-json', 'broken-op', corruption.startsWith('first-') ? 'priority' : 'myDayUpdatedAtMs')
      const before = snapshot(h.db)
      const list = ops(h)
      assert.equal(list.length, 2)
      const broken = list.find(op => op.opId === 'broken-op')!
      assert.equal(broken.status, 'blocked')
      assert.equal(broken.canUndo, false)
      assert.equal(broken.reason, corruption === 'unsupported' ? 'unsupported_field' : 'invalid_audit')
      if (corruption.startsWith('first-')) {
        assert.equal(broken.provider, null)
        assert.equal(broken.model, null)
      }
      assert.equal(list.find(op => op.opId === origin.opId)!.status, 'available')
      assert.deepEqual(snapshot(h.db), before)
    }
  })

  test('m5 审计旧值不合法时标记不可撤，不能在执行时才失败', t => {
    for (const field of ['priority', 'remindAt']) {
      const h = harness(t)
      const id = h.seed({ myDayDate: '2026-02-01' })
      if (field === 'priority') h.rpc.dispatch('items.patch', { id, priority: 'high', ...envelope })
      else {
        h.svc.patch(id, { remindAt: '2026-02-01T09:00:00+08:00' })
        h.rpc.dispatch('items.setPlanDate', { id, date: '2026-02-03', ...envelope })
      }
      h.db.run('UPDATE edit_log SET old_value = ? WHERE source = ? AND field = ?', field === 'priority' ? null : 'bad-reminder', 'ai', field)
      assert.equal(ops(h)[0]!.status, 'blocked')
      assert.equal(ops(h)[0]!.reason, 'invalid_audit')
      const before = snapshot(h.db)
      assert.throws(() => undo(h), (e: unknown) => e instanceof RpcError && e.code === 'INTERNAL')
      assert.deepEqual(snapshot(h.db), before)
    }
  })

  test('m6 全部字段跳过不写完成标记；人工改回 AI 值仍保留人工决定', t => {
    const h = harness(t)
    const id = h.seed({ myDayDate: '2026-02-01' })
    h.rpc.dispatch('items.setPlanDate', { id, date: '2026-02-02', ...envelope })
    h.svc.setPlanDate(id, '2026-02-03')
    const before = snapshot(h.db)
    const revision = h.svc.revision
    const broadcasts = [...h.broadcasts]
    assert.deepEqual(undo(h), { undone: 0, skipped: [{ itemId: id, field: 'myDayDate', reason: 'value_changed' }] })
    assert.deepEqual(snapshot(h.db), before)
    assert.equal(h.svc.revision, revision)
    assert.deepEqual(h.broadcasts, broadcasts)
    assert.equal(ops(h)[0]!.status, 'blocked')
    h.svc.setPlanDate(id, '2026-02-02')
    assert.equal(ops(h)[0]!.status, 'blocked')
    assert.deepEqual(undo(h), { undone: 0, skipped: [{ itemId: id, field: 'myDayDate', reason: 'value_changed' }] })
    assert.equal(h.svc.get(id).myDayDate, '2026-02-02')
    assert.equal(ops(h)[0]!.status, 'blocked')
  })

  test('m6 同步改过的新建全部跳过不写标记，手机恢复初值后仍可撤回', t => {
    const h = harness(t)
    const items = save(h)
    for (const it of items) syncItem(h, it.id, { text: '手机改过', updated_at_ms: it.updatedAtMs + 1000 })
    const before = snapshot(h.db)
    assert.equal(undo(h).undone, 0)
    assert.deepEqual(snapshot(h.db), before)
    assert.equal(ops(h)[0]!.status, 'blocked')
    for (const it of items) syncItem(h, it.id, { text: it.text, updated_at_ms: it.updatedAtMs + 2000 })
    assert.equal(ops(h)[0]!.status, 'available')
    assert.deepEqual(undo(h), { undone: 3, skipped: [] })
  })
})

describe('返工 r2：跨调用审计连续性与安排日边界', () => {
  for (const [method, name] of [
    ['items.setPlanDate', 'R1 同步改提醒后同 op setPlanDate：旧值不连续，跳过新建撤回'],
    ['items.batch', 'R1 同步改提醒后同 op batch myDay：旧值不连续，跳过新建撤回'],
  ] as const) {
    test(name, t => {
      const h = harness(t)
      const { items } = h.rpc.dispatch('items.createDrafts', {
        drafts: [{ type: 'WORK_TASK', text: '提醒连续性', domain: 'work',
          planDate: '2026-02-03', remindAt: '2026-02-03T09:00:00+08:00' }], ...envelope,
      }) as { items: Item[] }
      const item = items[0]!
      const synced = syncItem(h, item.id, {
        remind_at: '2026-02-03T15:00:00+08:00', remind_updated_at_ms: item.remindUpdatedAtMs! + 1000,
      })
      assert.equal(synced.updated, 1)
      assert.equal(ops(h)[0]!.status, 'blocked')
      const date = method === 'items.batch' ? h.clock.today() : '2026-02-05'
      h.rpc.dispatch(method, method === 'items.batch'
        ? { ids: [item.id], op: 'myDay', ...envelope }
        : { id: item.id, date, ...envelope })
      assert.equal(h.svc.get(item.id).myDayDate, date)
      assert.equal(h.svc.get(item.id).remindAt, `${date}T07:00:00.000Z`)
      assert.equal(ops(h)[0]!.status, 'blocked')
      assert.equal(ops(h)[0]!.canUndo, false)
      const before = snapshot(h.db)
      assert.deepEqual(undo(h), { undone: 0, skipped: [{ itemId: item.id, field: null, reason: 'changed_after_create' }] })
      assert.deepEqual(snapshot(h.db), before)
      assert.equal(h.svc.get(item.id).text, '提醒连续性')
      assert.ok(!h.db.get('SELECT 1 FROM mobile_tombstones WHERE item_id = ?', item.id))
    })
  }

  test('R2 AI 安排日早于服务层今天：FORBIDDEN，库、提醒、revision 和广播零改变', t => {
    const h = harness(t)
    h.clock.setDay('2026-03-01')
    const id = h.seed({ myDayDate: '2026-03-02' })
    h.svc.patch(id, { remindAt: '2026-03-02T09:00:00+08:00' })
    const before = snapshot(h.db)
    const revision = h.svc.revision
    const broadcasts = [...h.broadcasts]
    forbidden(() => h.rpc.dispatch('items.setPlanDate', { id, date: '2026-02-28', ...envelope }))
    assert.deepEqual(snapshot(h.db), before)
    assert.equal(h.svc.revision, revision)
    assert.deepEqual(h.broadcasts, broadcasts)
  })

  test('R2 AI 今天和明天可以安排，同日提醒跟随，用注入的业务日判定', t => {
    for (const date of ['2026-03-01', '2026-03-02']) {
      const h = harness(t)
      h.clock.setDay('2026-03-01')
      const id = h.seed({ myDayDate: '2026-03-03' })
      h.svc.patch(id, { remindAt: '2026-03-03T09:00:00+08:00' })
      h.rpc.dispatch('items.setPlanDate', { id, date, ...envelope })
      assert.equal(h.svc.get(id).myDayDate, date)
      assert.equal(h.svc.get(id).remindAt, `${date}T01:00:00.000Z`)
      assert.equal(ops(h)[0]!.status, 'available')
    }
  })

  test('R2 batch myDay 固定用服务层今天，夹带过去日期被拒且零写入', t => {
    const h = harness(t)
    h.clock.setDay('2026-03-01')
    const id = h.seed({ myDayDate: '2026-02-28' })
    h.svc.patch(id, { remindAt: '2026-02-28T09:00:00+08:00' })
    const before = snapshot(h.db)
    forbidden(() => h.rpc.dispatch('items.batch', { ids: [id], op: 'myDay', date: '2026-02-28', ...envelope }))
    assert.deepEqual(snapshot(h.db), before)
    const result = h.rpc.dispatch('items.batch', { ids: [id], op: 'myDay', ...envelope }) as { done: string[]; failed: unknown[] }
    assert.deepEqual(result.done, [id])
    assert.deepEqual(result.failed, [])
    assert.equal(h.svc.get(id).myDayDate, h.clock.today())
    assert.equal(h.svc.get(id).remindAt, '2026-03-01T01:00:00.000Z')
  })

  test('R2 人工仍可安排昨天或清空安排日，审计来源 ui', t => {
    const h = harness(t)
    h.clock.setDay('2026-03-01')
    const id = h.seed({ myDayDate: '2026-03-02' })
    h.svc.patch(id, { remindAt: '2026-03-02T09:00:00+08:00' })
    h.rpc.dispatch('items.setPlanDate', { id, date: '2026-02-28' })
    assert.equal(h.svc.get(id).myDayDate, '2026-02-28')
    assert.equal(h.svc.get(id).remindAt, '2026-02-28T01:00:00.000Z')
    h.rpc.dispatch('items.setPlanDate', { id, date: null })
    assert.equal(h.svc.get(id).myDayDate, undefined)
    assert.equal(h.svc.get(id).remindAt, undefined)
    assert.ok(h.db.all<{ source: string }>('SELECT source FROM edit_log').every(row => row.source === 'ui'))
  })
})

describe('返工 r2：列表异常与独立编辑审计守卫', () => {
  test('R3 ai.ops 非审计异常照常 INTERNAL，不吞成 blocked，不泄露异常原文', t => {
    const h = harness(t)
    save(h)
    const before = snapshot(h.db)
    const realAll = h.db.all.bind(h.db)
    const fault = t.mock.method(h.db, 'all', (...args: Parameters<Db['all']>) => {
      if (args[0].includes('FROM timeline WHERE item_id')) throw new Error('disk I/O error')
      return realAll(...args)
    })
    try {
      assert.throws(() => ops(h), (e: unknown) => e instanceof RpcError && e.code === 'INTERNAL' && e.message === '内部错误')
    } finally { fault.mock.restore() }
    assert.deepEqual(snapshot(h.db), before)
    assert.equal(ops(h)[0]!.status, 'available')
  })

  test('R4 仅新增其他批次 edit_log，不改事项或 timeline：新建撤回仍跳过', t => {
    const h = harness(t)
    const { items } = h.rpc.dispatch('items.createDrafts', {
      drafts: [{ type: 'WORK_TASK', text: '独立审计', domain: 'work' }], ...envelope,
    }) as { items: Item[] }
    const id = items[0]!.id
    const itemBefore = h.db.get('SELECT * FROM items WHERE id = ?', id)
    const timelinesBefore = h.db.all('SELECT * FROM timeline WHERE item_id = ?', id)
    h.db.run(`INSERT INTO edit_log (at_ms, source, item_id, field, op, old_value, new_value, batch_id)
      VALUES (?, 'ui', ?, 'priority', 'set', 'normal', 'normal', 'audit-only-batch')`, h.clock.nowMs(), id)
    assert.deepEqual(h.db.get('SELECT * FROM items WHERE id = ?', id), itemBefore)
    assert.deepEqual(h.db.all('SELECT * FROM timeline WHERE item_id = ?', id), timelinesBefore)
    assert.equal(ops(h)[0]!.status, 'blocked')
    assert.equal(ops(h)[0]!.canUndo, false)
    const before = snapshot(h.db)
    assert.deepEqual(undo(h), { undone: 0, skipped: [{ itemId: id, field: null, reason: 'changed_after_create' }] })
    assert.deepEqual(snapshot(h.db), before)
    assert.equal(h.svc.get(id).text, '独立审计')
  })
})
