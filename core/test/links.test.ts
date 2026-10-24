import { test } from 'node:test'
import assert from 'node:assert/strict'
import { noteHarness } from './fixtures/agent-notes.ts'

const ui = { source: 'ui' } as const

test('links.add 不传第三参数：UI 新建审计及批次、双向去重、提交后 revision 保持原行为', t => {
  const h = noteHarness(t), note = h.notes.create({ templateId: 'meeting' }, ui).note
  const target = h.notes.create({ templateId: 'meeting' }, ui).note, revision = h.notes.revision
  const added = h.noteLinks.add({ noteId: note.id, targetNoteId: target.id, rel: 'about' }, ui)
  assert.equal(added.existing, undefined); assert.equal(h.notes.revision, revision + 1)
  assert.equal(h.db.get<{ op: string }>('SELECT op FROM note_edit_log WHERE batch_id=?', added.batchId)!.op, 'link_add')
  assert.equal(h.db.get<{ kind: string }>('SELECT kind FROM op_batches WHERE id=?', added.batchId)!.kind, 'note.split')
  const before = ['note_links', 'note_edit_log', 'op_batches'].map(table => h.db.all(`SELECT * FROM ${table}`))
  const repeated = h.noteLinks.add({ noteId: target.id, targetNoteId: note.id, rel: 'about' }, ui)
  assert.deepEqual({ ...repeated, link: { ...repeated.link } }, { ...added, existing: true })
  assert.deepEqual(['note_links', 'note_edit_log', 'op_batches'].map(table => h.db.all(`SELECT * FROM ${table}`)), before)
  assert.equal(h.notes.revision, revision + 1)
})

for (const existing of [false, true]) test(`links.add 事务回调：${existing ? 'existing' : '新建'}路径抛错回滚，不递增 revision`, t => {
  const h = noteHarness(t), note = h.notes.create({ templateId: 'meeting' }, ui).note
  const input = { noteId: note.id, itemId: h.seed(), rel: 'about' as const }
  if (existing) h.noteLinks.add(input, ui)
  const before = ['note_links', 'note_edit_log', 'op_batches'].map(table => h.db.all(`SELECT * FROM ${table}`)), revision = h.notes.revision
  const error = new Error('injected callback failure')
  let calls = 0
  assert.throws(() => h.noteLinks.add(input, ui, result => {
    calls++
    assert.equal(h.db.inTransaction, true); assert.equal(h.notes.revision, revision)
    assert.equal(result.existing, existing ? true : undefined)
    assert.ok(h.db.get('SELECT 1 FROM note_links WHERE id=?', result.link.id))
    throw error
  }), error)
  assert.equal(calls, 1)
  assert.deepEqual(['note_links', 'note_edit_log', 'op_batches'].map(table => h.db.all(`SELECT * FROM ${table}`)), before)
  assert.equal(h.notes.revision, revision)
})
