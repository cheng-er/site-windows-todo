import { test } from 'node:test'
import assert from 'node:assert/strict'
import { request } from 'node:http'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { AgentAccess } from '../../main/src/agent-access.ts'
import { AgentServer, MAX_CONCURRENT } from '../src/agent/server.ts'
import { isLoopback } from '../src/agent/guards.ts'
import { noteHarness, noteUndoState, forbiddenNoteMethods } from './fixtures/agent-notes.ts'

interface Connection { port: number; token: string }
function rpc(c: Connection, method: string, params: unknown = {}, headers = {}, actor = {}) {
  return new Promise<any>((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port: c.port, path: '/rpc', method: 'POST', agent: false,
      headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json', ...headers } }, res => {
      let text = ''
      res.setEncoding('utf8'); res.on('data', chunk => { text += chunk }); res.on('error', reject)
      res.on('end', () => { try { resolve(JSON.parse(text)) } catch (error) { reject(error) } })
    })
    req.on('error', reject); req.end(JSON.stringify({ method, params, actor: { client: 'HTTP 助理', model: 'HTTP 模型', ...actor } }))
  })
}

test('C-01 真 HTTP：拆分批次 ai.undo 整体拒绝，业务/审计/批次/revision/广播零变化', async t => {
  const h = noteHarness(t), broadcast = t.mock.method(AgentServer.prototype, 'broadcast')
  let changes = 0
  const controller = new AgentAccess({ ...h, items: h.svc, stateDir: h.dir, onStatus: () => {}, onChange: () => { changes++; controller.changed() } })
  try {
    await controller.configure({ enabled: true })
    const c = JSON.parse(readFileSync(join(h.dir, 'agent-access.json'), 'utf8')) as Connection
    const created = await rpc(c, 'notes.create', { requestKey: 'undo-http-create', opId: 'undo-create', templateId: 'meeting', body: '- [ ] 保留待办' })
    assert.equal(created.ok, true)
    const preview = await rpc(c, 'notes.split.preview', { requestKey: 'undo-http-preview', opId: 'undo-preview', noteId: created.value.note.id })
    assert.equal(preview.ok, true)
    const p = preview.value, opId = 'undo-http-split'
    const committed = await rpc(c, 'notes.split.commit', { requestKey: 'undo-http-commit', opId, noteId: p.noteId,
      expectedRevision: p.revision, previewToken: p.previewToken, rows: p.candidates.map((row: any) => ({ line: row.line, ...row.suggested })), addToToday: false })
    assert.equal(committed.ok, true); assert.equal(committed.value.created.length, 1)
    assert.equal(h.db.all('SELECT * FROM items').length, 1); assert.equal(h.db.all("SELECT * FROM note_links WHERE rel='action'").length, 1)
    assert.match(h.notes.get(p.noteId).body, /\^t-/)
    assert.equal(h.db.get<{ undone_at_ms: null }>('SELECT undone_at_ms FROM op_batches WHERE id=?', opId)!.undone_at_ms, null)
    const before = noteUndoState(h), changedBefore = changes, broadcasts = broadcast.mock.calls.length
    const revision = await rpc(c, 'meta.revision')
    const rejected = await rpc(c, 'ai.undo', { opId })
    assert.equal(rejected.ok, false); assert.equal(rejected.code, 'BAD_PARAMS'); assert.equal(rejected.message, '这一批涉及笔记，请在闪记里撤销')
    assert.deepEqual(noteUndoState(h), before); assert.equal(changes, changedBefore); assert.equal(broadcast.mock.calls.length, broadcasts)
    assert.deepEqual(await rpc(c, 'meta.revision'), revision)
    const operations = await rpc(c, 'ai.ops')
    assert.equal(operations.ok, true)
    const operation = operations.value.find((entry: any) => entry.opId === opId)
    assert.equal(operation.status, 'blocked'); assert.equal(operation.canUndo, false); assert.equal(operation.reason, rejected.message)
    assert.deepEqual(noteUndoState(h), before); assert.equal(broadcast.mock.calls.length, broadcasts)
  } finally { await controller.stop() }
})

test('真 HTTP：纯 items.capture 不登记笔记批次且可撤销；同 opId 再创建笔记则整体拒绝', async t => {
  const h = noteHarness(t)
  let changes = 0
  const controller = new AgentAccess({ ...h, items: h.svc, stateDir: h.dir, onStatus: () => {}, onChange: () => { changes++; controller.changed() } })
  try {
    await controller.configure({ enabled: true })
    const c = JSON.parse(readFileSync(join(h.dir, 'agent-access.json'), 'utf8')) as Connection
    for (const mixed of [false, true]) {
      const opId = mixed ? 'undo-mixed-op' : 'undo-pure-op'
      const captured = await rpc(c, 'items.capture', { text: '明天保留审计' }, {}, { opId })
      assert.equal(captured.ok, true); assert.equal(captured.value.items.length, 1); assert.equal(captured.value.opId, opId)
      assert.equal(h.db.get('SELECT 1 FROM op_batches WHERE id=?', opId), undefined)
      const itemId = captured.value.items[0].id
      if (mixed) {
        assert.equal((await rpc(c, 'notes.create', { requestKey: 'undo-mixed-create', opId, templateId: 'meeting', title: '混合批次' })).ok, true)
        const before = noteUndoState(h), changedBefore = changes, revision = await rpc(c, 'meta.revision')
        assert.equal((await rpc(c, 'ai.undo', { opId })).code, 'BAD_PARAMS')
        assert.deepEqual(noteUndoState(h), before); assert.equal(changes, changedBefore)
        assert.deepEqual(await rpc(c, 'meta.revision'), revision)
        const listed = (await rpc(c, 'ai.ops')).value.find((entry: any) => entry.opId === opId)
        assert.equal(listed.canUndo, false); assert.equal(listed.status, 'blocked')
      } else {
        const listed = (await rpc(c, 'ai.ops')).value.find((entry: any) => entry.opId === opId)
        assert.equal(listed.canUndo, true); assert.equal(listed.status, 'available')
        const changedBefore = changes, undone = await rpc(c, 'ai.undo', { opId })
        assert.equal(undone.ok, true); assert.equal(undone.value.undone, 1); assert.equal(changes, changedBefore + 1)
        assert.equal(h.db.get('SELECT 1 FROM items WHERE id=?', itemId), undefined)
        assert.equal((await rpc(c, 'ai.undo', { opId })).value.alreadyUndone, true)
      }
    }
  } finally { await controller.stop() }
})

test('笔记 main 真 HTTP：共用服务、成功广播 SSE、幂等不重复广播；新方法日志只含元数据；禁止方法逐个 UNKNOWN_METHOD', async t => {
  const h = noteHarness(t)
  let changes = 0
  const controller = new AgentAccess({ ...h, items: h.svc, stateDir: h.dir, onStatus: () => {}, onChange: () => { changes++; controller.changed() } })
  try {
    assert.equal(controller.status().enabled, false)
    await controller.configure({ enabled: true })
    const c = JSON.parse(readFileSync(join(h.dir, 'agent-access.json'), 'utf8')) as Connection
    const input = { requestKey: 'http-create-key', opId: 'http-create-op', templateId: 'meeting', title: '私密会议', body: '- [ ] 私密待办' }
    const value = await rpc(c, 'notes.create', input)
    assert.equal(value.ok, true); assert.equal(h.notes.get(value.value.note.id).title, '私密会议'); assert.equal(changes, 1)
    assert.deepEqual(await rpc(c, 'notes.create', input), value); assert.equal(changes, 1)
    assert.equal((await rpc(c, 'meta.revision')).value.revision, 1)
    const stream = request({ hostname: '127.0.0.1', port: c.port, path: '/events', headers: { Authorization: `Bearer ${c.token}` } })
    const events: string[] = []
    const opened = new Promise<void>((resolve, reject) => {
      stream.on('error', reject); stream.on('response', res => { res.setEncoding('utf8'); res.on('data', chunk => { events.push(String(chunk)); resolve() }); res.on('error', () => {}) })
    })
    stream.end(); await opened
    try {
      assert.equal((await rpc(c, 'notes.update', { requestKey: 'http-update-key', opId: 'http-update-op', id: value.value.note.id,
        patch: { title: '私密改名' }, expectedRevision: 1 })).ok, true)
      const until = Date.now() + 2000
      while (!events.join('').includes('"revision":2') && Date.now() < until) await new Promise(r => setTimeout(r, 10))
      assert.match(events.join(''), /"revision":2/)
    } finally { stream.destroy() }
    for (const method of forbiddenNoteMethods) assert.equal((await rpc(c, method)).code, 'UNKNOWN_METHOD', method)
    assert.equal((await rpc(c, 'notes.get', { id: value.value.note.id })).ok, true)
    assert.equal(controller.status().lastAccess!.method, 'notes.get')
    const logs = JSON.stringify(controller.status().logs)
    for (const text of ['私密会议', '私密待办', '私密改名', c.token, 'requestKey']) assert.equal(logs.includes(text), false)
  } finally { await controller.stop() }
})

test('新笔记方法继承回环/精确 Host/口令/任意 Origin/鉴权退避；拒绝请求不产生业务写入', async t => {
  const h = noteHarness(t), controller = new AgentAccess({ ...h, items: h.svc, stateDir: h.dir, onStatus: () => {} })
  try {
    await controller.configure({ enabled: true })
    const c = JSON.parse(readFileSync(join(h.dir, 'agent-access.json'), 'utf8')) as Connection
    const input = { requestKey: 'http-guard-key', opId: 'http-guard-op', templateId: 'meeting' }
    assert.equal(isLoopback('192.168.1.2'), false); assert.equal(isLoopback('127.0.0.1'), true)
    // 监听器只绑定 127.0.0.1；真 HTTP 从回环访问，非回环地址由同一守卫拒绝。
    for (const origin of ['', 'null', 'https://evil.example']) assert.equal((await rpc(c, 'notes.create', input, { Origin: origin })).code, 'FORBIDDEN_ORIGIN')
    assert.equal((await rpc(c, 'notes.create', input, { Host: `evil.example:${c.port}` })).code, 'BAD_HOST')
    assert.equal((await rpc(c, 'notes.create', input, { Authorization: 'Bearer wrong' })).code, 'UNAUTHORIZED')
    assert.equal((await rpc(c, 'notes.create', input)).code, 'RATE_LIMITED')
    assert.equal(h.notes.list().notes.length, 0)
    h.clock.tick(501)
    assert.equal((await rpc(c, 'notes.create', input)).ok, true)
  } finally { await controller.stop() }
})

test('新笔记方法继承在途并发限流；未注入服务经 main 明确 INTERNAL', async t => {
  const h = noteHarness(t), pending: (() => void)[] = []
  const server = new AgentServer({ stateDir: h.dir, revision: () => 0, nowMs: Date.now, onLog: () => {},
    dispatch: () => new Promise<void>(resolve => pending.push(resolve)) })
  const requests: Promise<any>[] = []
  try {
    await server.start()
    const c = JSON.parse(readFileSync(join(h.dir, 'agent-access.json'), 'utf8')) as Connection
    for (let i = 0; i < MAX_CONCURRENT; i++) requests.push(rpc(c, 'notes.list'))
    const until = Date.now() + 2000
    while (pending.length < MAX_CONCURRENT && Date.now() < until) await new Promise(r => setTimeout(r, 10))
    assert.equal(pending.length, MAX_CONCURRENT)
    assert.equal((await rpc(c, 'notes.list')).code, 'RATE_LIMITED')
    for (const done of pending) done()
    assert.ok((await Promise.all(requests)).every(r => r.ok))
  } finally { for (const done of pending) done(); await Promise.allSettled(requests); await server.stop() }
  const controller = new AgentAccess({ db: h.db, items: h.svc, clock: h.clock, stateDir: h.dir, onStatus: () => {} })
  try {
    await controller.configure({ enabled: true })
    const c = JSON.parse(readFileSync(join(h.dir, 'agent-access.json'), 'utf8')) as Connection
    for (const method of ['notes.list', 'notes.create', 'projects.list', 'noteTemplates.list', 'notes.split.preview', 'notes.links.add']) {
      const result = await rpc(c, method)
      assert.equal(result.code, 'INTERNAL'); assert.equal(result.message, '笔记服务未初始化')
    }
  } finally { await controller.stop() }
})
