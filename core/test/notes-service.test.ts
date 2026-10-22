import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { NoteConflictError, NoteService } from '../src/notes/note-service.ts'
import { NoteTemplateStore } from '../src/notes/template-store.ts'
import { RpcError } from '../src/errors.ts'
import { canonicalNoteTemplateJson } from '../src/notes/template-normalize.ts'
import { localInstant, todayKey } from '../src/domain/date.ts'
import type { NoteOrigin, NoteUiOrigin } from '../src/notes/note-types.ts'
import { makeHarness } from './helpers.ts'

const ui = { source: 'ui' } as const
const ai = { source: 'ai', opId: 'ai_operation', provider: 'provider', model: 'model' } as const
const DAY = 86400000
function setup(t: TestContext) {
  const h = makeHarness(), dir = fs.mkdtempSync(join(tmpdir(), 'shanji-note-service-'))
  t.after(() => { h.db.close(); fs.rmSync(dir, { recursive: true, force: true }) })
  let seeded = false, n = 0
  const templates = new NoteTemplateStore(dir, () => h.clock.nowMs(), { getFlag: () => seeded, setFlag: () => { seeded = true } })
  templates.ensureSeeded()
  const service = new NoteService({ db: h.db, clock: h.clock, newId: prefix => `${prefix}_${++n}`, templates })
  return { ...h, dir, templates, service, newId: (prefix: string) => `${prefix}_${++n}` }
}
type Harness = ReturnType<typeof setup>
function custom(h: Harness, fields = '[{key: value, label: 原字段, type: text}, {key: spare, label: 保留, type: text}]', extra = '') {
  const text = `---\nformat: 1\nid: custom\nname: 自定义\nfields: ${fields}\n${extra}---\n骨架正文\n`
  const entry = h.templates.get('custom')
  assert.ok(h.templates.save({ file: 'custom.md', text, expectedFileHash: entry?.fileHash ?? null }).ok)
  return h.templates.get('custom')!
}
function seedNote(h: Harness, props = { value: '原值', spare: '保留值' }) {
  if (!h.templates.get('custom')) custom(h)
  return h.service.create({ templateId: 'custom', props }, ui).note
}
function logs(h: Harness, id?: string) {
  return h.db.all<{ id: number; at_ms: number; source: string; op: string; field: string | null; old_value: string | null; new_value: string | null; rev_before: number | null; rev_after: number | null; batch_id: string; meta: string | null }>(
    `SELECT * FROM note_edit_log${id ? ' WHERE note_id=?' : ''} ORDER BY id`, ...(id ? [id] : []))
}
const code = (expected: string) => (error: unknown) => error instanceof RpcError && error.code === expected
function state(h: Harness) {
  return JSON.stringify(['notes', 'note_template_snapshots', 'note_edit_log', 'op_batches', 'meta'].map(table => h.db.all(`SELECT * FROM ${table} ORDER BY rowid`)))
}

test('创建：骨架、默认值、标题预填、系统列与快照去重在同一事务写入', t => {
  const h = setup(t), { note } = h.service.create({ templateId: 'meeting' }, ui)
  assert.match(note.body, /## 议题/)
  assert.equal(note.props.kind, 'weekly')
  assert.equal(note.revision, 1)
  assert.equal(h.service.revision, 1)
  assert.equal(h.db.get<{ n: number }>('SELECT count(*) AS n FROM note_template_snapshots')!.n, 1)
  h.service.create({ templateId: 'meeting', body: '', title: '' }, ui)
  assert.equal(h.db.get<{ n: number }>('SELECT count(*) AS n FROM note_template_snapshots')!.n, 1)
  const snapshot = h.db.get<{ definition: string }>('SELECT definition FROM note_template_snapshots')!
  assert.equal(snapshot.definition, canonicalNoteTemplateJson(h.templates.get('meeting')!.definition!))
})

test('创建：业务日标题式、默认值覆盖和默认领域；显式空正文/标题保留', t => {
  const h = setup(t)
  custom(h, '[{key: value, label: 字段, type: text, default: 默认}, {key: date, label: 日期, type: date, default: today}]', 'title: "{{$date:YYYY/MM/DD}} {{value}}"\nsystem: {domain: {show: true, default: daily}}\n')
  const n = h.service.create({ templateId: 'custom', props: { value: '覆盖' }, businessDate: '2026-10-22' }, ui).note
  assert.equal(n.title, '2026/10/22 覆盖'); assert.equal(n.domain, 'daily')
  assert.match(n.props.date as string, /^\d{4}-\d{2}-\d{2}$/)
  const blank = h.service.create({ templateId: 'custom', body: '', title: '' }, ui).note
  assert.equal(blank.title, ''); assert.equal(blank.body, '')
  assert.equal(logs(h, n.id)[0]!.op, 'create')
})

test('创建：模板损坏或缺失拒绝，不写快照/笔记/审计/AI 批次', t => {
  const h = setup(t); custom(h)
  fs.writeFileSync(join(h.templates.root, 'custom.md'), '---\nid: custom\nformat: 9\nname: 损坏\n---\n')
  const before = state(h)
  for (const templateId of ['custom', 'missing']) assert.throws(() => h.service.create({ templateId }, ai), code('TEMPLATE_UNAVAILABLE'))
  assert.equal(state(h), before); assert.equal(h.service.revision, 0)
})

test('更新：值/null/discard 三种补丁；未改键原样保留；未知键及当前字段 discard 拒绝', t => {
  const h = setup(t), original = seedNote(h)
  custom(h, '[{key: value, label: 当前字段, type: text}]')
  const changed = h.service.update(original.id, { props: { value: null } }, 1, ui).note
  assert.deepEqual(changed.props, { value: null, spare: '保留值' })
  assert.equal(changed.fields.find(f => f.key === 'spare')!.label, '保留')
  assert.equal(changed.fields.find(f => f.key === 'spare')!.state, 'orphan')
  const discarded = h.service.update(original.id, { props: { value: '新值', spare: { $discard: true } } }, 2, ui).note
  assert.deepEqual(discarded.props, { value: '新值' })
  assert.throws(() => h.service.update(original.id, { props: { unknown: 'bad' } }, 3, ui), code('BAD_FIELD'))
  assert.throws(() => h.service.update(original.id, { props: { value: { $discard: true } } }, 3, ui), code('BAD_FIELD'))
})

test('更新：系统字段只存系统列，工程必须有效且未归档，清空工程允许', t => {
  const h = setup(t), n = seedNote(h)
  h.db.run("INSERT INTO projects(id,name,name_key,created_at_ms,updated_at_ms) VALUES ('prj_1','工程','工程',1,1)")
  const changed = h.service.update(n.id, { title: '标题', body: '正文', domain: 'daily', projectId: 'prj_1', businessDate: '2026-10-22' }, 1, ui).note
  assert.equal(changed.projectId, 'prj_1'); assert.equal(changed.domain, 'daily'); assert.equal(changed.businessDate, '2026-10-22')
  assert.deepEqual(changed.props, n.props)
  h.db.run("UPDATE projects SET archived_at_ms=2 WHERE id='prj_1'")
  // 未改的归档工程可随正文保留。
  h.service.update(n.id, { body: '继续编辑' }, 2, ui)
  const saved = h.service.update(n.id, { projectId: 'prj_1', title: '整表单保存' }, 3, ui).note
  assert.equal(saved.projectId, 'prj_1'); assert.equal(saved.title, '整表单保存')
  assert.equal(logs(h, n.id).filter(l => l.field === 'projectId').length, 1)
  assert.throws(() => h.service.update(n.id, { projectId: 'prj_1' }, 4, ui), code('NO_CHANGE'))
  assert.throws(() => h.service.create({ templateId: 'custom', projectId: 'prj_1' }, ui), code('BAD_FIELD'))
  h.db.run("INSERT INTO projects(id,name,name_key,created_at_ms,updated_at_ms,archived_at_ms) VALUES ('prj_2','归档','归档',1,1,2)")
  for (const projectId of ['missing', 'prj_2']) assert.throws(() => h.service.update(n.id, { projectId }, 4, ui), code('BAD_FIELD'))
  assert.equal(h.service.update(n.id, { projectId: null }, 4, ui).note.projectId, null)
  assert.throws(() => h.service.update(n.id, { props: { domain: 'daily' } }, 5, ui), code('BAD_FIELD'))
})

for (const method of ['update', 'switchTemplate', 'trash'] as const) {
  test(`乐观锁：${method} 冲突含最新版且所有表与服务 revision 不变`, t => {
    const h = setup(t), n = seedNote(h)
    const latest = h.service.update(n.id, { title: '竞争者' }, 1, ui).note, before = state(h), revision = h.service.revision
    const call = () => method === 'update' ? h.service.update(n.id, { title: '我的' }, 1, ai)
      : method === 'switchTemplate' ? h.service.switchTemplate(n.id, 'journal', 1, ui) : h.service.trash(n.id, 1, ui)
    assert.throws(call, e => e instanceof NoteConflictError && e.latest.revision === latest.revision && e.latest.title === '竞争者')
    assert.equal(state(h), before); assert.equal(h.service.revision, revision)
  })
}

test('NO_CHANGE：空补丁、相同字段/props、同模板和未删除恢复都不写入', t => {
  const h = setup(t), n = seedNote(h), before = state(h), revision = h.service.revision
  for (const patch of [{}, { title: n.title, props: n.props }, { body: n.body }]) assert.throws(() => h.service.update(n.id, patch, 1, ai), code('NO_CHANGE'))
  assert.throws(() => h.service.switchTemplate(n.id, 'custom', 1, ui), code('NO_CHANGE'))
  assert.throws(() => h.service.restore(n.id, ui), code('NO_CHANGE'))
  assert.equal(state(h), before); assert.equal(h.service.revision, revision)
})

test('自动采纳：兼容定义在空补丁保存时采纳；孤儿标签跨多次采纳保留', t => {
  const h = setup(t), n = seedNote(h)
  const updated = custom(h, '[{key: value, label: 新标签, type: text}]')
  assert.equal(h.service.get(n.id).templateStatus, 'updated')
  const adopted = h.service.update(n.id, {}, 1, ui).note
  assert.equal(adopted.defHash, updated.defHash); assert.equal(adopted.templateStatus, 'ok')
  assert.equal(logs(h, n.id).filter(l => l.op === 'template_adopt').length, 1)
  custom(h, '[]')
  const twice = h.service.update(n.id, { title: '第二次' }, 2, ui).note
  assert.deepEqual(twice.props, n.props)
  assert.equal(twice.fields.find(f => f.key === 'spare')!.label, '保留')
  assert.equal(h.service.update(n.id, { props: { spare: null } }, 3, ui).note.props.spare, null)
})

test('自动采纳：存在类型不符时保存正文仍保留旧值/旧快照；修正后才采纳', t => {
  const h = setup(t), n = seedNote(h)
  custom(h, '[{key: value, label: 数字, type: number}]')
  const changed = h.service.update(n.id, { body: '新正文' }, 1, ui).note
  assert.equal(changed.defHash, n.defHash); assert.equal(changed.templateStatus, 'updated')
  assert.equal(changed.fields[0]!.state, 'type_mismatch'); assert.deepEqual(changed.props, n.props)
  assert.equal(logs(h, n.id).some(l => l.op === 'template_adopt'), false)
  const corrected = h.service.update(n.id, { props: { value: 12 } }, 2, ui).note
  assert.equal(corrected.templateStatus, 'ok'); assert.equal(corrected.props.spare, '保留值')
})

test('切换模板：正文和全部 props 原样保留，历史孤儿可编辑/丢弃，默认值不灌入', t => {
  const h = setup(t), n = seedNote(h), switched = h.service.switchTemplate(n.id, 'meeting', 1, ui).note
  assert.equal(switched.body, n.body); assert.deepEqual(switched.props, n.props)
  assert.equal(switched.fields.find(f => f.key === 'value')!.label, '原字段')
  assert.equal(switched.fields.find(f => f.key === 'value')!.state, 'orphan')
  assert.equal(logs(h, n.id).at(-1)!.op, 'template_switch')
  const edited = h.service.update(n.id, { props: { value: '孤儿修改', spare: { $discard: true } } }, 2, ui).note
  assert.deepEqual(edited.props, { value: '孤儿修改' })
})

for (const mode of ['unavailable', 'missing'] as const) {
  test(`模板 ${mode}：按快照显示和编辑，正文保存绝不丢字段`, t => {
    const h = setup(t), n = seedNote(h), path = join(h.templates.root, 'custom.md')
    if (mode === 'missing') fs.unlinkSync(path)
    else fs.writeFileSync(path, '---\nid: custom\nformat: 99\nname: 坏模板\n---\n')
    const before = h.service.get(n.id)
    assert.equal(before.templateStatus, mode); assert.equal(before.fields[0]!.label, '原字段')
    const edited = h.service.update(n.id, { body: '正文', props: { value: '快照字段' } }, 1, ui).note
    assert.deepEqual(edited.props, { value: '快照字段', spare: '保留值' }); assert.equal(edited.defHash, n.defHash)
    assert.throws(() => h.service.create({ templateId: 'custom' }, ui), code('TEMPLATE_UNAVAILABLE'))
    assert.throws(() => h.service.switchTemplate(n.id, 'custom', 2, ui), code('TEMPLATE_UNAVAILABLE'))
  })
}

test('审计：每字段一行、props 按键分行，JSON 前后值和 revision/同动作 batch 一致', t => {
  const h = setup(t), n = seedNote(h)
  h.service.update(n.id, { title: '标题', body: '正文', domain: 'daily', businessDate: '2026-10-22', props: { value: null, spare: '新' } }, 1, ui)
  const updates = logs(h, n.id).filter(l => l.op === 'update')
  assert.deepEqual(updates.map(l => l.field).toSorted(), ['body', 'businessDate', 'domain', 'props.spare', 'props.value', 'title'])
  assert.equal(new Set(updates.map(l => l.batch_id)).size, 1)
  assert.ok(updates.every(l => l.rev_before === 1 && l.rev_after === 2))
  assert.equal(updates.find(l => l.field === 'props.value')!.old_value, '"原值"')
  assert.equal(updates.find(l => l.field === 'props.value')!.new_value, 'null')
})

test('审计会话：同 session/笔记/字段/ui 且距首行恰好十分钟合并，保留首行旧值和时间', t => {
  const h = setup(t), n = seedNote(h), origin = { source: 'ui', sessionId: 'editor' } as const
  h.service.update(n.id, { title: '一' }, 1, origin); const first = logs(h, n.id).at(-1)!
  h.clock.tick(600000)
  h.service.update(n.id, { title: '二' }, 2, origin)
  const updates = logs(h, n.id).filter(l => l.op === 'update')
  assert.equal(updates.length, 1); assert.equal(updates[0]!.at_ms, first.at_ms)
  assert.equal(updates[0]!.old_value, '""'); assert.equal(updates[0]!.new_value, '"二"')
  assert.equal(updates[0]!.rev_before, 1); assert.equal(updates[0]!.rev_after, 3)
})

for (const boundary of ['session', 'note', 'field', 'source', 'time', 'intervening-source', 'no-session'] as const) {
  test(`审计会话：打破 ${boundary} 条件必须分段`, t => {
    const h = setup(t), n = seedNote(h), origin = { source: 'ui', sessionId: 'editor' } as const
    h.service.update(n.id, { title: '一' }, 1, origin)
    let id = n.id, rev = 2, who: NoteOrigin = origin, patch = { title: '二' } as { title?: string; body?: string }
    if (boundary === 'session') who = { source: 'ui', sessionId: 'other' }
    if (boundary === 'note') { id = seedNote(h).id; rev = 1 }
    if (boundary === 'field') patch = { body: '二' }
    if (boundary === 'source') who = ai
    if (boundary === 'time') h.clock.tick(600001)
    if (boundary === 'no-session') who = ui
    if (boundary === 'intervening-source') { h.service.update(n.id, { body: 'AI' }, 2, ai); rev = 3 }
    h.service.update(id, patch, rev, who)
    assert.equal(logs(h).filter(l => l.op === 'update').length, boundary === 'intervening-source' ? 3 : 2)
  })
}

test('审计会话：十分钟按首行累计，多次保存不滚动延长窗口；AI/UI 双向总分段', t => {
  const h = setup(t), n = seedNote(h), origin = { source: 'ui', sessionId: 'editor' } as const
  h.service.update(n.id, { title: '一' }, 1, origin); h.clock.tick(300000)
  h.service.update(n.id, { title: '二' }, 2, origin); h.clock.tick(300001)
  h.service.update(n.id, { title: '三' }, 3, origin)
  assert.equal(logs(h).filter(l => l.op === 'update').length, 2)
  h.service.update(n.id, { title: 'AI一' }, 4, ai)
  h.service.update(n.id, { title: 'AI二' }, 5, ai)
  h.service.update(n.id, { title: 'UI' }, 6, origin)
  assert.deepEqual(logs(h).filter(l => l.op === 'update').map(l => l.source), ['ui', 'ui', 'ai', 'ai', 'ui'])
  assert.equal(h.db.get<{ n: number }>('SELECT count(*) AS n FROM op_batches')!.n, 1)
})

for (const operation of ['create', 'update', 'adopt', 'switch', 'trash', 'restore', 'purge', 'merge'] as const) {
  test(`事务：${operation} 注入审计失败时业务/审计/快照/批次全部回滚且 revision 不变`, t => {
    const h = setup(t), n = seedNote(h), session = { source: 'ui', sessionId: 'editor' } as const
    let revision = 1
    if (operation === 'restore' || operation === 'purge') { h.service.trash(n.id, 1, ui); revision = 2 }
    if (operation === 'adopt') custom(h, '[]')
    if (operation === 'merge') { h.service.update(n.id, { title: '首行' }, 1, session); revision = 2 }
    const before = state(h), serviceRevision = h.service.revision
    h.db.exec(`CREATE TRIGGER reject_audit BEFORE ${operation === 'merge' ? 'UPDATE' : 'INSERT'} ON note_edit_log BEGIN SELECT RAISE(ABORT,'injected audit failure'); END`)
    const call = () => {
      if (operation === 'create') return h.service.create({ templateId: 'reading' }, ai)
      if (operation === 'switch') return h.service.switchTemplate(n.id, 'reading', revision, ui)
      if (operation === 'trash') return h.service.trash(n.id, revision, ui)
      if (operation === 'restore') return h.service.restore(n.id, ui)
      if (operation === 'purge') return h.service.purgeDue(h.clock.nowMs() + 31 * DAY)
      return h.service.update(n.id, { title: '后行' }, revision, operation === 'merge' ? session : ai)
    }
    assert.throws(call, /injected audit failure/)
    assert.equal(state(h), before); assert.equal(h.service.revision, serviceRevision)
  })
}

test('回收站：删除/恢复/再删重计时，列表/今天/summaries 排除，归档工程与缺失模板可恢复', t => {
  const h = setup(t), n = seedNote(h)
  h.clock.setDay('2026-02-02')
  h.db.run("INSERT INTO projects(id,name,name_key,created_at_ms,updated_at_ms) VALUES ('prj_1','工程','工程',1,1)")
  h.service.update(n.id, { projectId: 'prj_1' }, 1, ui)
  const trashed = h.service.trash(n.id, 2, ui).note
  assert.equal(trashed.trashed, true); assert.equal(trashed.purgeAfterMs, h.clock.nowMs() + 30 * DAY)
  assert.equal(h.service.list().notes.length, 0); assert.equal(h.service.today().length, 0); assert.deepEqual(h.service.summaries([n.id, 'missing']), [])
  assert.equal(h.service.trashList()[0]!.remainingDays, 30)
  assert.throws(() => h.service.update(n.id, { title: '回收站改写' }, 3, ui), code('BAD_FIELD'))
  h.clock.tick(DAY)
  h.db.run("UPDATE projects SET archived_at_ms=2 WHERE id='prj_1'")
  fs.unlinkSync(join(h.templates.root, 'custom.md'))
  const restored = h.service.restore(n.id, ui).note
  assert.equal(restored.id, n.id); assert.equal(restored.trashed, false); assert.equal(restored.projectId, 'prj_1'); assert.equal(restored.templateStatus, 'missing')
  assert.equal(restored.trashedAtMs, undefined)
  const again = h.service.trash(n.id, 4, ui).note
  assert.equal(again.purgeAfterMs, h.clock.nowMs() + 30 * DAY); assert.ok(again.purgeAfterMs! > trashed.purgeAfterMs!)
  h.clock.tick(DAY)
  assert.ok(h.service.trash(n.id, 5, ui).note.purgeAfterMs! > again.purgeAfterMs!)
})

test('回收站清理：每次最多50；删内容审计/关系，留无内容 maintenance 墓碑，待办与快照不动', t => {
  const h = setup(t), ids: string[] = []
  for (let i = 0; i < 51; i++) { const n = seedNote(h); ids.push(n.id); h.service.trash(n.id, 1, ui) }
  const itemId = h.seed(), first = ids[0]!, other = ids.at(-1)!
  h.db.run("INSERT INTO note_links(id,note_id,rel,item_id,source_block_id,created_at_ms,created_by,batch_id) VALUES ('nl_1',?,'action',?,'t-12345678',1,'ui','batch')", first, itemId)
  h.db.run("INSERT INTO note_links(id,note_id,rel,target_note_id,created_at_ms,created_by,batch_id) VALUES ('nl_2',?,'about',?,1,'ui','batch')", other, first)
  const due = h.clock.nowMs() + 30 * DAY
  assert.deepEqual(h.service.purgeDue(due - 1), { purged: 0 })
  const revision = h.service.revision
  assert.deepEqual(h.service.purgeDue(due), { purged: 50 }); assert.equal(h.service.revision, revision + 1)
  assert.equal(h.db.get<{ n: number }>('SELECT count(*) AS n FROM notes')!.n, 1)
  assert.equal(h.db.get<{ n: number }>('SELECT count(*) AS n FROM note_links')!.n, 0)
  assert.ok(h.db.get('SELECT 1 FROM items WHERE id=?', itemId))
  assert.equal(h.db.get<{ n: number }>('SELECT count(*) AS n FROM note_template_snapshots')!.n, 1)
  for (const log of logs(h).filter(l => l.op === 'purge')) {
    assert.equal(log.source, 'maintenance'); assert.equal(log.field, null); assert.equal(log.old_value, null); assert.equal(log.new_value, null); assert.equal(log.meta, null)
  }
  assert.equal(logs(h, first).length, 1); assert.equal(logs(h, first)[0]!.op, 'purge')
  assert.deepEqual(h.service.purgeDue(due), { purged: 1 })
})

test('延后规则：严格超期七天才延期；持久标记跨服务启动只延期一次；恢复再删清标记', t => {
  const h = setup(t), first = seedNote(h), boundary = seedNote(h)
  h.service.trash(first.id, 1, ui); h.service.trash(boundary.id, 1, ui)
  const start = h.clock.nowMs() + 38 * DAY
  h.db.run('UPDATE notes SET purge_after_ms=? WHERE id=?', start - 7 * DAY, boundary.id)
  assert.deepEqual(h.service.deferOverdue(start), { deferred: 1 })
  const delayed = h.service.trashList().find(n => n.id === first.id)!
  assert.equal(delayed.deferred, true); assert.equal(delayed.purgeAfterMs, start + 7 * DAY)
  assert.equal(h.service.trashList().find(n => n.id === boundary.id)!.deferred, false)
  const restarted = new NoteService({ db: h.db, clock: h.clock, newId: h.newId, templates: h.templates })
  restarted.deferOverdue(start + 30 * DAY)
  assert.equal(restarted.get(first.id).purgeAfterMs, start + 7 * DAY)
  h.service.restore(first.id, ui); h.service.trash(first.id, 3, ui)
  assert.equal(h.service.trashList().find(n => n.id === first.id)!.deferred, false)
})

test('延后规则：标记写入失败时清理日期与服务 revision 一起回滚', t => {
  const h = setup(t), n = seedNote(h); h.service.trash(n.id, 1, ui)
  const before = state(h), revision = h.service.revision
  h.db.exec("CREATE TRIGGER reject_meta BEFORE INSERT ON meta WHEN NEW.k LIKE 'note_purge_deferred:%' BEGIN SELECT RAISE(ABORT,'injected meta failure'); END")
  assert.throws(() => h.service.deferOverdue(h.clock.nowMs() + 40 * DAY), /injected meta failure/)
  assert.equal(state(h), before); assert.equal(h.service.revision, revision)
})

test('AI 边界：可创建/更新并登记批次，但不能 trash/restore/switchTemplate/discard', t => {
  const h = setup(t); custom(h)
  const n = h.service.create({ templateId: 'custom', props: { value: 'AI' } }, ai).note
  const entry = h.db.get<{ kind: string; source: string; meta: string }>('SELECT * FROM op_batches WHERE id=?', ai.opId)!
  assert.equal(entry.kind, 'ai'); assert.deepEqual(JSON.parse(entry.meta), { provider: ai.provider, model: ai.model })
  h.service.update(n.id, { title: 'AI标题' }, 1, ai)
  const before = state(h)
  const forbidden = ai as unknown as NoteUiOrigin
  assert.throws(() => h.service.trash(n.id, 2, forbidden), code('FORBIDDEN'))
  assert.throws(() => h.service.restore(n.id, forbidden), code('FORBIDDEN'))
  assert.throws(() => h.service.switchTemplate(n.id, 'reading', 2, forbidden), code('FORBIDDEN'))
  assert.throws(() => h.service.update(n.id, { props: { value: { $discard: true } } }, 2, ai), code('BAD_FIELD'))
  assert.equal(state(h), before)
  assert.throws(() => h.service.update(n.id, { title: '伪造模型' }, 2, { ...ai, model: 'different' }), code('BAD_FIELD'))
  h.db.run('UPDATE op_batches SET undone_at_ms=1 WHERE id=?', ai.opId)
  assert.throws(() => h.service.update(n.id, { title: '复用撤销' }, 2, ai), code('BAD_FIELD'))
})

for (const sort of ['updated', 'businessDate'] as const) {
  test(`游标分页 ${sort}：并列值按 id 稳定，不重不漏；过滤条件绑定游标`, t => {
    const h = setup(t), ids = Array.from({ length: 13 }, () => seedNote(h).id).toSorted()
    let cursor: string | undefined, seen: string[] = []
    do {
      const page = h.service.list({ limit: 3, sort, cursor }); seen.push(...page.notes.map(n => n.id)); cursor = page.nextCursor ?? undefined
    } while (cursor)
    assert.deepEqual(seen, ids)
    const first = h.service.list({ sort, limit: 1 })
    assert.throws(() => h.service.list({ sort, domain: 'daily', cursor: first.nextCursor! }), code('BAD_PARAMS'))
    assert.throws(() => h.service.list({ cursor: '%%%broken' }), code('BAD_PARAMS'))
    assert.deepEqual(h.service.summaries([ids[2]!, 'missing', ids[0]!, ids[2]!]).map(n => n.id), [ids[2], ids[0], ids[2]])
  })
}

test('列表：模板/领域/工程/未分配/日期过滤与范围校验', t => {
  const h = setup(t), a = seedNote(h)
  h.service.create({ templateId: 'journal', domain: 'daily', businessDate: '2026-10-22' }, ui)
  assert.deepEqual(h.service.list({ templateId: 'custom', domain: 'work', projectId: 'none' }).notes.map(n => n.id), [a.id])
  assert.equal(h.service.list({ from: '2026-10-01', to: '2026-10-31' }).notes.length, 1)
  assert.throws(() => h.service.list({ from: '2026-10-22', to: '2026-10-21' }), code('BAD_PARAMS'))
})

test('today：注入业务日跨北京时间午夜，按新建或修改日而非 businessDate；最多20', t => {
  const h = setup(t), target = Date.parse('2026-10-21T23:59:59+08:00')
  h.clock.tick(target - h.clock.nowMs()); h.clock.setDay('2026-10-21')
  const yesterday = h.service.create({ templateId: 'journal', businessDate: '2020-01-01' }, ui).note
  assert.equal(h.service.today().length, 1)
  h.clock.tick(1000); h.clock.setDay('2026-10-22')
  assert.equal(h.service.today().length, 0)
  h.service.update(yesterday.id, { title: '今日修改' }, 1, ui)
  assert.deepEqual(h.service.today().map(n => n.id), [yesterday.id])
  for (let i = 0; i < 25; i++) h.service.create({ templateId: 'journal', businessDate: '1999-01-01' }, ui)
  assert.equal(h.service.today().length, 20)
})

test('关系视图：出向/入向关系原样可见；actionStats 从已存在事项状态计算', t => {
  const h = setup(t), a = seedNote(h), b = seedNote(h), item = h.seed({ status: 'DONE' })
  h.db.run("INSERT INTO note_links(id,note_id,rel,item_id,source_block_id,created_at_ms,created_by,batch_id) VALUES ('nl_1',?,'action',?,'t-12345678',1,'ui','batch')", a.id, item)
  h.db.run("INSERT INTO note_links(id,note_id,rel,target_note_id,created_at_ms,created_by,batch_id) VALUES ('nl_2',?,'about',?,1,'ui','batch')", a.id, b.id)
  assert.equal(h.service.get(a.id).links.length, 2); assert.equal(h.service.get(b.id).links[0]!.noteId, a.id)
  assert.deepEqual(h.service.summaries([a.id])[0]!.actionStats, { total: 1, done: 1 })
})

test('today：跟随洛杉矶时区的晚间新建、当日修改及夏令时区间 [start,end)', t => {
  const previousZone = process.env.TZ!
  process.env.TZ = 'America/Los_Angeles'
  t.after(() => { process.env.TZ = previousZone })
  const h = setup(t)
  for (const day of ['2026-10-22', '2026-03-08', '2026-11-01']) {
    h.clock.setDay(day)
    h.clock.tick(localInstant(day, 20, 0) - h.clock.nowMs())
    const n = h.service.create({ templateId: 'journal' }, ui).note
    assert.equal(todayKey(n.createdAtMs), day)
    assert.ok(h.service.today().some(note => note.id === n.id))
    const start = localInstant(day, 0, 0), end = localInstant(day, 23, 59, 59) + 1000
    h.db.run('UPDATE notes SET created_at_ms=?,updated_at_ms=? WHERE id=?', start - 1, start - 1, n.id)
    assert.ok(!h.service.today().some(note => note.id === n.id))
    h.db.run('UPDATE notes SET updated_at_ms=? WHERE id=?', start, n.id)
    assert.ok(h.service.today().some(note => note.id === n.id))
    h.db.run('UPDATE notes SET updated_at_ms=? WHERE id=?', end - 1, n.id)
    assert.ok(h.service.today().some(note => note.id === n.id))
    h.db.run('UPDATE notes SET updated_at_ms=? WHERE id=?', end, n.id)
    assert.ok(!h.service.today().some(note => note.id === n.id))
  }
})

for (const mode of ['unavailable', 'missing'] as const) {
  test(`历史孤儿：模板 ${mode} 时只按自身快照定义，历史标签/类型保留且 UI 可 discard`, t => {
    const h = setup(t), n = seedNote(h)
    custom(h, '[{key: value, label: 当前字段, type: text}]')
    h.service.update(n.id, {}, 1, ui)
    const path = join(h.templates.root, 'custom.md')
    if (mode === 'missing') fs.unlinkSync(path)
    else fs.writeFileSync(path, '---\nid: custom\nformat: 99\nname: 损坏\n---\n')
    const before = h.service.get(n.id)
    assert.equal(before.templateStatus, mode)
    assert.deepEqual(before.fields.find(f => f.key === 'spare'), { key: 'spare', label: '保留', type: 'text', state: 'orphan' })
    assert.equal(before.fields.find(f => f.key === 'value')!.state, 'ok')
    const edited = h.service.update(n.id, { props: { spare: '历史类型仍可编辑' } }, 2, ui).note
    assert.equal(edited.fields.find(f => f.key === 'spare')!.state, 'orphan')
    const unchanged = state(h)
    assert.throws(() => h.service.update(n.id, { props: { spare: { $discard: true } } }, 3, ai), code('BAD_FIELD'))
    assert.equal(state(h), unchanged)
    const discarded = h.service.update(n.id, { props: { spare: { $discard: true } } }, 3, ui).note
    assert.deepEqual(discarded.props, { value: '原值' })
    assert.throws(() => h.service.update(n.id, { props: { value: { $discard: true } } }, 4, ui), code('BAD_FIELD'))
  })
}

test('同 id 切换：类型不符拒绝并提示迁移，兼容时记 template_adopt 且事务失败回滚', t => {
  const h = setup(t), n = seedNote(h)
  custom(h, '[{key: value, label: 数字, type: number}]')
  const before = state(h), revision = h.service.revision
  assert.throws(() => h.service.switchTemplate(n.id, 'custom', 1, ui), e => code('BAD_FIELD')(e) && /模板迁移/.test((e as Error).message))
  assert.equal(state(h), before); assert.equal(h.service.revision, revision)
  const compatible = custom(h, '[{key: value, label: 兼容字段, type: text}]')
  h.db.exec("CREATE TRIGGER reject_adopt BEFORE INSERT ON note_edit_log WHEN NEW.op='template_adopt' BEGIN SELECT RAISE(ABORT,'injected adopt failure'); END")
  assert.throws(() => h.service.switchTemplate(n.id, 'custom', 1, ui), /injected adopt failure/)
  assert.equal(state(h), before); assert.equal(h.service.revision, revision)
  h.db.exec('DROP TRIGGER reject_adopt')
  const adopted = h.service.switchTemplate(n.id, 'custom', 1, ui).note
  assert.equal(adopted.defHash, compatible.defHash); assert.equal(adopted.revision, 2)
  assert.deepEqual(adopted.props, n.props); assert.equal(adopted.body, n.body)
  assert.equal(logs(h, n.id).at(-1)!.op, 'template_adopt')
  assert.throws(() => h.service.switchTemplate(n.id, 'custom', 2, ui), code('NO_CHANGE'))
})

test('分页读取与基准：100篇/3模板，四种列表仅扫描一次模板并批量读审计/统计', t => {
  const h = setup(t)
  h.clock.setDay(todayKey(h.clock.nowMs()))
  const templateIds = h.templates.list().map(entry => entry.id!)
  assert.equal(templateIds.length, 3)
  const notes = Array.from({ length: 100 }, (_, i) => h.service.create({ templateId: templateIds[i % 3]! }, ui).note)
  const done = h.seed({ status: 'DONE' }), open = h.seed()
  for (const [index, item] of [done, open].entries()) h.db.run("INSERT INTO note_links(id,note_id,rel,item_id,source_block_id,created_at_ms,created_by,batch_id) VALUES (?,?,'action',?,?,1,'ui','batch')", `nl_${index}`, notes[0]!.id, item, `t-${String(index).padStart(8, '0')}`)
  const scan = t.mock.method(h.templates, 'list'), get = t.mock.method(h.templates, 'get')
  const all = t.mock.method(h.db, 'all'), dbGet = t.mock.method(h.db, 'get')
  const calls = [() => h.service.list({ limit: 100 }).notes, () => h.service.today(), () => h.service.summaries(notes.map(n => n.id)), () => {
    h.db.run('UPDATE notes SET trashed_at_ms=?,purge_after_ms=?', h.clock.nowMs(), h.clock.nowMs() + DAY)
    return h.service.trashList()
  }]
  for (const [index, read] of calls.entries()) {
    scan.mock.resetCalls(); get.mock.resetCalls(); all.mock.resetCalls(); dbGet.mock.resetCalls()
    const result = read()
    assert.equal(result.length, index === 1 ? 20 : 100)
    if (index !== 1) assert.deepEqual(result.find(n => n.id === notes[0]!.id)!.actionStats, { total: 2, done: 1 })
    assert.equal(scan.mock.calls.length, 1); assert.equal(get.mock.calls.length, 0)
    assert.equal(dbGet.mock.calls.length, 0); assert.ok(all.mock.calls.length <= 6)
  }
  t.mock.restoreAll()
  h.db.run('UPDATE notes SET trashed_at_ms=NULL,purge_after_ms=NULL')
  const started = performance.now()
  for (let i = 0; i < 5; i++) assert.equal(h.service.list({ limit: 100 }).notes.length, 100)
  t.diagnostic(`list({limit:100}) 100篇/3模板，5次平均 ${((performance.now() - started) / 5).toFixed(2)} ms（目标≤50ms，无计时断言）`)
})
