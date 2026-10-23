import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeHarness } from './helpers.ts'
import { NoteTemplateStore } from '../src/notes/template-store.ts'
import { NoteService } from '../src/notes/note-service.ts'
import { NoteSplitService } from '../src/notes/split.ts'
import { NoteLinksService } from '../src/notes/links.ts'
import { UndoCoordinator } from '../src/notes/undo.ts'
import { NoteHistoryService } from '../src/notes/history.ts'
import { Rpc } from '../src/rpc.ts'
import { FilterService } from '../src/service/filters.ts'
import { TemplateService } from '../src/service/templates.ts'
import { createNoteServices } from '../../main/src/note-wiring.ts'

const ui = { source: 'ui' } as const
function setup(t: TestContext, body = '- [ ] 明天前检查 @张工\n- [x] 已通知') {
  const h = makeHarness(), dir = fs.mkdtempSync(join(tmpdir(), 'w3-split-'))
  t.after(() => { h.db.close(); fs.rmSync(dir, { recursive: true, force: true }) })
  let n = 0
  const newId = (prefix: string) => `${prefix}_${++n}`
  let seeded = false
  const templates = new NoteTemplateStore(dir, () => h.clock.nowMs(), { getFlag: () => seeded, setFlag: () => { seeded = true } })
  templates.ensureSeeded()
  const notes = new NoteService({ ...h, newId, templates })
  const deps = { ...h, items: h.svc, notes, newId }
  const links = new NoteLinksService(deps), split = new NoteSplitService(deps), undo = new UndoCoordinator(deps)
  const history = new NoteHistoryService({ ...deps, undo })
  const note = notes.create({ templateId: 'meeting', body }, ui).note
  return { ...deps, dir, note, split, links, undo, history }
}
type Harness = ReturnType<typeof setup>
function commit(h: Harness, extra = {}) {
  const p = h.split.preview(h.note.id)
  return h.split.commit({ noteId: p.noteId, expectedRevision: p.revision, previewToken: p.previewToken,
    requestKey: 'request-0001', rows: p.candidates.filter(c => c.state === 'new').map(c => ({ line: c.line, ...c.suggested, domain: p.domain })), addToToday: false, ...extra }, ui)
}
function snapshot(h: Harness) {
  return JSON.stringify(['notes', 'items', 'note_links', 'note_edit_log', 'edit_log', 'op_batches', 'request_keys', 'sync_outbox'].map(table => h.db.all(`SELECT * FROM ${table}`)))
}

test('预览五态：new / checked_in_body / linked / orphan_marker / duplicate；投影以待办为准', t => {
  const h = setup(t, '- [ ] 新建\n- [x] 已完成\n- [ ] 孤儿 ^t-abcdefgh\n- [ ] 复制 ^t-abcdefgh')
  const p = h.split.preview(h.note.id)
  assert.deepEqual(p.candidates.map(c => c.state), ['new', 'checked_in_body', 'orphan_marker', 'duplicate'])
  const result = commit(h)
  assert.ok(!('conflict' in result))
  h.svc.toggleDone(result.created[0]!.itemId)
  const linked = h.split.preview(h.note.id).candidates[0]!
  assert.equal(linked.state, 'linked'); assert.equal(linked.taskState, 'done'); assert.equal(linked.checked, false)
})

test('提交：revision / previewToken 冲突不写入；同键同内容幂等，同键异内容拒绝', t => {
  const h = setup(t), p = h.split.preview(h.note.id), before = snapshot(h)
  assert.ok('conflict' in commit(h, { expectedRevision: 99 }))
  assert.ok('conflict' in commit(h, { previewToken: '0'.repeat(64) }))
  assert.equal(snapshot(h), before)
  const input = { noteId: p.noteId, expectedRevision: p.revision, previewToken: p.previewToken, requestKey: 'request-retry', rows: [{ line: 0, text: '检查', domain: 'work' as const }], addToToday: false }
  const a = h.split.commit(input, ui), state = snapshot(h), nr = h.notes.revision, ir = h.items.revision
  assert.deepEqual(h.split.commit(input, ui), a); assert.equal(snapshot(h), state)
  assert.equal(h.notes.revision, nr); assert.equal(h.items.revision, ir)
  assert.throws(() => h.split.commit({ ...input, addToToday: true }, ui), { code: 'BAD_PARAMS' })
})

test('提交：失败全部回滚，两边 revision 不变；成功各涨一次、标记唯一、工程及今天', t => {
  const h = setup(t, '- [ ] 第一\n- [ ] 第二')
  h.db.run("INSERT INTO projects(id,name,name_key,created_at_ms,updated_at_ms) VALUES ('project','工程','工程',1,1)")
  const p = h.split.preview(h.note.id), input = { noteId: p.noteId, expectedRevision: p.revision, previewToken: p.previewToken, requestKey: 'request-atomic', rows: p.candidates.map(c => ({ line: c.line, text: c.text, domain: 'work' as const, projectId: 'project' })), addToToday: true }
  const before = snapshot(h), nr = h.notes.revision, ir = h.items.revision
  h.db.exec("CREATE TRIGGER fail_split BEFORE INSERT ON note_links WHEN (SELECT count(*) FROM note_links)=1 BEGIN SELECT RAISE(ABORT,'injected'); END")
  assert.throws(() => h.split.commit(input, ui), /injected/)
  assert.equal(snapshot(h), before); assert.equal(h.notes.revision, nr); assert.equal(h.items.revision, ir)
  h.db.exec('DROP TRIGGER fail_split')
  const r = h.split.commit(input, ui); assert.ok(!('conflict' in r))
  assert.equal(h.notes.revision, nr + 1); assert.equal(h.items.revision, ir + 1)
  assert.equal(r.note.revision, 2); assert.equal(new Set(r.created.map(c => c.blockId)).size, 2)
  for (const c of r.created) {
    assert.equal(r.note.body.split(c.blockId).length, 2)
    assert.equal(h.items.get(c.itemId).myDayDate, h.clock.today())
    assert.equal(h.db.get<{ project_id: string }>('SELECT project_id FROM item_projects WHERE item_id=?', c.itemId)?.project_id, 'project')
  }
})

test('建议值：复用随手记日期，@人名进备注，默认领域/工程跟笔记，默认不加入今天', t => {
  const h = setup(t), p = h.split.preview(h.note.id), c = p.candidates[0]!
  assert.equal(c.suggested.dueAt, '2026-02-03'); assert.equal(c.suggested.note, '@张工')
  assert.equal(c.suggested.domain, h.note.domain); assert.equal(c.suggested.projectId, h.note.projectId)
  const r = commit(h); assert.ok(!('conflict' in r))
  assert.equal(h.items.get(r.created[0]!.itemId).myDayDate, undefined)
})

test('正文勾选不改待办；来源行删除关系保留；复制标记只认第一处；已删待办为 orphan', t => {
  const h = setup(t), r = commit(h); assert.ok(!('conflict' in r))
  const created = r.created[0]!, body = r.note.body.replace('[ ]', '[x]')
  h.notes.update(h.note.id, { body }, r.note.revision, ui)
  assert.equal(h.items.get(created.itemId).status, 'OPEN')
  assert.equal(h.split.preview(h.note.id).candidates[0]!.taskState, 'open')
  let current = h.notes.get(h.note.id)
  h.notes.update(h.note.id, { body: body + '\n' + body.split('\n')[0] }, current.revision, ui)
  assert.equal(h.split.preview(h.note.id).candidates.at(-1)!.state, 'duplicate')
  current = h.notes.get(h.note.id)
  h.notes.update(h.note.id, { body: '- [x] 无来源行' }, current.revision, ui)
  assert.equal(h.links.linksForNote(h.note.id).links[0]!.sourceInBody, false)
  assert.ok(h.items.get(created.itemId))
  current = h.notes.get(h.note.id)
  h.notes.update(h.note.id, { body: r.note.body }, current.revision, ui)
  h.items.remove(created.itemId)
  assert.equal(h.split.preview(h.note.id).candidates[0]!.state, 'orphan_marker')
  assert.equal(h.links.linksForNote(h.note.id).taskStates[created.blockId], 'missing')
})

test('关联增删：双向去重；来源不重复；回收站相关不返回；来源在回收站与已清理状态', t => {
  const h = setup(t), r = commit(h); assert.ok(!('conflict' in r))
  const itemId = r.created[0]!.itemId, other = h.notes.create({ templateId: 'meeting', title: '另一篇', body: '' }, ui).note
  const n = h.links.add({ noteId: h.note.id, targetNoteId: other.id, rel: 'about' }, ui)
  assert.equal(h.links.linksForNote(other.id).links[0]!.targetNote!.id, h.note.id)
  assert.equal(h.links.add({ noteId: other.id, targetNoteId: h.note.id, rel: 'about' }, ui).link.id, n.link.id)
  h.links.add({ noteId: h.note.id, itemId, rel: 'about' }, ui)
  const a = h.links.add({ noteId: other.id, itemId, rel: 'about' }, ui)
  assert.equal(h.links.relatedForItem(itemId).from!.id, h.note.id)
  assert.deepEqual(h.links.relatedForItem(itemId).related.map(ref => ref.id), [other.id])
  h.links.remove(a.link.id, ui)
  assert.equal(h.links.relatedForItem(itemId).related.length, 0)
  h.undo.undo(h.db.get<{ batch_id: string }>("SELECT batch_id FROM note_edit_log WHERE op='link_remove' ORDER BY id DESC LIMIT 1")!.batch_id)
  assert.equal(h.links.relatedForItem(itemId).related.length, 1)
  h.notes.trash(other.id, other.revision, ui)
  assert.equal(h.links.relatedForItem(itemId).related.length, 0)
  h.notes.trash(h.note.id, r.note.revision, ui)
  assert.equal(h.links.relatedForItem(itemId).from!.state, 'trashed')
  h.notes.purgeDue(h.clock.nowMs() + 31 * 86400000)
  assert.equal(h.links.relatedForItem(itemId).from!.state, 'purged')
})

test('UI 拆分整批撤销：删待办、移除原行标记、删关系；两边版本各涨一次；重复撤销幂等', t => {
  const h = setup(t), r = commit(h); assert.ok(!('conflict' in r))
  const ir = h.items.revision, nr = h.notes.revision, plan = h.undo.preview(r.batchId)
  assert.ok(plan.count >= 3); assert.deepEqual(plan.skipped, [])
  const result = h.undo.undo(r.batchId)
  assert.equal(result.undone, plan.count)
  assert.equal(h.notes.get(h.note.id).body, h.note.body)
  assert.equal(h.links.linksForNote(h.note.id).links.length, 0)
  assert.throws(() => h.items.get(r.created[0]!.itemId), { code: 'NOT_FOUND' })
  assert.equal(h.items.revision, ir + 1); assert.equal(h.notes.revision, nr + 1)
  assert.equal(h.db.get('SELECT 1 FROM meta WHERE k=?', 'ai.undo:' + r.batchId), undefined)
  const state = snapshot(h)
  assert.equal(h.undo.undo(r.batchId).alreadyUndone, true); assert.equal(snapshot(h), state)
})

for (const changed of ['ui', 'mobile', 'association'] as const) test(`撤销跳过后续 ${changed} 工作，并保留来源关系和标记`, t => {
  const h = setup(t), r = commit(h); assert.ok(!('conflict' in r))
  const c = r.created[0]!
  if (changed === 'ui') h.items.patch(c.itemId, { text: '人工编辑' })
  else if (changed === 'mobile') h.db.run('UPDATE items SET text=? WHERE id=?', '手机同步编辑', c.itemId)
  else {
    const note = h.notes.create({ templateId: 'meeting' }, ui).note
    h.links.add({ noteId: note.id, itemId: c.itemId, rel: 'about' }, ui)
  }
  const plan = h.undo.preview(r.batchId)
  assert.ok(plan.skipped.some(s => s.entity === 'item' && s.reason === (changed === 'association' ? 'protected' : 'changed_after_create')))
  h.undo.undo(r.batchId)
  assert.ok(h.items.get(c.itemId)); assert.ok(h.notes.get(h.note.id).body.includes(c.blockId))
  assert.ok(h.links.linksForNote(h.note.id).links.some(l => l.itemId === c.itemId))
})

test('AI 拆分：后续关联事项受保护，其他事项照常删除；AI 不能发起撤销', t => {
  const h = setup(t, '- [ ] 保留\n- [ ] 删除'), r = commit(h, {})
  assert.ok(!('conflict' in r))
  // 独立 AI 批次仍走同一套拆分与协调器，不走旧 ai.undo。
  const n = h.notes.create({ templateId: 'meeting', body: '- [ ] AI保留\n- [ ] AI删除' }, ui).note
  const p = h.split.preview(n.id), ai = { source: 'ai', opId: 'ai_split', provider: 'provider', model: 'model' } as const
  const a = h.split.commit({ noteId: n.id, expectedRevision: p.revision, previewToken: p.previewToken, requestKey: 'ai-request', rows: p.candidates.map(c => ({ line: c.line, ...c.suggested })), addToToday: false }, ai)
  assert.ok(!('conflict' in a))
  h.links.add({ noteId: h.note.id, itemId: a.created[0]!.itemId, rel: 'about' }, ui)
  assert.throws(() => h.undo.undo(a.batchId, ai as never), { code: 'FORBIDDEN' })
  const plan = h.undo.preview(a.batchId); assert.ok(plan.skipped.some(s => s.reason === 'protected'))
  h.undo.undo(a.batchId)
  assert.ok(h.items.get(a.created[0]!.itemId)); assert.throws(() => h.items.get(a.created[1]!.itemId), { code: 'NOT_FOUND' })
})

test('上方插行后定点摘标记；撤销失败原子回滚且版本不涨', t => {
  const h = setup(t), r = commit(h); assert.ok(!('conflict' in r))
  const moved = '# 插入一行\n' + r.note.body
  h.notes.update(h.note.id, { body: moved }, r.note.revision, ui)
  assert.deepEqual(h.undo.preview(r.batchId).skipped, [])
  h.db.exec("CREATE TRIGGER fail_undo BEFORE UPDATE OF undone_at_ms ON op_batches BEGIN SELECT RAISE(ABORT,'undo-injected'); END")
  const before = snapshot(h), ir = h.items.revision, nr = h.notes.revision
  assert.throws(() => h.undo.undo(r.batchId), /undo-injected/)
  assert.equal(snapshot(h), before); assert.equal(h.items.revision, ir); assert.equal(h.notes.revision, nr)
  h.db.exec('DROP TRIGGER fail_undo')
  h.undo.undo(r.batchId); assert.equal(h.notes.get(h.note.id).body, '# 插入一行\n' + h.note.body)
})

test('AI 新建未改笔记撤销进回收站；被改过的保留；纯笔记批次捕获事项 NOT_FOUND', t => {
  const h = setup(t), ai = { source: 'ai', opId: 'ai-create', provider: 'p', model: 'm' } as const
  const n = h.notes.create({ templateId: 'meeting', body: 'AI正文' }, ai).note
  assert.equal(h.undo.preview(ai.opId).count, 1)
  h.undo.undo(ai.opId); assert.equal(h.notes.get(n.id).trashed, true)
  const second = { ...ai, opId: 'ai-changed' }, changed = h.notes.create({ templateId: 'meeting' }, second).note
  h.notes.update(changed.id, { title: '人工改' }, changed.revision, ui)
  assert.equal(h.undo.preview(second.opId).count, 0)
  h.undo.undo(second.opId); assert.equal(h.notes.get(changed.id).trashed, false)
})

test('按字段值撤销与跳过，历史按批汇总并保留合并后的原审计行及 provider/model', t => {
  const h = setup(t), ai = { source: 'ai', opId: 'ai-fields', provider: '供应商', model: '模型' } as const
  h.notes.update(h.note.id, { title: 'AI标题', body: 'AI正文' }, h.note.revision, ai)
  let n = h.notes.get(h.note.id)
  h.notes.update(n.id, { title: '人工标题' }, n.revision, ui)
  const p = h.undo.preview(ai.opId)
  assert.ok(p.skipped.some(s => s.field === 'title' && s.reason === 'value_changed'))
  h.undo.undo(ai.opId); n = h.notes.get(n.id)
  assert.equal(n.title, '人工标题'); assert.equal(n.body, h.note.body)
  h.notes.update(n.id, { title: '同会话一' }, n.revision, { source: 'ui', sessionId: 'same-session' })
  n = h.notes.get(n.id)
  h.notes.update(n.id, { title: '同会话二' }, n.revision, { source: 'ui', sessionId: 'same-session' })
  const history = h.history.historyForNote(n.id), entry = history.find(e => e.batchId === ai.opId)!
  assert.equal(entry.provider, '供应商'); assert.equal(entry.model, '模型'); assert.equal(entry.canUndo, false); assert.equal(entry.rows.length, 2)
  const merged = history.find(e => e.rows.some(r => r.newValue === '同会话二'))!
  assert.equal(merged.rows.length, 1); assert.equal(merged.rows[0]!.oldValue, '人工标题')
})

test('RPC：新增九方法本机可用，远程与 AI 信封拒绝；严格参数、冲突返回结果', t => {
  const h = setup(t), rpc = new Rpc({ items: h.items, filters: new FilterService(h.db, () => h.newId('f')), templates: new TemplateService(h.db, () => h.newId('tpl')),
    sync: null, saveFile: null, remote: null, notes: h.notes, noteSplit: h.split, noteLinks: h.links, noteUndo: h.undo, noteHistory: h.history })
  for (const name of ['notes.split.preview', 'notes.split.commit', 'notes.links.add', 'notes.links.remove', 'notes.links.forNote', 'notes.links.forItem', 'notes.history', 'undo.preview', 'undo.run']) {
    assert.throws(() => rpc.dispatch(name, {}, 'remote'), { code: 'FORBIDDEN' })
    assert.throws(() => rpc.dispatch(name, { __ai: { opId: 'fake' } }), { code: 'FORBIDDEN' })
  }
  assert.throws(() => rpc.dispatch('notes.links.add', { noteId: h.note.id, rel: 'about' }), { code: 'BAD_PARAMS' })
  assert.throws(() => rpc.dispatch('notes.links.add', { noteId: h.note.id, itemId: 'x', targetNoteId: 'y', rel: 'about' }), { code: 'BAD_PARAMS' })
  assert.throws(() => rpc.dispatch('notes.split.preview', { noteId: h.note.id, extra: true }), { code: 'BAD_PARAMS' })
  const p = h.split.preview(h.note.id), input = { noteId: h.note.id, expectedRevision: 999, previewToken: p.previewToken, requestKey: 'rpc-request', rows: [{ line: 0, text: '事项', domain: 'work' }], addToToday: false }
  assert.ok('conflict' in (rpc.dispatch('notes.split.commit', input) as object))
  assert.throws(() => rpc.dispatch('notes.split.commit', { ...input, rows: [{ ...input.rows[0], dueAt: '2026-02-30' }] }), { code: 'BAD_PARAMS' })
  assert.throws(() => rpc.dispatch('notes.split.commit', { ...input, rows: [{ ...input.rows[0], blockId: 't-abcdefgh' }] }), { code: 'BAD_PARAMS' })
})

test('重新预览提交已关联/孤儿/重复候选：只返回 existing/skipped，不重复建也不涨版本', t => {
  const h = setup(t, '- [ ] 新建\n- [ ] 孤儿 ^t-orphan01\n- [ ] 重复 ^t-orphan01'), first = commit(h)
  assert.ok(!('conflict' in first))
  const p = h.split.preview(h.note.id), ir = h.items.revision, nr = h.notes.revision
  const result = h.split.commit({ noteId: p.noteId, expectedRevision: p.revision, previewToken: p.previewToken, requestKey: 'existing-only', addToToday: false,
    rows: p.candidates.map(c => ({ line: c.line, text: c.text, domain: 'work' })) }, ui)
  assert.ok(!('conflict' in result)); assert.equal(result.created.length, 0); assert.equal(result.existing.length, 1)
  assert.deepEqual(result.skipped.map(s => s.reason), ['orphan_marker', 'duplicate'])
  assert.equal(h.items.revision, ir); assert.equal(h.notes.revision, nr)
})

test('previewToken 检出待办状态变化；只撤标记不覆盖其他正文编辑；AI 同批多次拆分保留各条 baseline 与来源', t => {
  const h = setup(t), first = commit(h); assert.ok(!('conflict' in first))
  let p = h.split.preview(h.note.id)
  h.items.toggleDone(first.created[0]!.itemId)
  const before = snapshot(h)
  const conflict = h.split.commit({ noteId: p.noteId, expectedRevision: p.revision, previewToken: p.previewToken, requestKey: 'token-status', rows: [{ line: 1, text: '额外', domain: 'work' }], addToToday: false }, ui)
  assert.ok('conflict' in conflict); assert.equal(conflict.conflict.reason, 'previewToken'); assert.equal(snapshot(h), before)
  const ai = { source: 'ai', opId: 'ai-multi-split', provider: 'p', model: 'm' } as const
  const ids: string[] = []
  for (let i = 0; i < 2; i++) {
    const note = h.notes.create({ templateId: 'meeting', body: '- [ ] 独立任务\n\n结论' }, ui).note
    p = h.split.preview(note.id)
    const r = h.split.commit({ noteId: note.id, expectedRevision: p.revision, previewToken: p.previewToken, requestKey: 'ai-multi-' + i, rows: [{ line: 0, text: '独立任务', domain: 'work' }], addToToday: false }, ai)
    assert.ok(!('conflict' in r)); ids.push(r.created[0]!.itemId)
    h.notes.update(note.id, { body: r.note.body + '\n人工补充结论' }, r.note.revision, ui)
  }
  const meta = JSON.parse(h.db.get<{ meta: string }>('SELECT meta FROM op_batches WHERE id=?', ai.opId)!.meta)
  assert.equal(Object.keys(meta.baselines).length, 2); assert.equal(meta.sources.length, 2)
  h.undo.undo(ai.opId)
  for (const id of ids) assert.throws(() => h.items.get(id), { code: 'NOT_FOUND' })
  assert.equal(h.db.all<{ body: string }>("SELECT body FROM notes WHERE body LIKE '%人工补充结论%'").filter(n => !n.body.includes('^t-')).length, 2)
})

test('关联添加批次可撤销；移除后目标消失时撤销跳过，不恢复悬空关系', t => {
  const h = setup(t), itemId = h.seed()
  const added = h.links.add({ noteId: h.note.id, itemId, rel: 'about' }, ui)
  assert.equal(h.undo.preview(added.batchId).count, 1)
  h.undo.undo(added.batchId); assert.equal(h.links.linksForNote(h.note.id).links.length, 0)
  const second = h.links.add({ noteId: h.note.id, itemId, rel: 'about' }, ui)
  const removed = h.links.remove(second.link.id, ui)
  h.items.remove(itemId)
  assert.ok(h.undo.preview(removed.batchId).skipped.some(s => s.reason === 'target_missing'))
  h.undo.undo(removed.batchId); assert.equal(h.links.linksForNote(h.note.id).links.length, 0)
})

test('wiring：可选 ItemService 接线可使用真实拆分与合成 revision；未注入时服务明确拒绝', t => {
  const h = setup(t)
  const wired = createNoteServices({ db: h.db, clock: h.clock, items: h.items, newId: h.newId, userDataDir: h.dir, openPath: async () => '', notifyChanged() {} })
  const notes = wired.services.notes!, split = wired.services.noteSplit!
  const n = notes.create({ templateId: 'meeting', body: '- [ ] 接线事项' }, ui).note, p = split.preview(n.id), rev = wired.revision()
  const r = split.commit({ noteId: n.id, expectedRevision: p.revision, previewToken: p.previewToken, requestKey: 'wired-request', rows: [{ line: 0, text: '接线事项', domain: 'work' }], addToToday: false }, ui)
  assert.ok(!('conflict' in r)); assert.equal(wired.revision(), rev + 1)
  const missing = createNoteServices({ db: h.db, clock: h.clock, newId: h.newId, userDataDir: h.dir, openPath: async () => '', notifyChanged() {} })
  assert.equal(missing.services.noteSplit, undefined)
})

test('同批关联移除再重建：撤销恢复原关系；拆分来源不可手动移除', t => {
  const h = setup(t), ai = { source: 'ai', opId: 'replace-link', provider: 'p', model: 'm' } as const, itemId = h.seed()
  const old = h.links.add({ noteId: h.note.id, itemId, rel: 'about' }, ui)
  h.links.remove(old.link.id, ai)
  h.links.add({ noteId: h.note.id, itemId, rel: 'about' }, ai)
  assert.deepEqual(h.undo.preview(ai.opId).skipped, [])
  h.undo.undo(ai.opId)
  assert.equal(h.links.linksForNote(h.note.id).links[0]!.id, old.link.id)
  const source = h.notes.create({ templateId: 'meeting', body: '- [ ] 同批待办' }, ui).note
  const p = h.split.preview(source.id), batch = { ...ai, opId: 'create-remove-link' }
  const r = h.split.commit({ noteId: source.id, expectedRevision: p.revision, previewToken: p.previewToken, requestKey: 'create-and-remove', rows: [{ line: 0, text: '同批待办', domain: 'work' }], addToToday: false }, batch)
  assert.ok(!('conflict' in r))
  assert.throws(() => h.links.remove(h.links.linksForNote(source.id).links[0]!.id, batch), { code: 'BAD_PARAMS' })
  h.undo.undo(batch.opId)
  assert.equal(h.links.linksForNote(source.id).links.length, 0)
  assert.equal(h.notes.get(source.id).body, source.body)
  assert.throws(() => h.items.get(r.created[0]!.itemId), { code: 'NOT_FOUND' })
})

for (const edit of ['checked', 'inserted', 'text', 'deleted', 'duplicate'] as const) test(`返工 I1：${edit} 后仅摘块 ID 第一处有效标记，保留正文`, t => {
  const h = setup(t, '- [ ] 原任务\n\n结论'), r = commit(h); assert.ok(!('conflict' in r))
  const marker = ' ^' + r.created[0]!.blockId
  const body = edit === 'checked' ? r.note.body.replace('[ ]', '[x]')
    : edit === 'inserted' ? '参会人员\n' + r.note.body
    : edit === 'text' ? r.note.body.replace('原任务', '改写后的任务')
    : edit === 'deleted' ? r.note.body.replace(marker, '')
    : r.note.body + '\n' + r.note.body.split('\n')[0]
  h.notes.update(h.note.id, { body }, r.note.revision, ui)
  const result = h.undo.undo(r.batchId)
  assert.equal(h.notes.get(h.note.id).body, body.replace(marker, ''))
  assert.equal(result.skipped.some(s => s.reason === 'marker_moved'), edit === 'deleted')
  assert.equal(h.links.linksForNote(h.note.id).links.length, 0)
  assert.throws(() => h.items.get(r.created[0]!.itemId), { code: 'NOT_FOUND' })
})

test('返工 I1：同文字重写不认领，非任务行标记不修改', t => {
  const h = setup(t, '- [ ] 原任务'), r = commit(h); assert.ok(!('conflict' in r))
  const body = '- [ ] 原任务\n引用 ^' + r.created[0]!.blockId
  h.notes.update(h.note.id, { body }, r.note.revision, ui)
  h.undo.undo(r.batchId)
  assert.equal(h.notes.get(h.note.id).body, body)
})

test('返工 M3：全部跳过不写撤销标记与审计，返回明细且条件恢复后可撤', t => {
  const h = setup(t, '- [ ] 待办'), r = commit(h); assert.ok(!('conflict' in r))
  h.db.run('UPDATE items SET text=? WHERE id=?', '手机修改', r.created[0]!.itemId)
  const before = snapshot(h), ir = h.items.revision, nr = h.notes.revision
  const result = h.undo.undo(r.batchId)
  assert.equal(result.undone, 0); assert.equal(result.undoBatchId, undefined)
  assert.ok(result.skipped.length > 0); assert.equal(snapshot(h), before)
  assert.equal(h.items.revision, ir); assert.equal(h.notes.revision, nr)
  assert.notEqual(h.history.historyForNote(h.note.id).find(e => e.batchId === r.batchId)!.reason, '已撤销')
  h.db.run('UPDATE items SET text=? WHERE id=?', '待办', r.created[0]!.itemId)
  assert.ok(h.undo.undo(r.batchId).undone > 0)
})

test('返工 M5：服务与 RPC 拒绝移除 action，保留关系和审计；about 可正常移除', t => {
  const h = setup(t), r = commit(h); assert.ok(!('conflict' in r))
  const link = h.links.linksForNote(h.note.id).links[0]!, before = snapshot(h), nr = h.notes.revision
  const rpc = new Rpc({ items: h.items, filters: new FilterService(h.db, () => h.newId('f')), templates: new TemplateService(h.db, () => h.newId('tpl')),
    sync: null, saveFile: null, remote: null, notes: h.notes, noteLinks: h.links })
  assert.throws(() => h.links.remove(link.id, ui), { code: 'BAD_PARAMS' })
  assert.throws(() => rpc.dispatch('notes.links.remove', { linkId: link.id }), { code: 'BAD_PARAMS' })
  assert.equal(snapshot(h), before); assert.equal(h.notes.revision, nr)
  const added = h.links.add({ noteId: h.note.id, itemId: r.created[0]!.itemId, rel: 'about' }, ui)
  rpc.dispatch('notes.links.remove', { linkId: added.link.id })
  assert.equal(h.links.linksForNote(h.note.id).links.length, 1)
})

test('返工 M2：历史保留原因用中文，撤销预览携带事项文字与笔记标题', t => {
  const h = setup(t, '- [ ] 核收图纸'), r = commit(h); assert.ok(!('conflict' in r))
  h.items.patch(r.created[0]!.itemId, { text: '人工修改图纸' })
  const plan = h.undo.preview(r.batchId)
  assert.equal(plan.skipped.find(s => s.entity === 'item')?.label, '人工修改图纸')
  assert.ok(plan.skipped.every(s => !!s.label))
  assert.equal(h.history.historyForNote(h.note.id).find(e => e.batchId === r.batchId)!.reason, '创建后已被修改')
})

test('返工 M4：拆分与关联的反向批次摘要明确标为撤销', t => {
  const h = setup(t), r = commit(h); assert.ok(!('conflict' in r))
  const undo = h.undo.undo(r.batchId)
  assert.equal(h.history.historyForNote(h.note.id).find(e => e.batchId === undo.undoBatchId)!.summary, '撤销拆分')
  const added = h.links.add({ noteId: h.note.id, itemId: h.seed(), rel: 'about' }, ui)
  const removed = h.undo.undo(added.batchId)
  assert.equal(h.history.historyForNote(h.note.id).find(e => e.batchId === removed.undoBatchId)!.summary, '撤销关联')
})

test('返工 M6：单批撤销预览异常不拖垮历史，原始错误仅写日志', t => {
  const h = setup(t), r = commit(h); assert.ok(!('conflict' in r))
  const ai = { source: 'ai', opId: 'bad-ai', provider: 'p', model: 'm' } as const
  h.notes.update(h.note.id, { title: 'AI标题' }, r.note.revision, ai)
  h.db.run("INSERT INTO edit_log(item_id,field,op,old_value,new_value,at_ms,source,batch_id,result) VALUES (?,'text','set','\"a\"','\"b\"',1,'ai',?,NULL)", h.seed(), ai.opId)
  const log = t.mock.method(console, 'error', () => {})
  const history = h.history.historyForNote(h.note.id), bad = history.find(e => e.batchId === ai.opId)!
  assert.equal(bad.canUndo, false); assert.equal(bad.reason, '无法核对撤销状态，请检查日志')
  assert.equal(history.find(e => e.batchId === r.batchId)!.canUndo, true)
  assert.equal(log.mock.callCount(), 1)
  assert.ok(!JSON.stringify(history).includes('AiUnavailable'))
})

for (const source of ['ai', 'ui'] as const) test(`返工 M7：${source} 批次 baseline 完整保留 null 键及既有元数据`, t => {
  const h = setup(t, '- [ ] 待办'), origin = source === 'ai' ? { source, opId: 'baseline-ai', provider: 'p', model: 'm' } as const : ui
  let expected: Record<string, unknown> | undefined
  const inTx = h.items.inTx.bind(h.items)
  t.mock.method(h.items, 'inTx', (fn: Parameters<typeof h.items.inTx>[0]) => inTx(tx => {
    const create = tx.create.bind(tx)
    return fn({ ...tx, create: (...args: Parameters<typeof tx.create>) => { const out = create(...args); expected = out.baseline; return out } })
  }))
  const p = h.split.preview(h.note.id)
  const r = h.split.commit({ noteId: p.noteId, expectedRevision: p.revision, previewToken: p.previewToken, requestKey: 'baseline-key', rows: [{ line: 0, text: '待办', domain: 'work' }], addToToday: false }, origin)
  assert.ok(!('conflict' in r)); assert.ok(expected)
  const meta = JSON.parse(h.db.get<{ meta: string }>('SELECT meta FROM op_batches WHERE id=?', r.batchId)!.meta)
  assert.deepEqual(meta.baselines[r.created[0]!.itemId], expected)
  assert.ok(Object.values(expected).some(v => v === null))
  if (source === 'ai') { assert.equal(meta.provider, 'p'); assert.equal(meta.model, 'm') }
})

test('返工 M8：无来源事项不向 JS 载入无关批次，已清理来源按事项精确找回', t => {
  const h = setup(t), r = commit(h); assert.ok(!('conflict' in r))
  for (let i = 0; i < 40; i++) h.db.run("INSERT INTO op_batches(id,source,kind,at_ms,meta) VALUES (?,'ui','note.split',?,?)", 'noise-' + i, i, JSON.stringify({ sources: [{ id: 'gone-' + i, title: '无关', templateId: 'meeting', itemIds: ['other-' + i] }] }))
  const all = h.db.all.bind(h.db), loaded: number[] = []
  t.mock.method(h.db, 'all', (sql: string, ...args: Parameters<typeof h.db.all> extends [string, ...infer P] ? P : never) => {
    const rows = all(sql, ...args)
    if (sql.includes('op_batches')) loaded.push(rows.length)
    return rows
  })
  assert.equal(h.links.relatedForItem(h.seed()).from, null)
  assert.ok(loaded.every(n => n <= 1))
  h.notes.trash(h.note.id, r.note.revision, ui); h.notes.purgeDue(h.clock.nowMs() + 31 * 86400000)
  assert.equal(h.links.relatedForItem(r.created[0]!.itemId).from!.state, 'purged')
})
