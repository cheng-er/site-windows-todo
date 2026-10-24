import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Rpc, METHODS } from '../src/rpc.ts'
import { RpcError } from '../src/errors.ts'
import { NoteService } from '../src/notes/note-service.ts'
import { NoteTemplateStore } from '../src/notes/template-store.ts'
import { FilterService } from '../src/service/filters.ts'
import { TemplateService } from '../src/service/templates.ts'
import { NOTE_METHODS } from '../src/rpc-notes.ts'
import type { NoteConflictResult, NoteDetail, NoteMutationResult, NoteTemplateWriteResult } from '../src/notes/note-types.ts'
import { makeHarness } from './helpers.ts'

function setup(t: TestContext) {
  const h = makeHarness(), dir = fs.mkdtempSync(join(tmpdir(), 'shanji-notes-rpc-'))
  t.after(() => { h.db.close(); fs.rmSync(dir, { recursive: true, force: true }) })
  let seeded = false, n = 0, opened = ''
  const store = new NoteTemplateStore(dir, () => h.clock.nowMs(), { getFlag: () => seeded, setFlag: () => { seeded = true } })
  store.ensureSeeded()
  const notes = new NoteService({ db: h.db, clock: h.clock, newId: prefix => `${prefix}_${++n}`, templates: store })
  const rpc = new Rpc({ items: h.svc, filters: new FilterService(h.db, () => `f_${++n}`), templates: new TemplateService(h.db, () => `tpl_${++n}`), sync: null, saveFile: null, remote: null,
    notes, noteTemplates: store, openNoteTemplatesFolder: async () => { opened = store.root; return 'opened' }, changeRevision: () => notes.revision })
  return { ...h, rpc, notes, store, opened: () => opened }
}
const code = (expected: string) => (e: unknown) => e instanceof RpcError && e.code === expected
const create = (h: ReturnType<typeof setup>) => (h.rpc.dispatch('notes.create', { templateId: 'journal' }) as NoteMutationResult).note

test('RPC：笔记/模板/关联25个方法全部注册为 local-only，且不给 AI；远程与 AI 信封逐项拒绝', t => {
  const h = setup(t)
  assert.equal(Object.keys(NOTE_METHODS).length, 25)
  for (const name of Object.keys(NOTE_METHODS)) {
    assert.equal(METHODS[name]!.permission, 'local-only'); assert.equal(METHODS[name]!.ai, undefined)
    assert.throws(() => h.rpc.dispatch(name, {}, 'remote'), code('FORBIDDEN'))
    assert.throws(() => h.rpc.dispatch(name, { __ai: { opId: 'x' } }), code('FORBIDDEN'))
  }
})

test('RPC：严格解析拒绝未知键、假日期、缺 revision、坏补丁、伪 origin 和文件参数二选一错误', t => {
  const h = setup(t), n = create(h)
  const invalid: [string, unknown][] = [
    ['notes.list', { secret: true }], ['notes.list', { limit: 101 }], ['notes.list', { limit: 0 }], ['notes.list', { from: '2026-02-30' }],
    ['notes.list', { sort: 'title' }], ['notes.today', { x: 1 }], ['notes.get', { id: n.id, props: {} }],
    ['notes.get', {}], ['notes.create', { templateId: 'journal', origin: { source: 'ai' } }],
    ['notes.create', { templateId: 'journal', body: 'x'.repeat(200001) }],
    ['notes.create', { templateId: 'journal', title: 'x'.repeat(201) }], ['notes.create', { templateId: 'journal', props: [] }],
    ['notes.update', { id: n.id, patch: {} }], ['notes.update', { id: n.id, expectedRevision: 1.5, patch: {} }],
    ['notes.update', { id: n.id, expectedRevision: 1, patch: { nope: 1 } }],
    ['notes.update', { id: n.id, expectedRevision: 1, patch: { props: { tags: { $discard: true, hidden: 1 } } } }],
    ['notes.update', { id: n.id, expectedRevision: 1, patch: { props: { tags: [1] } } }],
    ['notes.update', { id: n.id, expectedRevision: 1, patch: { props: { mood: Infinity } } }],
    ['notes.update', { id: n.id, expectedRevision: 1, patch: {}, sessionId: '' }],
    ['notes.trash', { id: n.id }], ['notes.restore', { id: n.id, expectedRevision: 1 }],
    ['notes.switchTemplate', { id: n.id, templateId: 'meeting', expectedRevision: 0 }], ['notes.trashList', { x: 1 }],
    ['noteTemplates.list', { x: 1 }], ['noteTemplates.get', { id: 'bad/id' }], ['noteTemplates.duplicate', { id: 'journal', file: 'x' }],
    ['noteTemplates.restoreBuiltin', {}], ['noteTemplates.openFolder', { path: 'untrusted' }],
    ['noteTemplates.save', { id: 'journal', file: 'x.md', text: '', expectedFileHash: null }],
    ['noteTemplates.save', { text: '', expectedFileHash: null }], ['noteTemplates.save', { id: 'journal', text: '' }],
    ['noteTemplates.save', { id: 'journal', text: '', expectedFileHash: 'not-hash' }],
  ]
  for (const [method, params] of invalid) assert.throws(() => h.rpc.dispatch(method, params), code('BAD_PARAMS'), method)
  assert.equal(h.notes.get(n.id).revision, 1)
})

for (const method of ['notes.update', 'notes.switchTemplate', 'notes.trash']) {
  test(`RPC：${method} 冲突返回 {conflict:{latest}}，成功返回 {note}`, t => {
    const h = setup(t), n = create(h)
    const changed = h.rpc.dispatch('notes.update', { id: n.id, patch: { title: '竞争者' }, expectedRevision: 1, sessionId: 'editor' }) as NoteConflictResult
    assert.ok('note' in changed)
    const params = { id: n.id, expectedRevision: 1, ...(method === 'notes.update' ? { patch: { title: '我的' } } : method === 'notes.switchTemplate' ? { templateId: 'meeting' } : {}) }
    const result = h.rpc.dispatch(method, params) as NoteConflictResult
    assert.deepEqual(Object.keys(result), ['conflict']); assert.ok('conflict' in result)
    assert.equal(result.conflict.latest.title, '竞争者'); assert.equal(result.conflict.latest.revision, 2)
    const success = h.rpc.dispatch(method, { ...params, expectedRevision: 2 }) as NoteConflictResult
    assert.ok('note' in success); assert.equal(success.note.revision, 3)
  })
}

test('RPC：笔记读列表/详情/今天/回收站与恢复；缺模板以 TEMPLATE_UNAVAILABLE 透传', t => {
  const h = setup(t), n = create(h)
  assert.equal((h.rpc.dispatch('notes.list', {}) as { notes: NoteDetail[] }).notes[0]!.id, n.id)
  assert.equal((h.rpc.dispatch('notes.get', { id: n.id }) as NoteDetail).id, n.id)
  assert.ok(Array.isArray(h.rpc.dispatch('notes.today', {})))
  h.rpc.dispatch('notes.trash', { id: n.id, expectedRevision: 1 })
  assert.equal((h.rpc.dispatch('notes.trashList', {}) as unknown[]).length, 1)
  assert.equal((h.rpc.dispatch('notes.restore', { id: n.id }) as NoteMutationResult).note.trashed, false)
  assert.throws(() => h.rpc.dispatch('notes.create', { templateId: 'missing' }), code('TEMPLATE_UNAVAILABLE'))
})

test('RPC：noteTemplates.save 磁盘竞争返回全文/哈希冲突且不覆盖，合法保存返回 entry', t => {
  const h = setup(t), original = h.store.get('journal')!, current = original.text + '\n外部修改'
  fs.writeFileSync(join(h.store.root, original.file), current)
  const result = h.rpc.dispatch('noteTemplates.save', { id: 'journal', text: original.text, expectedFileHash: original.fileHash }) as NoteTemplateWriteResult
  assert.ok('conflict' in result); assert.equal(result.conflict.text, current); assert.equal(result.conflict.fileHash, h.store.get('journal')!.fileHash)
  assert.equal(fs.readFileSync(join(h.store.root, original.file), 'utf8'), current)
  const saved = h.rpc.dispatch('noteTemplates.save', { file: original.file, text: original.text, expectedFileHash: result.conflict.fileHash }) as NoteTemplateWriteResult
  assert.ok('entry' in saved); assert.equal(saved.entry.id, 'journal')
  const invalid = h.rpc.dispatch('noteTemplates.save', { id: 'journal', text: 'bad', expectedFileHash: saved.entry.fileHash }) as NoteTemplateWriteResult
  assert.ok('diagnostics' in invalid); assert.ok(invalid.diagnostics.length)
})

test('RPC：模板列表/读取/复制/恢复内置/打开文件夹；缺模板返回 null', async t => {
  const h = setup(t)
  assert.equal((h.rpc.dispatch('noteTemplates.list', {}) as unknown[]).length, 3)
  assert.equal(h.rpc.dispatch('noteTemplates.get', { id: 'missing' }), null)
  const copy = h.rpc.dispatch('noteTemplates.duplicate', { id: 'journal' }) as NoteTemplateWriteResult
  assert.ok('entry' in copy); assert.equal(copy.entry.id, 'journal_copy')
  fs.unlinkSync(join(h.store.root, '感悟.md'))
  const restored = h.rpc.dispatch('noteTemplates.restoreBuiltin', { id: 'journal' }) as NoteTemplateWriteResult
  assert.ok('entry' in restored); assert.equal(restored.entry.id, 'journal')
  assert.equal(await h.rpc.dispatch('noteTemplates.openFolder', {}), 'opened'); assert.equal(h.opened(), h.store.root)
})

test('notes.search：本机可用、远程拒绝；返回摘要与命中，回收站不参与', t => {
  const h = setup(t)
  const created = h.rpc.dispatch('notes.create', { templateId: 'meeting', title: '监理例会', body: '安全网整改' }) as { note: { id: string; revision: number } }
  const other = h.rpc.dispatch('notes.create', { templateId: 'meeting', title: '其他', body: '安全网复查' }) as { note: { id: string; revision: number } }
  h.rpc.dispatch('notes.trash', { id: other.note.id, expectedRevision: other.note.revision })
  const result = h.rpc.dispatch('notes.search', { text: '安全网' }) as { notes: { id: string }[]; hits: Record<string, { field: string }>; nextCursor: string | null }
  assert.deepEqual(result.notes.map(n => n.id), [created.note.id])
  assert.equal(result.hits[created.note.id]?.field, 'body')
  assert.equal(result.nextCursor, null)
  assert.deepEqual(h.rpc.dispatch('notes.search', { text: '   ' }), { notes: [], hits: {}, nextCursor: null, empty: true })
  assert.throws(() => h.rpc.dispatch('notes.search', { text: '安全网' }, 'remote'), { code: 'FORBIDDEN' })
  assert.throws(() => h.rpc.dispatch('notes.search', { text: '安全网', extra: 1 }), { code: 'BAD_PARAMS' })
})
