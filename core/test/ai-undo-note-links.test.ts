import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { AgentAccess } from '../../main/src/agent-access.ts'
import type { AiOperation, AiUndoResult } from '../src/service/items.ts'
import { noteHarness, noteUndoState } from './fixtures/agent-notes.ts'

const ai = { opId: 'cross-batch-create', provider: '测试助理', model: '测试模型' }
const ui = { source: 'ui' } as const
const protectedSkip = (itemId: string) => ({ itemId, field: null, reason: 'protected', message: '已被笔记关联，请在闪记里处理' })

for (const mixed of [false, true]) test(`界面 RPC ai.undo：跨批次关联${mixed ? '部分跳过，其余撤销' : '全部跳过且零写入'}`, t => {
  const h = noteHarness(t)
  const kept = h.svc.create({ type: 'WORK_TASK', text: '被关联的事项', dueAt: '2026-02-03' }, ai).item
  const removed = mixed ? h.svc.create({ type: 'WORK_TASK', text: '可撤销的事项' }, ai).item : null
  const note = h.notes.create({ templateId: 'meeting' }, ui).note
  const link = h.noteLinks.add({ noteId: note.id, itemId: kept.id, rel: 'about' }, ui).link
  assert.notEqual(link.batchId, ai.opId)
  const before = noteUndoState(h), broadcasts = h.broadcasts.length
  const keptAudit = h.db.all('SELECT * FROM edit_log WHERE item_id=?', kept.id)
  const keptOutbox = h.db.all('SELECT * FROM sync_outbox WHERE item_id=?', kept.id)
  const listed = (h.rpc.dispatch('ai.ops', {}) as AiOperation[]).find(op => op.opId === ai.opId)!
  assert.equal(listed.status, mixed ? 'partial' : 'blocked'); assert.equal(listed.canUndo, mixed)
  assert.deepEqual(listed.skipped, [protectedSkip(kept.id)])
  assert.deepEqual(noteUndoState(h), before)
  const result = h.rpc.dispatch('ai.undo', { opId: ai.opId }) as AiUndoResult
  assert.deepEqual(result, { undone: mixed ? 1 : 0, skipped: [protectedSkip(kept.id)] })
  assert.deepEqual(h.svc.get(kept.id), kept)
  assert.ok(h.db.get('SELECT 1 FROM note_links WHERE id=?', link.id))
  assert.deepEqual(h.db.all('SELECT * FROM edit_log WHERE item_id=?', kept.id), keptAudit)
  assert.deepEqual(h.db.all('SELECT * FROM sync_outbox WHERE item_id=?', kept.id), keptOutbox)
  assert.deepEqual(h.db.all('SELECT * FROM note_edit_log'), before.tables.note_edit_log)
  assert.deepEqual(h.db.all('SELECT * FROM mobile_tombstones WHERE item_id=?', kept.id), [])
  if (removed) {
    assert.throws(() => h.svc.get(removed.id), { code: 'NOT_FOUND' })
    assert.equal((h.rpc.dispatch('ai.ops', {}) as AiOperation[]).find(op => op.opId === ai.opId)!.status, 'undone')
    assert.deepEqual(h.rpc.dispatch('ai.undo', { opId: ai.opId }), { undone: 0, skipped: [], alreadyUndone: true })
  } else {
    assert.deepEqual(noteUndoState(h), before); assert.equal(h.broadcasts.length, broadcasts)
    // 全跳过不记完成；人工移除关联后仍能撤销纯事项批次。
    h.noteLinks.remove(link.id, ui)
    assert.equal((h.rpc.dispatch('ai.undo', { opId: ai.opId }) as AiUndoResult).undone, 1)
    assert.throws(() => h.svc.get(kept.id), { code: 'NOT_FOUND' })
  }
})

for (const rel of ['about', 'action'] as const) test(`事项撤销规划保护任何 ${rel} 关联，包括回收站笔记`, t => {
  const h = noteHarness(t), item = h.svc.create({ type: 'WORK_TASK', text: '保留' }, ai).item
  const note = h.notes.create({ templateId: 'meeting' }, ui).note
  if (rel === 'about') h.noteLinks.add({ noteId: note.id, itemId: item.id, rel }, ui)
  // action 只能由拆出服务创建；此处以合法存储夹具验证规划不按 rel 过滤。
  else h.db.run(`INSERT INTO note_links(id,note_id,rel,item_id,source_block_id,created_at_ms,created_by,batch_id)
    VALUES ('foreign-action',?,'action',?,'t-00000001',1,'ui','foreign-split')`, note.id, item.id)
  h.notes.trash(note.id, note.revision, ui)
  const before = noteUndoState(h)
  assert.deepEqual(h.svc.undoAi(ai.opId), { undone: 0, skipped: [protectedSkip(item.id)] })
  assert.deepEqual(noteUndoState(h), before)
})

test('事项撤销执行重新核验预览后新增的笔记关联', t => {
  const h = noteHarness(t), item = h.svc.create({ type: 'WORK_TASK', text: '保留' }, ai).item
  const plan = h.db.tx(() => h.svc.inTx(tx => tx.planUndo(ai.opId)))
  assert.equal(plan.actions.length, 1)
  const note = h.notes.create({ templateId: 'meeting' }, ui).note
  h.noteLinks.add({ noteId: note.id, itemId: item.id, rel: 'about' }, ui)
  const before = noteUndoState(h)
  assert.throws(() => h.db.tx(() => h.svc.inTx(tx => tx.applyUndo(plan, { source: 'ui', batchId: 'undo-stale' }))),
    { code: 'BAD_FIELD', message: '撤回预览已变化，请重新预览' })
  assert.deepEqual(noteUndoState(h), before)
})

test('关联的既有事项仍可撤回 AI 字段修改', t => {
  const h = noteHarness(t), item = h.svc.create({ type: 'WORK_TASK', text: '原文' }).item
  const note = h.notes.create({ templateId: 'meeting' }, ui).note
  h.noteLinks.add({ noteId: note.id, itemId: item.id, rel: 'about' }, ui)
  h.svc.patch(item.id, { text: 'AI 改文' }, ai)
  assert.deepEqual(h.svc.undoAi(ai.opId), { undone: 1, skipped: [] })
  assert.equal(h.svc.get(item.id).text, '原文')
  assert.equal(h.noteLinks.linksForNote(note.id).links.length, 1)
})

for (const development of [true, false]) test(`A-C01 真 HTTP（${development ? '开发态' : '正式态'}）：items.create 后 UI 关联，ai.undo 保留事项、关联、审计与同步`, async t => {
  const h = noteHarness(t), stateDir = join(h.dir, development ? '工程记录-dev' : '工程记录')
  mkdirSync(stateDir)
  const controller = new AgentAccess({ ...h, items: h.svc, stateDir, onStatus: () => {} })
  try {
    await controller.configure({ enabled: true })
    const c = JSON.parse(readFileSync(join(stateDir, 'agent-access.json'), 'utf8')) as { port: number; token: string }
    const call = async (method: string, params = {}) => {
      const res = await fetch(`http://127.0.0.1:${c.port}/rpc`, { method: 'POST',
        headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ method, params, actor: { client: ai.provider, model: ai.model, opId: ai.opId } }) })
      assert.equal(res.status, 200)
      return await res.json() as any
    }
    const created = await call('items.create', { type: 'task', title: 'AI 创建后 UI 关联' })
    assert.equal(created.ok, true)
    const itemId = created.value.items[0].id, note = h.notes.create({ templateId: 'meeting' }, ui).note
    const link = h.noteLinks.add({ noteId: note.id, itemId, rel: 'about' }, ui).link
    const before = noteUndoState(h)
    const op = (await call('ai.ops')).value.find((entry: AiOperation) => entry.opId === ai.opId)
    assert.equal(op.status, 'blocked'); assert.equal(op.canUndo, false)
    assert.deepEqual(op.skipped, [protectedSkip(itemId)])
    const undone = await call('ai.undo', { opId: ai.opId })
    assert.equal(undone.ok, true)
    assert.deepEqual(undone.value, { undone: 0, skipped: [protectedSkip(itemId)] })
    assert.ok(h.db.get('SELECT 1 FROM items WHERE id=?', itemId))
    assert.ok(h.db.get('SELECT 1 FROM note_links WHERE id=?', link.id))
    assert.deepEqual(noteUndoState(h), before)
    t.diagnostic(JSON.stringify({ reproduction: 'http-ai-cross-batch-undo', development, op, undone: undone.value,
      itemRetained: true, linkRetained: true, auditAndOutboxUnchanged: true }))
  } finally { await controller.stop() }
})
