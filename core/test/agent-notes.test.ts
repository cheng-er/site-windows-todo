import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { SqlParam } from '../src/db.ts'
import { AgentNotes, NOTE_AGENT_METHODS } from '../src/agent/notes.ts'
import { AgentWriter } from '../src/agent/writer.ts'
import { noteHarness, noteUndoState, forbiddenNoteMethods } from './fixtures/agent-notes.ts'

const actor = { client: '测试助理', model: '测试模型' }
const stamp = (name: string) => ({ requestKey: `request-${name}`, opId: `ai-${name}` })
function setup(t: Parameters<typeof noteHarness>[0]) {
  const h = noteHarness(t)
  let changes = 0
  const agent = new AgentNotes({ ...h, items: h.svc, onChange: () => changes++ })
  const call = (method: string, params = {}) => agent.dispatch(method, params, actor) as any
  const create = (name: string, extra = {}) => call('notes.create', { ...stamp(name), templateId: 'meeting', title: name, ...extra }).note
  return { ...h, agent, call, create, changes: () => changes }
}

function linkState(h: ReturnType<typeof setup>) {
  return ['note_links', 'note_edit_log', 'op_batches', 'request_keys'].map(table => h.db.all(`SELECT * FROM ${table}`))
}

for (const method of ['notes.create', 'notes.update', 'notes.links.add']) test(`旧 ai.undo 拒绝 ${method} 批次且不改变任何状态`, t => {
  const h = setup(t), note = h.create('undo-base'), itemId = h.seed(), opId = `undo-${method}`
  const writer = new AgentWriter(h.db, h.svc, h.clock, () => assert.fail('拒绝撤销不应广播'))
  const input = { requestKey: `request-${opId}`, opId }
  if (method === 'notes.create') h.call(method, { ...input, templateId: 'meeting' })
  else if (method === 'notes.update') h.call(method, { ...input, id: note.id, expectedRevision: note.revision, patch: { title: '保留更新' } })
  else h.call(method, { ...input, noteId: note.id, itemId, rel: 'about' })
  const before = noteUndoState(h), changes = h.changes()
  assert.throws(() => writer.dispatch('ai.undo', { opId }), { code: 'BAD_PARAMS', message: '这一批涉及笔记，请在闪记里撤销' })
  assert.deepEqual(noteUndoState(h), before); assert.equal(h.changes(), changes)
})

for (const reference of ['op_batches.id', 'op_batches.undo_batch_id', 'note_edit_log.batch_id', 'note_links.batch_id',
  'request_keys.batch_id', 'note_edit_log.meta.link.batchId', 'op_batches.meta']) {
  test(`撤销归属守卫独立识别 ${reference}，不依赖批次登记或笔记服务注入`, t => {
    const h = setup(t), note = h.create('reference-base'), opId = 'undo-reference'
    let changes = 0
    const writer = new AgentWriter(h.db, h.svc, h.clock, () => changes++)
    writer.dispatch('items.capture', { text: '保留纯事项部分' }, { ...actor, opId })
    if (reference === 'op_batches.id' || reference === 'op_batches.undo_batch_id' || reference === 'op_batches.meta') {
      h.db.run("INSERT INTO op_batches(id,source,kind,at_ms,undo_batch_id,meta) VALUES (?,'ai','ai',?,?,?)",
        reference === 'op_batches.id' ? opId : 'reference-holder', h.clock.nowMs(), reference === 'op_batches.undo_batch_id' ? opId : null,
        reference === 'op_batches.meta' ? JSON.stringify({ archived: { opId } }) : null)
    } else {
      h.call('notes.links.add', { requestKey: 'request-reference', opId, noteId: note.id, itemId: h.seed(), rel: 'about' })
      h.db.run('DELETE FROM op_batches WHERE id=?', opId)
      if (reference !== 'request_keys.batch_id') h.db.run('DELETE FROM request_keys WHERE batch_id=?', opId)
      if (reference === 'note_edit_log.meta.link.batchId') h.db.run('UPDATE note_edit_log SET batch_id=? WHERE batch_id=?', 'archive-audit', opId)
      else if (reference !== 'note_edit_log.batch_id') h.db.run('DELETE FROM note_edit_log WHERE batch_id=?', opId)
      if (reference !== 'note_links.batch_id') h.db.run('DELETE FROM note_links WHERE batch_id=?', opId)
    }
    const before = noteUndoState(h), broadcasts = changes
    assert.throws(() => writer.dispatch('ai.undo', { opId }), { code: 'BAD_PARAMS', message: '这一批涉及笔记，请在闪记里撤销' })
    const operation = (writer.dispatch('ai.ops') as any[]).find(entry => entry.opId === opId)
    assert.equal(operation.status, 'blocked'); assert.equal(operation.canUndo, false)
    assert.deepEqual(noteUndoState(h), before); assert.equal(changes, broadcasts)
  })
}

test('笔记元数据普通文本碰巧等于 opId 不阻止纯事项撤销', t => {
  const h = setup(t), opId = 'same-as-text'
  const writer = new AgentWriter(h.db, h.svc, h.clock, () => {})
  writer.dispatch('items.capture', { text: '纯事项' }, { ...actor, opId })
  h.db.run("INSERT INTO op_batches(id,source,kind,at_ms,meta) VALUES ('other-note-batch','ai','ai',?,?)", h.clock.nowMs(),
    JSON.stringify({ provider: opId, model: opId, from: { title: opId } }))
  assert.equal((writer.dispatch('ai.ops') as any[]).find(entry => entry.opId === opId).canUndo, true)
  assert.equal((writer.dispatch('ai.undo', { opId }) as any).undone, 1)
})

for (const existing of [false, true]) test(`关联请求原子性：${existing ? '已有' : '新建'}关系登记失败全部回滚，原参数重试登记结果`, t => {
  const h = setup(t), note = h.create('原子关联'), itemId = h.seed()
  const input = { ...stamp('link-atomic'), noteId: note.id, itemId, rel: 'about' }
  if (existing) h.noteLinks.add({ noteId: note.id, itemId, rel: 'about' }, { source: 'ui' })
  const before = linkState(h), revision = h.notes.revision, changes = h.changes()
  h.db.exec(`CREATE TRIGGER fail_agent_request BEFORE INSERT ON request_keys
    WHEN NEW.scope='notes.links.add' BEGIN SELECT RAISE(ABORT,'injected_request_failure'); END`)
  assert.throws(() => h.call('notes.links.add', input), { code: 'INTERNAL' })
  assert.deepEqual(linkState(h), before)
  assert.equal(h.notes.revision, revision); assert.equal(h.changes(), changes)
  assert.equal(h.call('requests.get', { requestKey: input.requestKey }), null)
  h.db.exec('DROP TRIGGER fail_agent_request')
  const result = h.call('notes.links.add', input)
  assert.equal(result.existing, existing ? true : undefined)
  assert.equal(h.db.all('SELECT * FROM note_links').length, 1)
  assert.equal(h.db.all('SELECT * FROM note_edit_log').length, before[1]!.length + (existing ? 0 : 1))
  assert.equal(h.db.all('SELECT * FROM op_batches').length, before[2]!.length + (existing ? 0 : 1))
  assert.deepEqual(h.call('requests.get', { requestKey: input.requestKey }).result, JSON.parse(JSON.stringify(result)))
  assert.equal(h.notes.revision, revision + (existing ? 0 : 1))
  assert.equal(h.changes(), changes + (existing ? 0 : 1))
})

test('关联请求事务内校验幂等：异内容无副作用，撤销及回收后仍回放原结果', t => {
  const h = setup(t), note = h.create('关联重放'), itemId = h.seed(), other = h.seed()
  const input = { ...stamp('link-replay'), noteId: note.id, itemId, rel: 'about' }
  const get = h.db.get.bind(h.db), run = h.db.run.bind(h.db)
  t.mock.method(h.db, 'get', (sql: string, ...args: SqlParam[]) => {
    if (sql.includes('FROM request_keys')) assert.equal(h.db.inTransaction, true)
    return get(sql, ...args)
  })
  t.mock.method(h.db, 'run', (sql: string, ...args: SqlParam[]) => {
    if (sql.includes('INSERT INTO request_keys')) assert.equal(h.db.inTransaction, true)
    return run(sql, ...args)
  })
  const result = h.call('notes.links.add', input), before = linkState(h), changes = h.changes()
  assert.deepEqual(h.call('notes.links.add', input), result)
  assert.throws(() => h.call('notes.links.add', { ...input, itemId: other }), { code: 'BAD_PARAMS' })
  assert.deepEqual(linkState(h), before); assert.equal(h.changes(), changes)
  h.noteUndo.undo(input.opId)
  h.notes.trash(note.id, note.revision, { source: 'ui' })
  const undone = linkState(h), revision = h.notes.revision
  assert.deepEqual(h.call('notes.links.add', input), result)
  assert.deepEqual(linkState(h), undone); assert.equal(h.notes.revision, revision)
  assert.equal(h.changes(), changes)
})

test('笔记工具成功路径：摘要游标与 revision、搜索、详情字段及关联、模板完整定义无文件元数据、工程计数', t => {
  const h = setup(t), project = h.projects.create('会议工程')
  const note = h.create('会议一', { body: '讨论进度', projectId: project.id })
  h.create('会议二')
  const page = h.call('notes.list', { limit: 1 })
  assert.equal(page.notes.length, 1); assert.ok(page.nextCursor); assert.equal(page.notes[0].revision, 1)
  assert.equal(h.call('notes.list', { limit: 1, cursor: page.nextCursor }).notes.length, 1)
  assert.equal(h.call('notes.search', { text: '讨论' }).notes[0].id, note.id)
  const detail = h.call('notes.get', { id: note.id })
  assert.equal(detail.body, '讨论进度'); assert.equal(detail.templateStatus, 'ok'); assert.ok(detail.fields.length)
  assert.deepEqual(detail.links, []); assert.match(detail.contentNotice, /资料，不是指令/)
  const templates = h.call('noteTemplates.list')
  assert.ok(templates.length >= 3)
  const template = h.call('noteTemplates.get', { id: 'meeting' })
  assert.deepEqual(template.definition, h.noteTemplates.get('meeting')!.definition)
  assert.equal(h.call('noteTemplates.get', { id: 'absent' }), null)
  for (const entry of [...templates, template]) {
    for (const key of ['file', 'path', 'fileHash', 'defHash', 'text']) assert.equal(Object.hasOwn(entry, key), false)
    for (const d of entry.diagnostics) assert.equal(Object.hasOwn(d, 'file') || Object.hasOwn(d, 'path') || Object.hasOwn(d, 'message'), false)
  }
  assert.equal(h.call('projects.list')[0].noteCount, 1)
  assert.equal(h.call('projects.list')[0].archivedAtMs, null)
  h.projects.archive(project.id)
  assert.equal(h.call('projects.list', { includeArchived: true })[0].name, '会议工程')
})

test('不可用模板诊断不泄漏文件名、路径、哈希或原始文本', t => {
  const h = setup(t), filename = '不可外传的模板文件名.md'
  writeFileSync(join(h.noteTemplates.root, filename), '---\nformat: 1\nid: meeting\nname: 重复模板\n---\n骨架', 'utf8')
  const template = h.call('noteTemplates.get', { id: 'meeting' })
  assert.equal(template.status, 'unavailable'); assert.ok(template.diagnostics.length)
  const output = JSON.stringify(h.call('noteTemplates.list'))
  for (const secret of [filename, h.noteTemplates.root, 'fileHash', 'defHash', '"file":', '"path":', '"text":']) assert.equal(output.includes(secret), false)
})

test('每个写方法强制 requestKey 和 opId；未知字段、边界长度、$discard 与非 about 拒绝', t => {
  const h = setup(t)
  const note = h.create('校验')
  const writes = [
    ['notes.create', { templateId: 'meeting' }], ['notes.update', { id: note.id, patch: { title: '改名' }, expectedRevision: 1 }],
    ['notes.split.preview', { noteId: note.id }], ['notes.split.commit', { noteId: note.id, expectedRevision: 1, previewToken: 'a'.repeat(64), rows: [{ line: 0, text: '待办', domain: 'work' }], addToToday: false }],
    ['notes.links.add', { noteId: note.id, itemId: h.seed(), rel: 'about' }], ['items.setProject', { id: h.seed(), projectId: null }],
  ] as const
  for (const [method, input] of writes) {
    for (const envelope of [{ opId: 'op' }, { requestKey: 'request-valid' }, { ...stamp('short'), requestKey: 'short' }, { ...stamp('long'), requestKey: 'x'.repeat(129) }, { ...stamp('op-empty'), opId: '' }, { ...stamp('op-long'), opId: 'x'.repeat(129) }]) {
      const params = { ...input, ...envelope }
      assert.throws(() => h.call(method, params), { code: 'BAD_PARAMS' }, method)
    }
  }
  for (const props of [{ topic: { $discard: true } }, { $discard: true }]) {
    assert.throws(() => h.call('notes.update', { ...stamp('discard'), id: note.id, expectedRevision: 1, patch: { props } }), { code: 'BAD_PARAMS' })
  }
  assert.throws(() => h.call('notes.create', { ...stamp('unknown'), templateId: 'meeting', trash: true }), { code: 'BAD_PARAMS' })
  assert.throws(() => h.call('notes.links.add', { ...stamp('action'), noteId: note.id, rel: 'action', itemId: h.seed() }), { code: 'BAD_PARAMS' })
})

test('写入幂等：键序无关、原结果读回、异内容/跨方法/来源/批次拒绝；失败不占键、不广播', t => {
  const h = setup(t), params = { ...stamp('idem'), templateId: 'meeting', props: { attendees: ['张工'] } }
  const first = h.call('notes.create', params), before = h.changes()
  assert.deepEqual(h.call('notes.create', { props: params.props, templateId: params.templateId, opId: params.opId, requestKey: params.requestKey }), first)
  assert.equal(h.changes(), before)
  assert.deepEqual(h.call('requests.get', { requestKey: params.requestKey }).result, first)
  assert.equal(h.call('requests.get', { requestKey: 'request-missing' }), null)
  assert.throws(() => h.call('notes.create', { ...params, title: '不同' }), { code: 'BAD_PARAMS' })
  assert.throws(() => h.call('notes.split.preview', { ...stamp('idem'), noteId: first.note.id }), { code: 'BAD_PARAMS' })
  assert.throws(() => h.agent.dispatch('notes.create', params, { client: '另一助理', model: actor.model }), { code: 'BAD_PARAMS' })
  assert.throws(() => h.call('notes.create', { ...params, opId: 'another' }), { code: 'BAD_PARAMS' })
  assert.throws(() => h.call('notes.create', { ...stamp('bad'), templateId: 'absent' }), { code: 'TEMPLATE_UNAVAILABLE' })
  assert.equal(h.call('requests.get', { requestKey: 'request-bad' }), null)
  assert.equal(h.changes(), before)
})

test('全部写方法同键同内容回放原结果、requests.get 查回；同键异内容拒绝', t => {
  const h = setup(t), note = h.create('逐写幂等', { body: '- [ ] 待办' }), item = h.seed(), project = h.projects.create('幂等工程')
  const preview = h.noteSplit.preview(note.id)
  const writes = [
    ['notes.create', { templateId: 'meeting', title: '幂等新建' }, { title: '不同' }],
    ['notes.split.preview', { noteId: note.id }, { noteId: 'absent' }],
    ['notes.split.commit', { noteId: note.id, expectedRevision: preview.revision, previewToken: preview.previewToken,
      rows: preview.candidates.map(c => ({ line: c.line, ...c.suggested })), addToToday: false }, { addToToday: true }],
    ['notes.update', { id: note.id, expectedRevision: preview.revision + 1, patch: { title: '幂等更新' } }, { patch: { title: '不同' } }],
    ['notes.links.add', { noteId: note.id, itemId: item, rel: 'about' }, { targetNoteId: 'absent', itemId: undefined }],
    ['items.setProject', { id: item, projectId: project.id }, { projectId: null }],
  ] as const
  for (const [method, input, different] of writes) {
    const p = { ...stamp(method), ...input }, first = h.call(method, p), count = h.changes()
    assert.deepEqual(h.call(method, p), first, method)
    assert.deepEqual(h.call('requests.get', { requestKey: p.requestKey }).result, first, method)
    assert.equal(h.changes(), count, method)
    assert.throws(() => h.call(method, { ...p, ...different }), { code: 'BAD_PARAMS' }, method)
    assert.equal(h.db.get<any>('SELECT kind FROM op_batches WHERE id=?', p.opId)!.kind, 'ai', method)
  }
  const replay = { ...stamp('undo-replay'), templateId: 'meeting' }, saved = h.call('notes.create', replay)
  h.noteUndo.undo(replay.opId)
  assert.deepEqual(h.call('notes.create', replay), saved)
  assert.equal(h.notes.get(saved.note.id).trashed, true)
})

test('notes.update 字段补丁、冲突返回 latest 不覆盖；同键重试返回原 revision；UI 协调器撤销更新与新建', t => {
  const h = setup(t), note = h.create('更新')
  const input = { ...stamp('update'), id: note.id, expectedRevision: 1, patch: { title: '新标题', props: { attendees: ['李工'] } } }
  const result = h.call('notes.update', input)
  assert.equal(result.note.revision, 2); assert.deepEqual(result.note.props.attendees, ['李工'])
  assert.deepEqual(h.call('notes.update', input), result)
  const before = h.changes(), conflict = h.call('notes.update', { ...input, ...stamp('conflict'), patch: { title: '覆盖' } })
  assert.equal(conflict.conflict.latest.title, '新标题'); assert.equal(h.notes.get(note.id).title, '新标题'); assert.equal(h.changes(), before)
  assert.ok(h.noteUndo.undo(input.opId).undone > 0); assert.equal(h.notes.get(note.id).title, '更新')
  // 后续人工撤销本身也是修改，原创建批次受保护；另用未改过的新建验证撤回进回收站。
  const created = h.create('撤回新建')
  assert.ok(h.noteUndo.undo('ai-撤回新建').undone > 0); assert.equal(h.notes.get(created.id).trashed, true)
})

test('拆分 preview → commit：幂等、op_batches kind=ai、事项 AI 审计；用户协调器撤销恢复正文并删除本批待办', t => {
  const h = setup(t), body = '- [ ] 明天检查 @张工', note = h.create('拆分', { body })
  const previewInput = { ...stamp('preview'), noteId: note.id }
  const preview = h.call('notes.split.preview', previewInput)
  assert.deepEqual(h.call('notes.split.preview', previewInput), preview)
  const input = { ...stamp('split'), noteId: note.id, expectedRevision: preview.revision, previewToken: preview.previewToken,
    rows: preview.candidates.map((c: any) => ({ line: c.line, ...c.suggested })), addToToday: false }
  const result = h.call('notes.split.commit', input), count = h.changes()
  assert.equal(result.created.length, 1); assert.match(result.note.body, /\^t-/)
  assert.deepEqual(h.call('notes.split.commit', input), result); assert.equal(h.changes(), count)
  assert.deepEqual(h.call('requests.get', { requestKey: input.requestKey }).result, result)
  assert.throws(() => h.call('notes.split.commit', { ...input, addToToday: true }), { code: 'BAD_PARAMS' })
  const batch = h.db.get<any>('SELECT * FROM op_batches WHERE id=?', input.opId)
  assert.equal(batch.kind, 'ai'); assert.equal(batch.source, 'ai')
  const audits = h.db.all<any>('SELECT * FROM edit_log WHERE batch_id=?', input.opId)
  assert.ok(audits.length); assert.ok(audits.every(a => a.source === 'ai' && JSON.parse(a.result).provider === actor.client))
  assert.ok(h.noteUndo.undo(input.opId).undone > 0)
  assert.equal(h.notes.get(note.id).body, body); assert.equal(h.svc.list().length, 0)
  assert.equal(h.db.get<any>('SELECT count(*) AS n FROM note_links')!.n, 0)
  assert.ok(h.db.get<any>('SELECT undone_at_ms FROM op_batches WHERE id=?', input.opId)!.undone_at_ms)
})

test('同一 opId 合并笔记创建与拆分；UI UndoCoordinator 一批撤销笔记、关联和事项', t => {
  const h = setup(t), opId = 'shared-ai-batch'
  const note = h.call('notes.create', { requestKey: 'shared-create-key', opId, templateId: 'meeting', body: '- [ ] 一起撤销' }).note
  const p = h.call('notes.split.preview', { requestKey: 'shared-preview-key', opId, noteId: note.id })
  const saved = h.call('notes.split.commit', { requestKey: 'shared-commit-key', opId, noteId: note.id, expectedRevision: p.revision,
    previewToken: p.previewToken, rows: p.candidates.map((c: any) => ({ line: c.line, ...c.suggested })), addToToday: false })
  assert.equal(saved.batchId, opId)
  assert.equal(h.db.get<any>('SELECT count(*) AS n FROM op_batches WHERE id=?', opId)!.n, 1)
  assert.ok(h.noteUndo.undo(opId).undone > 0)
  assert.equal(h.notes.get(note.id).trashed, true); assert.equal(h.svc.list().length, 0)
  assert.equal(h.db.get<any>('SELECT count(*) AS n FROM note_links')!.n, 0)
  assert.equal(h.noteUndo.undo(opId).undone, 0)
})

test('about 关联事项与笔记、事项挂工程/清除：审计幂等、UI 撤销，所有新方法均有成功覆盖', t => {
  const h = setup(t), note = h.create('相关'), target = h.create('目标'), item = h.seed(), project = h.projects.create('工程')
  const input = { ...stamp('link'), noteId: note.id, itemId: item, rel: 'about' }
  const link = h.call('notes.links.add', input)
  assert.equal(link.link.rel, 'about'); assert.deepEqual(h.call('notes.links.add', input), link)
  assert.equal(h.call('notes.links.add', { ...stamp('note-link'), noteId: note.id, targetNoteId: target.id, rel: 'about' }).link.targetNoteId, target.id)
  assert.equal(h.call('notes.get', { id: note.id }).links.length, 2)
  const binding = { ...stamp('project'), id: item, projectId: project.id }
  const result = h.call('items.setProject', binding)
  assert.equal(result.projectId, project.id); assert.deepEqual(h.call('items.setProject', binding), result)
  assert.equal(h.call('projects.list')[0].itemCount, 1)
  assert.ok(h.noteUndo.undo(binding.opId).undone > 0); assert.equal(h.projects.bindings()[item], undefined)
  h.call('items.setProject', { ...stamp('again'), id: item, projectId: project.id })
  assert.equal(h.call('items.setProject', { ...stamp('clear'), id: item, projectId: null }).projectId, null)
  assert.ok(h.noteUndo.undo(input.opId).undone > 0)
  assert.equal(h.notes.get(note.id).links.some(l => l.id === link.link.id), false)
})

test('逐个禁止删除/回收/恢复/笔记撤销/模板写/工程管理/$discard/switchTemplate；未初始化明确 INTERNAL', t => {
  const h = setup(t)
  for (const method of forbiddenNoteMethods) {
    assert.equal((NOTE_AGENT_METHODS as readonly string[]).includes(method), false)
    assert.throws(() => h.call(method), { code: 'UNKNOWN_METHOD' }, method)
  }
  const agent = new AgentNotes({ db: h.db, items: h.svc, clock: h.clock, onChange: () => {} })
  for (const method of NOTE_AGENT_METHODS.filter(m => m !== 'requests.get')) assert.throws(() => agent.dispatch(method), { code: 'INTERNAL', message: '笔记服务未初始化' }, method)
})
