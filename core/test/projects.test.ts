import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeHarness, countRows } from './helpers.ts'
import { ProjectService } from '../src/service/projects.ts'
import { DomainError } from '../src/domain/item.ts'
import { Rpc, RpcError } from '../src/rpc.ts'
import { FilterService } from '../src/service/filters.ts'
import { TemplateService } from '../src/service/templates.ts'
import { ingestUplink } from '../src/sync/ingest.ts'
import { ingestV2 } from '../src/sync/v2-ingest.ts'
import { buildDownlink } from '../src/sync/export.ts'
import { parseCapabilities } from '../src/sync/protocol.ts'
import { ownCapabilities } from '../src/sync/v2-protocol.ts'
import { compatible, snapshot, v2Harness } from './v2-harness.ts'
import { buildExport } from '../src/service/export-file.ts'
import { createProjectServices } from '../../main/src/project-wiring.ts'
import type { ItemCreateBaseline, ItemTx } from '../src/service/items.ts'

const ai = { opId: 'project-ai', provider: 'test', model: 'test' }
function setup() {
  const h = makeHarness()
  let n = 0
  const projects = new ProjectService({ db: h.db, clock: h.clock, newId: () => `project-${++n}` })
  return { ...h, projects }
}
const badField = (e: unknown) => e instanceof DomainError && e.code === 'BAD_FIELD'

function createUiBatch(h: ReturnType<typeof setup>) {
  const project = h.projects.create('拆分工程')
  const audit = { source: 'ui' as const, batchId: 'ui-split' }
  const baselines: Record<string, ItemCreateBaseline> = {}
  const ids = h.db.tx(() => h.svc.inTx(tx => ['甲', '乙'].map(text => {
    const { item, baseline } = tx.create({ type: 'WORK_TASK', text, domain: 'daily', note: '初值', tags: ['拆分'] }, audit)
    baselines[item.id] = baseline
    tx.setProject(item.id, project.id, audit)
    return item.id
  })))
  assert.equal(h.svc.revision, 0)
  h.svc.markCommitted()
  return { ids, baselines, audit, project }
}

function undoUiBatch(h: ReturnType<typeof setup>, baselines: Record<string, ItemCreateBaseline>) {
  const result = h.db.tx(() => h.svc.inTx(tx => tx.applyUndo(
    tx.planUndo('ui-split', { source: 'ui', baselines }),
    { source: 'ui', batchId: 'ui-split-undo' }, { marker: 'none' },
  )))
  if (result.undone) h.svc.markCommitted()
  return result
}

test('UI 批次撤销：同事务建两条与绑定、返回初值、无 AI marker、每批 revision 只涨一次', () => {
  const h = setup()
  try {
    const { ids, baselines } = createUiBatch(h)
    assert.equal(h.svc.revision, 1)
    assert.equal(countRows(h.db, 'item_projects'), 2)
    assert.equal(baselines[ids[0]!]!.projectId, null)
    assert.equal(baselines[ids[0]!]!.note, null) // 和 AI initial 一样，是创建后初始化写入前的快照。
    assert.ok(h.db.all<{ result: string | null }>("SELECT result FROM edit_log WHERE source='ui'").every(r => r.result === null))
    assert.deepEqual(undoUiBatch(h, baselines), { undone: 2, skipped: [] })
    assert.equal(h.svc.revision, 2)
    assert.equal(countRows(h.db, 'items'), 0)
    assert.equal(countRows(h.db, 'item_projects'), 0)
    assert.equal(h.db.all("SELECT * FROM edit_log WHERE op='delete' AND source='ui' AND batch_id='ui-split-undo'").length, 2)
    assert.equal(h.db.all("SELECT * FROM sync_outbox WHERE event='delete'").length, 2)
    assert.equal(h.db.all("SELECT * FROM meta WHERE k LIKE 'ai.undo:%'").length, 0)
  } finally { h.db.close() }
})

test('UI 批次撤销：其他 UI 或 AI 批次改后改回同值仍保护，只删除未改事项', () => {
  for (const source of ['ui', 'ai'] as const) {
    const h = setup()
    try {
      const { ids, baselines, project } = createUiBatch(h)
      h.db.tx(() => h.svc.inTx(tx => {
        const audit = source === 'ui' ? { source, batchId: 'later-ui' }
          : { source, batchId: 'later-ai', provider: 'test', model: 'test' }
        tx.setProject(ids[0]!, null, audit)
        tx.setProject(ids[0]!, project.id, audit)
      }))
      h.svc.markCommitted()
      assert.deepEqual(undoUiBatch(h, baselines), { undone: 1,
        skipped: [{ itemId: ids[0], field: null, reason: 'changed_after_create' }] })
      assert.equal(h.svc.get(ids[0]!).text, '甲')
      assert.equal(countRows(h.db, 'items'), 1)
    } finally { h.db.close() }
  }
})

test('UI 批次撤销：手机直接改列无 edit_log 时保护，maintenance 审计不阻止未改事项', () => {
  const h = setup()
  try {
    const { ids, baselines } = createUiBatch(h)
    const before = countRows(h.db, 'edit_log')
    h.db.run("UPDATE items SET text='手机修改' WHERE id=?", ids[0]!)
    assert.equal(countRows(h.db, 'edit_log'), before)
    h.db.run("INSERT INTO edit_log (at_ms,source,item_id,field,op,batch_id) VALUES (1,'maintenance',?,'text','set','maintenance')", ids[1]!)
    assert.deepEqual(undoUiBatch(h, baselines), { undone: 1,
      skipped: [{ itemId: ids[0], field: null, reason: 'changed_after_create' }] })
    assert.equal(h.svc.get(ids[0]!).text, '手机修改')
  } finally { h.db.close() }
})

test('UI 批次撤销：缺 baseline 按事项跳过且绝不删除；全部缺失也不写 marker', () => {
  const h = setup()
  try {
    const { ids, baselines } = createUiBatch(h)
    delete baselines[ids[0]!]
    assert.deepEqual(undoUiBatch(h, baselines), { undone: 1,
      skipped: [{ itemId: ids[0], field: null, reason: 'missing_create_snapshot' }] })
    assert.equal(h.svc.get(ids[0]!).text, '甲')
    h.db.tx(() => h.svc.inTx(tx => {
      const plan = tx.planUndo('ui-split', { source: 'ui' })
      assert.deepEqual(plan.actions, [])
      assert.equal(plan.skipped.find(s => s.itemId === ids[0])!.reason, 'missing_create_snapshot')
      assert.equal(tx.applyUndo(plan, { source: 'ui', batchId: 'no-baselines' }, { marker: 'none' }).undone, 0)
    }))
    assert.equal(countRows(h.db, 'items'), 1)
    assert.equal(h.db.all("SELECT * FROM meta WHERE k LIKE 'ai.undo:%'").length, 0)
  } finally { h.db.close() }
})

test('事务撤销接口：UI 空批次 NOT_FOUND、过期计划拒绝，AI 返回的 baseline 等于 initial', () => {
  const h = setup()
  try {
    h.db.tx(() => h.svc.inTx(tx => {
      assert.throws(() => tx.planUndo('empty-ui', { source: 'ui' }), (e: unknown) => e instanceof DomainError && e.code === 'NOT_FOUND')
      const p = h.projects.create('AI 工程')
      const created = tx.create({ type: 'WORK_TASK', text: 'AI', projectId: p.id }, { source: 'ai', batchId: ai.opId, provider: 'test', model: 'test' })
      const result = h.db.get<{ result: string }>("SELECT result FROM edit_log WHERE op='create' AND item_id=?", created.item.id)!.result
      assert.deepEqual(created.baseline, JSON.parse(result).initial)
    }))
    const { ids, baselines, project } = createUiBatch(h)
    h.db.tx(() => h.svc.inTx((tx: ItemTx) => {
      const plan = tx.planUndo('ui-split', { source: 'ui', baselines })
      tx.setProject(ids[0]!, null, { source: 'ui', batchId: 'later' })
      assert.throws(() => tx.applyUndo(plan, { source: 'ui', batchId: 'undo' }, { marker: 'none' }), badField)
      tx.setProject(ids[0]!, project.id, { source: 'ui', batchId: 'later' })
    }))
    assert.equal(h.svc.undoAi(ai.opId).undone, 1)
  } finally { h.db.close() }
})

test('projects: 增改删、名称规范化、未归档重名、归档与恢复冲突，不写审计', () => {
  const h = setup()
  try {
    const a = h.projects.create(' Alpha ')
    assert.equal(a.name, 'Alpha')
    assert.throws(() => h.projects.create(' alpha '), badField)
    assert.throws(() => h.projects.create('  '), badField)
    assert.throws(() => h.projects.create('字'.repeat(61)), badField)
    h.projects.rename(a.id, 'Beta')
    h.projects.archive(a.id)
    assert.equal(h.projects.list().length, 0)
    const b = h.projects.create('BETA')
    assert.throws(() => h.projects.unarchive(a.id), badField)
    h.projects.remove(b.id)
    h.projects.unarchive(a.id)
    assert.equal(h.projects.list()[0]!.name, 'Beta')
    assert.equal(h.projects.list()[0]!.noteCount, 0)
    h.projects.remove(a.id)
    assert.equal(h.projects.revision, 7)
    assert.equal(countRows(h.db, 'edit_log'), 0)
  } finally { h.db.close() }
})

test('projects: 引用计数、不能删除有事项引用的工程、归档后禁止新绑定', () => {
  const h = setup()
  try {
    const a = h.projects.create('工程甲'), id = h.seed()
    h.svc.setProject(id, a.id)
    assert.equal(h.projects.list()[0]!.itemCount, 1)
    assert.throws(() => h.projects.remove(a.id), (e: unknown) => badField(e) && /1 条事项/.test((e as Error).message))
    h.projects.archive(a.id)
    assert.throws(() => h.svc.setProject(h.seed(), a.id), badField)
    assert.throws(() => h.svc.create({ type: 'WORK_TASK', text: '无效', projectId: a.id }), badField)
    assert.equal(h.projects.list({ includeArchived: true })[0]!.itemCount, 1)
    h.svc.setProject(id, null)
    h.projects.remove(a.id)
  } finally { h.db.close() }
})

test('setProject: 仅写绑定与 edit_log，逐列保持 items、出箱、时间线，不变值 NO_CHANGE', () => {
  const h = setup()
  try {
    const a = h.projects.create('工程甲'), id = h.seed()
    const before = h.db.get('SELECT * FROM items WHERE id=?', id)
    const outbox = h.db.all('SELECT * FROM sync_outbox'), timeline = h.db.all('SELECT * FROM timeline')
    h.svc.setProject(id, a.id)
    assert.deepEqual(h.db.get('SELECT * FROM items WHERE id=?', id), before)
    assert.deepEqual(h.db.all('SELECT * FROM sync_outbox'), outbox)
    assert.deepEqual(h.db.all('SELECT * FROM timeline'), timeline)
    assert.deepEqual({ ...h.db.get('SELECT field,source,old_value,new_value FROM edit_log') },
      { field: 'projectId', source: 'ui', old_value: null, new_value: a.id })
    assert.throws(() => h.svc.setProject(id, a.id), (e: unknown) => e instanceof DomainError && e.code === 'NO_CHANGE')
    assert.equal(h.svc.revision, 1)
    h.svc.setProject(id, null)
    assert.equal(countRows(h.db, 'item_projects'), 0)
  } finally { h.db.close() }
})

test('create: 同事务绑定工程，AI initial 包含 projectId，未改动时可撤回删除', () => {
  const h = setup()
  try {
    const a = h.projects.create('工程甲')
    const { item } = h.svc.create({ type: 'WORK_TASK', text: '任务', projectId: a.id }, ai)
    const log = h.db.get<{ result: string }>("SELECT result FROM edit_log WHERE op='create'")!
    assert.equal(JSON.parse(log.result).initial.projectId, a.id)
    assert.equal(h.projects.bindings()[item.id], a.id)
    assert.equal(h.svc.undoAi(ai.opId).undone, 1)
    assert.equal(countRows(h.db, 'item_projects'), 0)
  } finally { h.db.close() }
})

test('AI 新建后人工挂工程：撤回跳过 changed_after_create，aiOps blocked', () => {
  const h = setup()
  try {
    const a = h.projects.create('工程甲'), { item } = h.svc.create({ type: 'WORK_TASK', text: '任务' }, ai)
    h.svc.setProject(item.id, a.id)
    assert.equal(h.svc.aiOps()[0]!.status, 'blocked')
    assert.deepEqual(h.svc.undoAi(ai.opId), { undone: 0, skipped: [{ itemId: item.id, field: null, reason: 'changed_after_create' }] })
  } finally { h.db.close() }
})

test('AI 改工程：撤回恢复旧绑定（允许恢复已归档工程），不动出箱与事项列', () => {
  const h = setup()
  try {
    const a = h.projects.create('工程甲'), b = h.projects.create('工程乙'), id = h.seed()
    h.svc.setProject(id, a.id)
    h.svc.setProject(id, b.id, ai)
    h.projects.archive(a.id)
    const before = h.db.get('SELECT * FROM items WHERE id=?', id)
    assert.equal(h.svc.aiOps()[0]!.status, 'available')
    assert.equal(h.svc.undoAi(ai.opId).undone, 1)
    assert.equal(h.projects.bindings()[id], a.id)
    assert.deepEqual(h.db.get('SELECT * FROM items WHERE id=?', id), before)
    assert.equal(countRows(h.db, 'timeline'), 0)
    assert.equal(countRows(h.db, 'sync_outbox'), 0)
    assert.equal(h.svc.aiOps()[0]!.status, 'undone')
    assert.equal(h.svc.undoAi(ai.opId).alreadyUndone, true)
  } finally { h.db.close() }
})

test('AI 改工程后人工再改（含改回同值）：撤回跳过 value_changed', () => {
  const h = setup()
  try {
    const a = h.projects.create('工程甲'), id = h.seed()
    h.svc.setProject(id, a.id, ai)
    h.svc.setProject(id, null)
    h.svc.setProject(id, a.id)
    assert.equal(h.svc.aiOps()[0]!.status, 'blocked')
    assert.deepEqual(h.svc.undoAi(ai.opId).skipped, [{ itemId: id, field: 'projectId', reason: 'value_changed' }])
  } finally { h.db.close() }
})

test('inTx: 多条新建与绑定、批次撤回，提交后只涨一次 revision；异常全部回滚', () => {
  const h = setup()
  try {
    const a = h.projects.create('工程甲')
    const audit = { source: 'ai' as const, batchId: ai.opId, provider: ai.provider, model: ai.model }
    assert.throws(() => h.svc.inTx(() => undefined), badField)
    h.db.tx(() => h.svc.inTx(tx => {
      tx.create({ type: 'WORK_TASK', text: '甲', projectId: a.id }, audit)
      const { item: b } = tx.create({ type: 'WORK_TASK', text: '乙' }, audit)
      tx.setProject(b.id, a.id, audit)
      assert.equal(h.svc.revision, 0)
    }))
    h.svc.markCommitted()
    assert.equal(h.svc.revision, 1)
    assert.equal(countRows(h.db, 'item_projects'), 2)
    h.db.tx(() => h.svc.inTx(tx => {
      const plan = tx.planUndo(ai.opId)
      assert.equal(tx.applyUndo(plan, { source: 'ui', batchId: 'undo-batch' }).undone, 2)
    }))
    h.svc.markCommitted()
    assert.equal(h.svc.revision, 2)
    const tables = ['items', 'item_projects', 'edit_log', 'timeline', 'sync_outbox', 'meta']
    const before = tables.map(t => h.db.all(`SELECT * FROM ${t}`))
    assert.throws(() => h.db.tx(() => h.svc.inTx(tx => {
      tx.create({ type: 'WORK_TASK', text: '回滚', projectId: a.id }, { source: 'ui', batchId: 'rollback' })
      throw new Error('rollback')
    })), /rollback/)
    assert.deepEqual(tables.map(t => h.db.all(`SELECT * FROM ${t}`)), before)
    assert.equal(h.svc.revision, 2)
  } finally { h.db.close() }
})

test('projects: 统计未删除笔记，回收站不计数但外键引用仍拒绝删除', () => {
  const h = setup()
  try {
    const p = h.projects.create('工程甲')
    const hash = 'a'.repeat(64)
    h.db.run(`INSERT INTO note_template_snapshots (def_hash,template_id,format,name,definition,captured_at_ms) VALUES (?,'t',1,'模板','{}',1)`, hash)
    h.db.run(`INSERT INTO notes (id,template_id,def_hash,title,project_id,business_date,created_at_ms,updated_at_ms,created_by)
      VALUES ('note','t',?,'笔记',?,'2026-10-01',1,1,'ui')`, hash, p.id)
    assert.equal(h.projects.list()[0]!.noteCount, 1)
    assert.throws(() => h.projects.remove(p.id), (e: unknown) => badField(e) && /1 条笔记/.test((e as Error).message))
    h.db.run('UPDATE notes SET trashed_at_ms=2,purge_after_ms=3 WHERE id=?', 'note')
    assert.equal(h.projects.list()[0]!.noteCount, 0)
    assert.throws(() => h.projects.remove(p.id), (e: unknown) => badField(e) && /1 条笔记/.test((e as Error).message))
  } finally { h.db.close() }
})

test('inTx: 绑定失败整批回滚、不涨 revision，失效 tx 与事务中 markCommitted 被拒', () => {
  const h = setup()
  try {
    let escaped: import('../src/service/items.ts').ItemTx | undefined
    assert.throws(() => h.db.tx(() => h.svc.inTx(tx => {
      escaped = tx
      const { item: it } = tx.create({ type: 'WORK_TASK', text: '回滚' }, { source: 'ui', batchId: 'tx' })
      tx.setProject(it.id, 'missing', { source: 'ui', batchId: 'tx' })
    })), badField)
    assert.equal(countRows(h.db, 'items'), 0)
    assert.equal(countRows(h.db, 'edit_log'), 0)
    assert.equal(countRows(h.db, 'sync_outbox'), 0)
    assert.equal(h.svc.revision, 0)
    h.db.tx(() => {
      assert.throws(() => escaped!.create({ type: 'WORK_TASK', text: '逃逸' }, { source: 'ui', batchId: 'tx' }), badField)
      assert.throws(() => h.svc.markCommitted(), badField)
    })
  } finally { h.db.close() }
})

test('AI 工程撤回：清空绑定、连续改工程、旧工程已删除、混合批次 partial', () => {
  const h = setup()
  try {
    const a = h.projects.create('工程甲'), b = h.projects.create('工程乙'), id = h.seed(), second = h.seed()
    h.svc.setProject(id, a.id, ai)
    h.svc.setProject(id, b.id, ai)
    h.svc.setProject(second, b.id, ai)
    h.svc.setProject(second, null)
    assert.equal(h.svc.aiOps()[0]!.status, 'partial')
    assert.equal(h.svc.undoAi(ai.opId).undone, 2)
    assert.equal(h.projects.bindings()[id], undefined)
    const otherAi = { ...ai, opId: 'other' }
    h.svc.setProject(id, a.id)
    h.svc.setProject(id, b.id, otherAi)
    h.projects.remove(a.id)
    assert.equal(h.svc.undoAi(otherAi.opId).skipped[0]!.reason, 'value_changed')
  } finally { h.db.close() }
})

test('inTx: 撤回计划过期拒绝，applyUndo 写入故障全部回滚且可重试', () => {
  const h = setup()
  try {
    const p = h.projects.create('工程甲'), id = h.seed()
    h.svc.setProject(id, p.id, ai)
    h.db.tx(() => h.svc.inTx(tx => {
      const plan = tx.planUndo(ai.opId)
      tx.setProject(id, null, { source: 'ui', batchId: 'later' })
      assert.throws(() => tx.applyUndo(plan, { source: 'ui', batchId: 'undo' }), badField)
    }))
    const freshAi = { ...ai, opId: 'fresh' }
    h.svc.setProject(id, p.id, freshAi)
    const revision = h.svc.revision
    h.db.exec("CREATE TRIGGER fail_project_undo BEFORE INSERT ON edit_log WHEN NEW.source='ui' BEGIN SELECT RAISE(ABORT,'injected failure'); END")
    assert.throws(() => h.svc.undoAi(freshAi.opId), /injected failure/)
    assert.equal(h.projects.bindings()[id], p.id)
    assert.equal(h.svc.revision, revision)
    assert.equal(h.svc.aiOps()[0]!.status, 'available')
    h.db.exec('DROP TRIGGER fail_project_undo')
    assert.equal(h.svc.undoAi(freshAi.opId).undone, 1)
  } finally { h.db.close() }
})

const mobileItem = (id: string, extra: Record<string, unknown> = {}) => ({
  id, canonical_type: 'WORK_TASK', canonical_status: 'OPEN', text: '手机事项', business_date: '2026-10-01',
  created_by: 'sj', created_at_ms: 1000, updated_at_ms: 1000, status_updated_at_ms: 1000, ...extra,
})

test('同步 v2：手机改 domain 保留绑定、手机新建未分配、手机删除随外键清绑定', () => {
  const h = v2Harness()
  try {
    const projects = new ProjectService({ db: h.db, clock: h.clock, newId: () => 'project-mobile' })
    const p = projects.create('工程甲'), id = h.seed()
    h.svc.setProject(id, p.id)
    const deps = { db: h.db, nowMs: () => h.clock.nowMs(), today: () => '2026-10-01' }
    const result = ingestV2(deps, snapshot('project-domain', 'session-original', { items: [mobileItem(id, {
      domain: 'daily', domain_updated_at_ms: 5000, domain_updated_by: 'sj',
    }), mobileItem('new-mobile')] }))
    assert.equal(result.malformed.length, 0)
    assert.equal(h.svc.get(id).domain, 'daily')
    assert.equal(projects.bindings()[id], p.id)
    assert.equal(projects.bindings()['new-mobile'], undefined)
    const deleted = ingestV2(deps, snapshot('project-delete', 'session-original', { tombstones: [{ item_id: id, deleted_at_ms: h.clock.nowMs() }] }))
    assert.equal(deleted.tombstoned, 1)
    assert.equal(projects.bindings()[id], undefined)
  } finally { h.db.close() }
})

test('同步 1.1：手机新建未分配，手机删除随外键清绑定', () => {
  const h = setup()
  try {
    const p = h.projects.create('工程甲'), id = h.seed()
    h.svc.setProject(id, p.id)
    const result = ingestUplink({ db: h.db, nowMs: () => h.clock.nowMs(), today: () => h.clock.today() }, compatible({
      items: [mobileItem('mobile-legacy')], tombstones: [{ item_id: id, deleted_at_ms: h.clock.nowMs() }],
    }))
    assert.equal(result.inserted, 1)
    assert.equal(result.tombstoned, 1)
    assert.deepEqual(h.projects.bindings(), {})
  } finally { h.db.close() }
})

test('RPC：全部工程方法 local-only 且非 AI，远程 items.list/get 与 1.1/v2/文件导出不含工程', () => {
  const h = v2Harness()
  try {
    const projects = new ProjectService({ db: h.db, clock: h.clock, newId: () => 'project-private' })
    const rpc = new Rpc({ items: h.svc, projects, filters: new FilterService(h.db, () => 'f'),
      templates: new TemplateService(h.db, () => 't'), sync: null, saveFile: null, remote: null })
    const p = rpc.dispatch('projects.create', { name: '绝密工程名' }) as { id: string }
    const { item } = h.svc.create({ type: 'WORK_TASK', text: '普通事项', projectId: p.id })
    const before = JSON.stringify(h.svc.list()), beforeGet = JSON.stringify(h.svc.get(item.id))
    for (const method of ['projects.list', 'projects.create', 'projects.rename', 'projects.archive', 'projects.unarchive', 'projects.remove', 'projects.bindings', 'items.setProject']) {
      assert.throws(() => rpc.dispatch(method, {}, 'remote'), (e: unknown) => e instanceof RpcError && e.code === 'FORBIDDEN')
    }
    assert.throws(() => rpc.dispatch('items.setProject', { itemId: item.id, projectId: p.id, ai }), (e: unknown) => e instanceof RpcError && e.code === 'BAD_PARAMS')
    assert.equal(JSON.stringify(rpc.dispatch('items.list', {}, 'remote')), before)
    assert.equal(JSON.stringify(rpc.dispatch('items.get', { id: item.id }, 'remote')), beforeGet)
    h.svc.setProject(item.id, null)
    assert.equal(JSON.stringify(h.svc.list()), before)
    assert.equal(JSON.stringify(h.svc.get(item.id)), beforeGet)
    h.svc.setProject(item.id, p.id)
    for (const session of [undefined, h.session]) {
      const wire = buildDownlink({ db: h.db, nowMs: () => h.clock.nowMs(), caps: parseCapabilities(ownCapabilities()), session })
      assert.ok(wire.envelope.events.length > 0)
      assert.doesNotMatch(JSON.stringify(wire), /project|绝密工程名/i)
    }
    for (const format of ['json', 'csv', 'markdown'] as const) assert.doesNotMatch(buildExport(h.svc.list(), format, h.clock.today()).content, /project|绝密工程名/i)
    assert.equal((rpc.dispatch('projects.bindings', {}) as Record<string, string>)[item.id], p.id)
  } finally { h.db.close() }
})

test('project-wiring: 工程管理和事项绑定使合成版本各自增长', () => {
  const h = setup()
  try {
    const extra = createProjectServices({ db: h.db, clock: h.clock, newId: () => 'wired', userDataDir: '', openPath: async () => {}, notifyChanged: () => {} })
    assert.equal(extra.revision(), 0)
    const p = extra.services.projects!.create('接线工程')
    assert.equal(extra.revision() + h.svc.revision, 1)
    h.svc.setProject(h.seed(), p.id)
    assert.equal(extra.revision() + h.svc.revision, 2)
  } finally { h.db.close() }
})

test('撤销受保护事项：UI 批次中受保护的事项跳过（protected），其余照常删除；执行阶段重新规划一致', () => {
  const h = setup()
  try {
    const { ids, baselines } = createUiBatch(h)
    const result = h.db.tx(() => h.svc.inTx(tx => {
      const plan = tx.planUndo('ui-split', { source: 'ui', baselines, protectedItemIds: [ids[0]!] })
      assert.ok(plan.skipped.some(s => s.itemId === ids[0] && s.reason === 'protected'))
      return tx.applyUndo(plan, { source: 'ui', batchId: 'ui-split-undo' }, { marker: 'none' })
    }))
    h.svc.markCommitted()
    assert.equal(result.undone, 1)
    assert.deepEqual(h.db.all<{ id: string }>('SELECT id FROM items').map(r => r.id), [ids[0]])
    assert.equal(countRows(h.db, 'item_projects'), 1)
  } finally { h.db.close() }
})

test('撤销受保护事项：AI 批次也生效——受保护的 AI 新建事项不删，未受保护的照常撤回；不带选项时行为不变', () => {
  const h = setup()
  try {
    const keep = h.svc.create({ type: 'WORK_TASK', text: '保留' }, ai).item.id
    const drop = h.svc.create({ type: 'WORK_TASK', text: '撤回' }, ai).item.id
    const plain = h.db.tx(() => h.svc.inTx(tx => tx.planUndo(ai.opId)))
    assert.equal(plain.actions.filter(a => a.op === 'create').length, 2)
    assert.equal(plain.options, undefined)
    const result = h.db.tx(() => h.svc.inTx(tx => {
      const plan = tx.planUndo(ai.opId, { protectedItemIds: [keep] })
      assert.deepEqual(plan.skipped.filter(s => s.reason === 'protected').map(s => s.itemId), [keep])
      return tx.applyUndo(plan, { source: 'ui', batchId: 'ai-undo-protected' }, { marker: 'none' })
    }))
    h.svc.markCommitted()
    assert.equal(result.undone, 1)
    assert.deepEqual(h.db.all<{ id: string }>('SELECT id FROM items').map(r => r.id), [keep])
    assert.notEqual(keep, drop)
  } finally { h.db.close() }
})
