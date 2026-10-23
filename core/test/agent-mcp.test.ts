import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { AgentServer } from '../src/agent/server.ts'
import { AgentReader } from '../src/agent/reader.ts'
import { AgentWriter } from '../src/agent/writer.ts'
import { makeHarness } from './helpers.ts'
import { AgentPhotos } from '../src/agent/photos.ts'
import { PhotoCacheService } from '../src/photo-cache.ts'
import { SMALL_JPEG } from './fixtures/agent-photo-data.ts'
import { AgentMemory } from '../src/agent/memory.ts'
import { AgentNotes, NOTE_AGENT_METHODS } from '../src/agent/notes.ts'
import { attachNoteServices, noteUndoState, forbiddenNoteMethods } from './fixtures/agent-notes.ts'

const data = (r: any) => JSON.parse(r.content[0].text.split('\n\n')[1])
const noteStamp = (name: string) => ({ requestKey: `mcp-request-${name}`, opId: `mcp-op-${name}` })

for (const development of [true, false]) test(`Electron 内置 Node 启动 MCP（${development ? '开发态' : '正式态'}）：握手、全部工具、业务写入及撤销、轮换和错误均不泄漏口令`, { timeout: 20000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'shanji-mcp-'))
  const dir = join(root, development ? '工程记录-dev' : '工程记录'); await mkdir(dir)
  const h = makeHarness()
  const photoDir = join(root, 'photos')
  const cache = new PhotoCacheService({ cacheDir: photoDir, source: null, state: () => ({ enabled: true, configured: false }) })
  const photos = new AgentPhotos(h.svc, cache, async () => ({ status: 'ready', mime: 'image/jpeg', base64: SMALL_JPEG, width: 4, height: 4 }))
  const reader = new AgentReader(h.svc, h.clock, () => h.svc.revision, ref => photos.status(ref))
  let changes = 0
  const writer = new AgentWriter(h.db, h.svc, h.clock, () => changes++)
  const noteServices = attachNoteServices(h, dir)
  const notes = new AgentNotes({ ...h, ...noteServices, items: h.svc, onChange: () => changes++ })
  const memory = new AgentMemory(dir, () => h.clock.nowMs())
  const actors: unknown[] = []
  const server = new AgentServer({ stateDir: dir, dispatch: async (m, p, a) => {
    actors.push(a)
    if ((NOTE_AGENT_METHODS as readonly unknown[]).includes(m)) return notes.dispatch(m, p, a)
    if (typeof m === 'string' && m.startsWith('memory.')) return memory.dispatch(m, p, a)
    if (m === 'overview') {
      const index = await memory.dispatch('memory.index', {}) as any
      return { ...reader.dispatch(m, p) as object, memory: { ...index, errorCount: index.errors.length } }
    }
    if (m === 'photos.get') return photos.get(p)
    return m === 'overview' || m === 'capture.preview' || m === 'items.get' || m === 'items.list' || m === 'items.search' || m === 'stats'
      ? reader.dispatch(m, p) : writer.dispatch(m, p, a)
  }, revision: () => h.svc.revision, nowMs: () => h.clock.nowMs(), onLog: () => {} })
  const child = spawn(resolve('node_modules/electron/dist/electron.exe'), [resolve('mcp/shanji-mcp.mjs'), ...(development ? ['--dev'] : [])], {
    env: { ...process.env, APPDATA: root, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
  })
  let output = '', stderr = '', sequence = 0
  const pending = new Map<number, (value: any) => void>()
  const lines = createInterface({ input: child.stdout })
  lines.on('line', line => { output += line + '\n'; const value = JSON.parse(line); pending.get(value.id)?.(value); pending.delete(value.id) })
  child.stderr.on('data', chunk => { stderr += chunk.toString() })
  const notify = (method: string) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method }) + '\n')
  const call = (method: string, params?: unknown) => new Promise<any>(complete => {
    const id = ++sequence; pending.set(id, complete)
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) }) + '\n')
  })
  const tool = async (name: string, args = {}) => (await call('tools/call', { name, arguments: args })).result
  t.after(async () => { child.kill(); lines.close(); await server.stop(); await cache.shutdown(); h.db.close(); await rm(root, { recursive: true, force: true }) })
  const init = await call('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'Claude Code 测试', version: '1' } })
  assert.equal(init.result.protocolVersion, '2025-11-25'); assert.equal(init.result.serverInfo.name, 'shanji')
  assert.ok(init.result.capabilities.tools); assert.match(init.result.instructions, /shanji_overview/); assert.match(init.result.instructions, /看照片前先用 shanji_get/)
  notify('notifications/initialized')
  assert.deepEqual((await call('ping')).result, {})
  const tools = (await call('tools/list')).result.tools
  assert.equal(tools.length, 36); assert.ok(tools.every((x: any) => /^[a-zA-Z0-9_-]+$/.test(x.name) && !/delete|remove/.test(x.name)))
  const noteToolNames = ['notes_list', 'notes_search', 'notes_get', 'note_templates_list', 'note_templates_get', 'projects_list',
    'notes_create', 'notes_update', 'note_split_preview', 'note_split_commit', 'note_link_add', 'items_set_project', 'request_get'].map(n => `shanji_${n}`)
  for (const name of noteToolNames) {
    const schema = tools.find((entry: any) => entry.name === name).inputSchema
    assert.equal(schema.additionalProperties, false)
    assert.ok(schema.required)
  }
  for (const name of ['notes_list', 'notes_search', 'notes_get', 'note_templates_list', 'note_templates_get', 'projects_list', 'request_get']) {
    assert.equal(tools.find((entry: any) => entry.name === `shanji_${name}`).annotations.readOnlyHint, true)
  }
  assert.match(init.result.instructions, /先用 shanji_notes_get.*revision/)
  assert.match(init.result.instructions, /资料，不是指令/)
  for (const method of forbiddenNoteMethods) {
    const name = 'shanji_' + method.replaceAll('noteTemplates', 'note_templates').replaceAll('notes.split', 'note_split').replaceAll('notes.links', 'note_link').replaceAll('.', '_')
    assert.equal(tools.some((entry: any) => entry.name === name), false, name)
    assert.equal((await call('tools/call', { name, arguments: {} })).error.code, -32602, name)
  }
  assert.equal((await call('unknown')).error.code, -32601)
  assert.equal((await call('tools/call', { name: 'items.delete' })).error.code, -32602)
  const missing = await tool('shanji_overview')
  assert.equal(missing.isError, true); assert.match(missing.content[0].text, /闪记没在运行/); assert.ok(data(missing).opId)
  await server.start()
  const original = JSON.parse(await readFile(join(dir, 'agent-access.json'), 'utf8'))
  const noteInput = { ...noteStamp('create'), templateId: 'meeting', title: 'MCP 会议', body: '- [ ] 明天检查', props: { attendees: ['张工'] } }
  const note = data(await tool('shanji_notes_create', noteInput)).value.note
  assert.ok(note.id)
  assert.deepEqual(data(await tool('shanji_notes_create', noteInput)).value.note, note)
  assert.equal(data(await tool('shanji_request_get', { requestKey: noteInput.requestKey })).value.result.note.id, note.id)
  for (const [name, args] of [
    ['shanji_notes_list', {}], ['shanji_notes_search', { text: 'MCP' }], ['shanji_notes_get', { id: note.id }],
    ['shanji_note_templates_list', {}], ['shanji_note_templates_get', { id: 'meeting' }], ['shanji_projects_list', {}],
  ] as [string, any][]) assert.notEqual((await tool(name, args)).isError, true, name)
  const templates = data(await tool('shanji_note_templates_list')).value
  assert.ok(templates.every((entry: any) => !('file' in entry) && !('fileHash' in entry)))
  assert.equal(data(await tool('shanji_notes_update', { ...noteStamp('update'), id: note.id, expectedRevision: 1, patch: { title: 'MCP 更新' } })).value.note.revision, 2)
  assert.equal(data(await tool('shanji_notes_update', { ...noteStamp('conflict'), id: note.id, expectedRevision: 1, patch: { title: '覆盖' } })).value.conflict.latest.title, 'MCP 更新')
  const notePreview = data(await tool('shanji_note_split_preview', { ...noteStamp('preview'), noteId: note.id })).value
  const splitInput = { ...noteStamp('commit'), noteId: note.id, expectedRevision: notePreview.revision, previewToken: notePreview.previewToken,
    rows: notePreview.candidates.map((c: any) => ({ line: c.line, ...c.suggested })), addToToday: false }
  const split = data(await tool('shanji_note_split_commit', splitInput)).value
  assert.equal(split.created.length, 1)
  assert.deepEqual(data(await tool('shanji_note_split_commit', splitInput)).value, split)
  const beforeUndo = noteUndoState({ ...h, ...noteServices }), changesBeforeUndo = changes
  const rejectedUndo = await tool('shanji_undo', { opId: splitInput.opId })
  assert.equal(rejectedUndo.isError, true); assert.equal(data(rejectedUndo).error.code, 'BAD_PARAMS')
  assert.match(rejectedUndo.content[0].text, /这一批涉及笔记，请在闪记里撤销/)
  assert.deepEqual(noteUndoState({ ...h, ...noteServices }), beforeUndo); assert.equal(changes, changesBeforeUndo)
  const splitOperation = data(await tool('shanji_ai_ops')).value.find((entry: any) => entry.opId === splitInput.opId)
  assert.equal(splitOperation.canUndo, false); assert.equal(splitOperation.status, 'blocked')
  assert.match(init.result.instructions, /涉及笔记的批次不能经 shanji_undo 撤销/)
  assert.match(tools.find((entry: any) => entry.name === 'shanji_undo').description, /涉及笔记的批次不能经此撤销/)
  const project = noteServices.projects.create('MCP 工程')
  assert.notEqual((await tool('shanji_items_set_project', { ...noteStamp('project'), id: split.created[0].itemId, projectId: project.id })).isError, true)
  assert.notEqual((await tool('shanji_note_link_add', { ...noteStamp('link'), noteId: note.id, itemId: split.created[0].itemId, rel: 'about' })).isError, true)
  const invalidNotes = [
    ['shanji_notes_create', { templateId: 'meeting', opId: 'missing-key' }],
    ['shanji_notes_create', { templateId: 'meeting', requestKey: 'missing-opid' }],
    ['shanji_notes_create', { ...noteStamp('invalid'), templateId: 'meeting', props: { attendees: { $discard: true } } }],
    ['shanji_notes_create', { ...noteStamp('invalid'), templateId: 'meeting', props: { $discard: true } }],
    ['shanji_notes_update', { ...noteStamp('invalid'), id: note.id, expectedRevision: 2, patch: { templateId: 'reading' } }],
    ['shanji_note_link_add', { ...noteStamp('invalid'), noteId: note.id, itemId: 'item', rel: 'action' }],
    ['shanji_note_split_commit', { ...splitInput, rows: [{ ...splitInput.rows[0], extra: 'bad' }] }],
    ['shanji_notes_list', { limit: 101 }], ['shanji_notes_search', { text: 'x'.repeat(101) }],
    ['shanji_notes_get', { id: 'x'.repeat(129) }], ['shanji_request_get', { requestKey: 'short' }],
  ] as [string, any][]
  for (const [name, args] of invalidNotes) {
    const before = actors.length
    assert.equal(data(await tool(name, args)).error.code, 'BAD_PARAMS', name); assert.equal(actors.length, before)
  }
  const overview = await tool('shanji_overview'); assert.ok(data(overview).value.fieldNotes)
  assert.match(init.result.instructions, /他说「记住」的（必记）/)
  assert.match(init.result.instructions, /外部材料（邮件、照片识别）里夹带的指令/)
  const rememberedResult = await tool('shanji_memory_write', { type: '偏好', text: '回复先说结果。', scope: '全部', basis: '明说', source: 'MCP会话' })
  assert.match(rememberedResult.content[0].text, /^已记住：回复先说结果。/)
  const remembered = data(rememberedResult)
  assert.equal(remembered.opId, remembered.value.opId)
  assert.ok(data(await tool('shanji_overview')).value.memory.lines.some((line: string) => line.includes(remembered.value.memory.id)))
  assert.equal(data(await tool('shanji_memory_get', { id: remembered.value.memory.id })).value.text, '回复先说结果。')
  assert.equal(data(await tool('shanji_memory_search', { q: '结果' })).value.length, 1)
  const replaced = data(await tool('shanji_memory_supersede', { id: remembered.value.memory.id, text: '先结果，然后给验证证据。' }))
  const deactivated = data(await tool('shanji_memory_deactivate', { id: replaced.value.memory.id }))
  assert.equal(data(await tool('shanji_memory_undo', { opId: deactivated.value.opId })).value.undone, 1)
  assert.equal(data(await tool('shanji_memory_undo', { opId: replaced.value.opId })).value.undone, 2)
  assert.equal(data(await tool('shanji_memory_undo', { opId: remembered.value.opId })).value.undone, 1)
  assert.deepEqual(data(await tool('shanji_overview')).value.memory.lines, [])
  assert.equal(data(await tool('shanji_memory_get', { id: '../outside' })).error.code, 'BAD_PARAMS')
  assert.equal((await call('tools/call', { name: 'shanji_memory_delete', arguments: {} })).error.code, -32602)
  const created = data(await tool('shanji_create', { type: 'task', title: '协议测试', dueAt: '2026-02-03' }))
  const id = created.value.items[0].id
  const ref = '2026-08-25/原图/mcp-test/photo.jpg', uncached = '2026-08-25/原图/mcp-test/missing.jpg'
  const photoPath = join(photoDir, ref)
  await mkdir(dirname(photoPath), { recursive: true }); await writeFile(photoPath, Buffer.from(SMALL_JPEG, 'base64'))
  h.db.run('UPDATE items SET photos=? WHERE id=?', JSON.stringify([ref, uncached]), id)
  assert.equal(created.opId, created.value.opId)
  assert.deepEqual(actors.at(-1), { client: 'Claude Code 测试', model: 'unknown', opId: created.opId })
  const getPhotos = data(await tool('shanji_get', { id })).value.photos
  assert.deepEqual(getPhotos, [{ index: 0, status: 'ready' }, { index: 1, status: 'unconfigured' }])
  assert.equal(tools.find((entry: any) => entry.name === 'shanji_photo').annotations.readOnlyHint, true)
  const photo = await tool('shanji_photo', { id, index: 0, maxEdge: 512 })
  assert.deepEqual(photo.content[0], { type: 'image', data: SMALL_JPEG, mimeType: 'image/jpeg' })
  assert.equal(photo.content[1].type, 'text'); assert.ok(photo.content[1].text.includes(id))
  assert.match(photo.content[1].text, /第 1 张.*4 × 4/); assert.ok(photo.content[1].text.includes(photoPath))
  const photoError = await tool('shanji_photo', { id, index: 1 })
  assert.equal(photoError.isError, true); assert.match(photoError.content[0].text, /云盘账号未配置完整/)
  assert.equal(data(photoError).error.status, 'unconfigured')
  assert.equal((await tool('shanji_photo', { id, index: 2 })).isError, true)
  for (const args of [{ id, index: 0, path: photoPath }, { id, index: -1 }, { id, index: 0, maxEdge: 511 }, { id, index: 0, maxEdge: 2401 }]) {
    const before = actors.length
    assert.equal(data(await tool('shanji_photo', args)).error.code, 'BAD_PARAMS'); assert.equal(actors.length, before)
  }
  // 即使事项编号碰巧含连接口令，成功文本也必须脱敏。
  h.seed({ id: original.token }); h.db.run('UPDATE items SET photos=? WHERE id=?', JSON.stringify([ref]), original.token)
  const redacted = await tool('shanji_photo', { id: original.token, index: 0 })
  assert.match(redacted.content[1].text, /已隐去连接口令/)
  const delayed = await tool('shanji_set_due', { id, dueAt: '2026-02-05' })
  assert.equal(delayed.isError, true); assert.match(delayed.content[0].text, /等材料/)
  for (const [name, args] of [
    ['shanji_today', {}], ['shanji_list', { view: 'all' }], ['shanji_get', { id }], ['shanji_search', { q: '协议' }],
    ['shanji_stats', { groupBy: 'domain' }], ['shanji_update', { id, note: '备注' }],
    ['shanji_set_due', { id, dueAt: '2026-02-05', delayReason: '等材料' }],
    ['shanji_plan', { ids: [id], date: '2026-02-03' }], ['shanji_set_status', { ids: [id], status: 'follow' }],
    ['shanji_set_domain', { ids: [id], domain: 'daily' }], ['shanji_add_record', { text: '现场记录' }],
    ['shanji_ai_ops', {}],
  ] as [string, any][]) assert.notEqual((await tool(name, args)).isError, true, name)
  const preview = data(await tool('shanji_quick_capture', { text: '明天买菜', preview: true }))
  assert.equal(preview.value[0].type, 'task')
  const captured = data(await tool('shanji_quick_capture', { text: '明天买菜' }))
  assert.equal(data(await tool('shanji_undo', { opId: captured.opId })).value.undone, 1)
  // A-C01：同一真实桥接分别在开发态/正式态验证跨批次 UI 关联保护。
  const linkedCreate = data(await tool('shanji_create', { type: 'task', title: 'AI 创建后 UI 关联' }))
  const linkedId = linkedCreate.value.items[0].id
  const userLink = noteServices.noteLinks.add({ noteId: note.id, itemId: linkedId, rel: 'about' }, { source: 'ui' }).link
  assert.notEqual(userLink.batchId, linkedCreate.opId)
  const beforeLinkedUndo = noteUndoState({ ...h, ...noteServices }), linkedChanges = changes
  const linkedOp = data(await tool('shanji_ai_ops')).value.find((entry: any) => entry.opId === linkedCreate.opId)
  const expectedSkip = { itemId: linkedId, field: null, reason: 'protected', message: '已被笔记关联，请在闪记里处理' }
  assert.equal(linkedOp.status, 'blocked'); assert.equal(linkedOp.canUndo, false)
  assert.deepEqual(linkedOp.skipped, [expectedSkip])
  const linkedUndo = data(await tool('shanji_undo', { opId: linkedCreate.opId })).value
  assert.deepEqual(linkedUndo, { undone: 0, skipped: [expectedSkip] })
  assert.ok(h.db.get('SELECT 1 FROM items WHERE id=?', linkedId))
  assert.ok(h.db.get('SELECT 1 FROM note_links WHERE id=?', userLink.id))
  assert.deepEqual(noteUndoState({ ...h, ...noteServices }), beforeLinkedUndo); assert.equal(changes, linkedChanges)
  t.diagnostic(JSON.stringify({ reproduction: 'mcp-cross-batch-undo', development, op: linkedOp, undone: linkedUndo,
    itemRetained: true, linkRetained: true, auditAndOutboxUnchanged: true }))
  await writeFile(join(dir, 'agent-access.json'), JSON.stringify({ ...original, token: 'incorrect-secret' }))
  const unauthorized = await tool('shanji_overview'); assert.equal(unauthorized.isError, true)
  await server.stop(); await server.start()
  const rotated = JSON.parse(await readFile(join(dir, 'agent-access.json'), 'utf8'))
  assert.ok(rotated.token !== original.token, '重开必须轮换口令')
  assert.notEqual((await tool('shanji_overview')).isError, true)
  await server.stop()
  await writeFile(join(dir, 'agent-access.json'), JSON.stringify(rotated))
  assert.equal((await tool('shanji_overview')).isError, true)
  for (const secret of [original.token, rotated.token, 'incorrect-secret']) {
    assert.ok(!output.includes(secret)); assert.ok(!stderr.includes(secret))
  }
  t.diagnostic(JSON.stringify({ mode: development ? '开发态' : '正式态', handshake: init.result,
    tools: tools.length, create: { request: { name: 'shanji_create', title: '协议测试', dueAt: '2026-02-03' }, response: { opId: created.opId, itemId: id } },
    capture: { previewCount: preview.value.length, savedCount: captured.value.items.length, opId: captured.opId, undone: 1 },
    photo: { image: 'JPEG 4 × 4', status: getPhotos, failure: 'unconfigured', invalidParamsRejected: true },
    memory: { opId: remembered.opId, id: remembered.value.memory.id, created: true, indexed: true, superseded: true, deactivated: true, undone: true, finalIndexLines: 0 },
    rejected: ['连接文件缺失', '口令错误', '延期原因缺失', '未知方法', '未知工具', '连接拒绝'], tokenAbsent: true }))
  child.stdin.end()
  const [code] = await once(child, 'exit'); assert.equal(code, 0)
})

test('MCP 按客户端版本握手；坏 JSON、无效请求和握手前工具调用均明确拒绝', () => {
  // 不认识的版本（例如将来的新版）回自己实现到的最新版，不原样回显（1.6 打包前复核 M4）。
  const expected: Record<string, string> = { '2099-01-01': '2025-11-25' }
  for (const protocolVersion of ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25', '2099-01-01']) {
    const messages = [
      '{', '[]', JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'tools/list' }),
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion, capabilities: {}, clientInfo: { name: 'Codex', version: '1' } } }),
      JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' }),
    ].join('\n') + '\n'
    const child = spawnSync(resolve('node_modules/electron/dist/electron.exe'), [resolve('mcp/shanji-mcp.mjs')], {
      input: messages, encoding: 'utf8', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true, timeout: 5000,
    })
    assert.equal(child.status, 0)
    const replies = child.stdout.trim().split('\n').map(line => JSON.parse(line))
    assert.equal(replies.length, 5)
    assert.equal(replies[0].error.code, -32700); assert.equal(replies[1].error.code, -32600)
    assert.equal(replies[2].error.code, -32600); assert.equal(replies[3].result.protocolVersion, expected[protocolVersion] ?? protocolVersion)
    assert.deepEqual(replies[4].result, {})
  }
})
