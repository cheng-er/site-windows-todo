import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { request, type IncomingMessage, type ClientRequest } from 'node:http'
import { readFile, access, mkdtemp, rm, readdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeHarness } from './helpers.ts'
import { AgentAccess } from '../../main/src/agent-access.ts'
import { AgentServer, MAX_BODY, MAX_CONCURRENT, MAX_EVENTS } from '../src/agent/server.ts'
import { todayKey } from '../src/domain/date.ts'
import { UiStateStore } from '../../main/src/ui-state.ts'
import { METHODS, Rpc } from '../src/rpc.ts'

type Connection = { port: number; token: string; version: string; pid: number; startedAtMs: number }
async function setup(t: TestContext, enabled = true) {
  const h = makeHarness()
  h.clock.setDay(todayKey(h.clock.nowMs()))
  const dir = await mkdtemp(join(tmpdir(), 'shanji-agent-test-'))
  let pushes = 0
  const controller = new AgentAccess({ db: h.db, items: h.svc, clock: h.clock, stateDir: dir, onStatus: () => { pushes++ } })
  t.after(async () => { await controller.stop(); h.db.close(); await rm(dir, { recursive: true, force: true }) })
  const file = join(dir, 'agent-access.json')
  const connection = async () => JSON.parse(await readFile(file, 'utf8')) as Connection
  if (enabled) await controller.configure({ enabled: true })
  return { h, dir, controller, file, connection, pushes: () => pushes }
}

function call(c: Connection, options: { body?: string; headers?: Record<string, string>; path?: string; method?: string; chunked?: boolean } = {}) {
  return new Promise<{ status: number; value: any; text: string }>((resolve, reject) => {
    const body = options.body ?? JSON.stringify({ method: 'meta.revision', params: {}, actor: { client: 'test-client' } })
    const req = request({ hostname: '127.0.0.1', port: c.port, path: options.path ?? '/rpc', method: options.method ?? 'POST', agent: false,
      headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json', ...(options.chunked ? { 'Transfer-Encoding': 'chunked' } : { 'Content-Length': String(Buffer.byteLength(body)) }), ...options.headers } }, res => {
      let text = ''
      res.setEncoding('utf8'); res.on('data', chunk => { text += chunk })
      res.on('end', () => { try { resolve({ status: res.statusCode!, value: JSON.parse(text), text }) } catch (e) { reject(e) } })
      res.on('error', reject)
    })
    req.on('error', reject)
    req.end(body)
  })
}

/** 连接被对方重置也算「请求被拒」，只用在服务端会提前断开的定长超限请求上。 */
function resetAsRejected(error: NodeJS.ErrnoException) {
  return ['ECONNRESET', 'EPIPE'].includes(error.code ?? '') ? { value: { code: 'BAD_PARAMS' } } : Promise.reject(error)
}

function events(c: Connection):Promise<{ req: ClientRequest; res: IncomingMessage; first: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port: c.port, path: '/events', method: 'GET', agent: false, headers: { Authorization: `Bearer ${c.token}` } }, res => {
      res.setEncoding('utf8')
      res.once('data', first => resolve({ req, res, first: String(first) }))
      res.on('error', () => {})
    })
    req.on('error', reject); req.end()
  })
}

test('main 默认关闭，连接文件原子生成；关闭删除、重开及重启换口令，仅本机偏好持久化', async t => {
  const { controller, file, dir, connection, h } = await setup(t, false)
  assert.equal(controller.status().enabled, false); assert.equal(controller.status().running, false)
  await controller.sync()
  await assert.rejects(access(file))
  await controller.configure({ enabled: true })
  const a = await connection()
  assert.deepEqual(Object.keys(a).toSorted(), ['port','token','version','pid','startedAtMs'].toSorted())
  assert.ok(a.port > 0); assert.match(a.token, /^[A-Za-z0-9_-]{43,}$/); assert.equal(Buffer.from(a.token, 'base64url').length, 32)
  assert.equal(a.version, '0.1'); assert.equal(a.pid, process.pid)
  assert.deepEqual((await readdir(dir)).toSorted(), ['agent-access.json', 'ui-state.json'])
  await controller.configure({ enabled: false })
  assert.equal(controller.status().port, null); await assert.rejects(access(file)); await assert.rejects(call(a))
  await controller.configure({ enabled: true })
  const b = await connection(); assert.notEqual(a.token, b.token)
  assert.equal((await call({ ...b, token: a.token })).value.code, 'UNAUTHORIZED')
  await controller.stop()
  const restarted = new AgentAccess({ db: h.db, items: h.svc, clock: h.clock, stateDir: dir, onStatus: () => {} })
  try {
    assert.equal(restarted.status().enabled, true)
    await restarted.sync()
    const c = await connection(); assert.notEqual(c.token, b.token)
    assert.equal((await call(c)).value.ok, true)
  } finally { await restarted.stop() }
  const persisted = JSON.stringify(h.db.all('SELECT k,v FROM meta'))
  assert.equal(persisted.includes(b.token), false)
})

test('main 真 HTTP：鉴权失败/成功、Host、任何 Origin、写方法和文件路径拒绝', async t => {
  const { connection, h } = await setup(t)
  const c = await connection()
  assert.equal((await call(c, { headers: { Authorization: '' } })).value.code, 'UNAUTHORIZED')
  h.clock.tick(1000)
  assert.deepEqual((await call(c)).value, { ok: true, value: { revision: 0 } })
  assert.equal((await call(c, { headers: { Host: `localhost:${c.port}` } })).status, 200)
  for (const origin of ['', 'null', `http://localhost:${c.port}`, 'https://evil.example']) {
    const res = await call(c, { headers: { Origin: origin } })
    assert.equal(res.status, 403); assert.equal(res.value.code, 'FORBIDDEN_ORIGIN')
  }
  assert.equal((await call(c, { headers: { Host: `evil.example:${c.port}` } })).value.code, 'BAD_HOST')
  for (const method of ['items.delete', 'items.batch', 'agentAccess.configure', 'export.save', '__proto__']) {
    const res = await call(c, { body: JSON.stringify({ method, params: { path: 'C:/secret.txt' } }) })
    assert.equal(res.value.code, 'UNKNOWN_METHOD')
  }
  for (const method of ['items.create', 'items.patch', 'items.setStatus', 'ai.undo', 'photos.get']) {
    assert.equal((await call(c, { body: JSON.stringify({ method, params: { path: 'C:/secret.txt' } }) })).value.code, 'BAD_PARAMS')
  }
  for (const path of ['/agent-access.json', '/../secret', '/rpc?path=C:/secret.txt']) assert.equal((await call(c, { path })).value.code, 'UNKNOWN_METHOD')
})

test('鉴权退避真实接线，冷却后合法访问恢复', async t => {
  const { connection, h } = await setup(t)
  const c = await connection()
  const wrong = { ...c, token: 'wrong' }
  assert.equal((await call(wrong)).value.code, 'UNAUTHORIZED')
  assert.equal((await call(wrong)).value.code, 'RATE_LIMITED')
  assert.equal((await call(c)).value.code, 'RATE_LIMITED')
  h.clock.tick(501)
  assert.equal((await call(c)).value.ok, true)
  assert.equal((await call(c)).value.ok, true)
})

test('HTTP 请求体只收 JSON、拒绝畸形数据，定长和分块均限制 1 MB', async t => {
  const { connection } = await setup(t)
  const c = await connection()
  for (const options of [{ headers: { 'Content-Type': 'text/plain' } }, { body: '{broken' }, { body: '[]' }, { body: 'null' }, { body: '"method"' }]) assert.equal((await call(c, options)).value.code, 'BAD_PARAMS')
  const large = JSON.stringify({ method: 'meta.revision', params: {}, padding: 'x'.repeat(MAX_BODY) })
  // 定长超限时服务端不读请求体就回 400 并断开；Windows 上客户端还在写，偶尔先收到 RST 而读不到这个 400。
  // 两种结果都说明被拒绝了（1.6 打包前复核 M1）。分块要边读边数，总能读到 400。
  assert.equal((await call(c, { body: large }).catch(resetAsRejected)).value.code, 'BAD_PARAMS')
  assert.equal((await call(c, { body: large, chunked: true })).value.code, 'BAD_PARAMS')
  const prefix = '{"method":"meta.revision","params":{},"padding":"'
  const body = `${prefix}${'x'.repeat(MAX_BODY - Buffer.byteLength(prefix) - 2)}"}`
  assert.equal(Buffer.byteLength(body), MAX_BODY)
  assert.equal((await call(c, { body })).value.ok, true)
})

test('main SSE 初始 revision、变化推送、心跳及关闭立即断开，HTTP/轮询版本一致', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  t.after(() => t.mock.timers.reset())
  const { connection, controller, file } = await setup(t)
  const c = await connection()
  const stream = await events(c)
  t.after(() => { stream.res.destroy(); stream.req.destroy() })
  assert.match(stream.first, /data: {"revision":0}/)
  const changed = new Promise<string>(resolve => stream.res.once('data', data => resolve(String(data))))
  controller.changed()
  assert.match(await changed, /data: {"revision":1}/)
  assert.deepEqual((await call(c)).value.value, { revision: 1 })
  const heartbeat = new Promise<string>(resolve => stream.res.once('data', data => resolve(String(data))))
  t.mock.timers.tick(10_000)
  assert.match(await heartbeat, /: heartbeat/)
  const closed = new Promise<void>(resolve => stream.res.once('close', resolve))
  await controller.configure({ enabled: false }); await closed
  await assert.rejects(access(file))
})

test('main 日志仅元数据、内存有界，状态推送、日切计数不依赖日志保留数', async t => {
  const { connection, controller, h, pushes, dir } = await setup(t)
  const c = await connection()
  const secret = '事项私密内容与口令不得进入日志'
  for (let i = 0; i < 105; i++) await call(c, { body: JSON.stringify({ method: 'meta.revision', params: {}, actor: { client: 'paseo-plugin', session: 's', opId: 'o', secret }, secret }) })
  await call(c, { body: JSON.stringify({ method: secret, params: { secret }, actor: { client: 'test' } }) })
  const status = controller.status()
  assert.equal(status.logs.length, 100); assert.equal(status.todayCalls, 106)
  assert.deepEqual(Object.keys(status.lastAccess!).toSorted(), ['atMs','method','actor','durationMs','code'].toSorted())
  assert.equal(status.lastAccess!.method, 'unknown'); assert.equal(status.lastAccess!.code, 'UNKNOWN_METHOD')
  assert.equal(JSON.stringify(status).includes(secret), false); assert.equal(JSON.stringify(status).includes(c.token), false)
  assert.ok(pushes() >= 106); assert.deepEqual((await readdir(dir)).toSorted(), ['agent-access.json', 'ui-state.json'])
  h.clock.setDay('2026-02-03'); assert.equal(controller.status().todayCalls, 0)
})

test('main 并行开关串行化，最终关闭无残留；退出后不再允许重开', async t => {
  const { controller, file } = await setup(t, false)
  await Promise.all([controller.configure({ enabled: true }), controller.configure({ enabled: false }), controller.configure({ enabled: true }), controller.configure({ enabled: false })])
  assert.equal(controller.status().running, false); await assert.rejects(access(file))
  await controller.stop()
  await assert.rejects(controller.configure({ enabled: true }))
})

test('启动配置错误可见；默认关闭清理崩溃残留连接文件', async t => {
  const { controller, file, h, dir } = await setup(t, false)
  await writeFile(file, '{"token":"stale"}')
  await controller.sync(); await assert.rejects(access(file))
  const failed = new AgentAccess({ db: h.db, items: h.svc, clock: h.clock, stateDir: join(dir, 'missing'), uiState: new UiStateStore(dir), onStatus: () => {} })
  try {
    const status = await failed.configure({ enabled: true })
    assert.equal(status.running, false); assert.ok(status.lastError)
  } finally { await failed.stop() }
})

test('服务限制 RPC 在途并发，超额请求拒绝，释放后恢复；SSE 单独有界', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'shanji-agent-concurrent-'))
  const pending: (() => void)[] = []
  const server = new AgentServer({ stateDir: dir, nowMs: Date.now, revision: () => 0, onLog: () => {},
    dispatch: () => new Promise<void>(resolve => pending.push(resolve)) })
  const streams: Awaited<ReturnType<typeof events>>[] = []
  const requests: ReturnType<typeof call>[] = []
  t.after(async () => {
    for (const resolve of pending) resolve()
    for (const s of streams) { s.res.destroy(); s.req.destroy() }
    await Promise.allSettled(requests)
    await server.stop(); await rm(dir, { recursive: true, force: true })
  })
  await server.start()
  const c = JSON.parse(await readFile(join(dir, 'agent-access.json'), 'utf8')) as Connection
  for (let i = 0; i < MAX_CONCURRENT; i++) requests.push(call(c))
  const deadline = Date.now() + 3000
  while (pending.length < MAX_CONCURRENT && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(pending.length, MAX_CONCURRENT)
  assert.equal((await call(c)).value.code, 'RATE_LIMITED')
  for (const resolve of pending) resolve()
  assert.ok((await Promise.all(requests)).every(r => r.value.ok))
  for (let i = 0; i < MAX_EVENTS; i++) streams.push(await events(c))
  const refused = await events(c)
  refused.res.destroy(); refused.req.destroy()
  assert.equal(refused.res.statusCode, 429); assert.match(refused.first, /RATE_LIMITED/)
})

test('远程 RPC 不能读写接入设置', async t => {
  const { h } = await setup(t, false)
  for (const method of ['agentAccess.status', 'agentAccess.configure']) assert.throws(() => h.rpc.dispatch(method, { enabled: true }, 'remote'), (e: any) => e.code === 'FORBIDDEN')
})


test('L2b 真 HTTP 修改全部字段、延期、状态、归属和安排日后按同一批撤回；摘要与服务读回一致', async t => {
  const { h, connection, controller } = await setup(t)
  const c = await connection()
  const task = h.seed({ dueAt: '2026-02-05' })
  const issue = h.seed({ type: 'SITE_ISSUE', category: '安全' })
  const original = h.svc.get(task), originalIssue = h.svc.get(issue)
  const actor = { client: 'http-test', model: 'http-model', opId: 'http-batch' }
  const rpc = async (method: string, params: unknown, source: unknown = actor) =>
    (await call(c, { body: JSON.stringify({ method, params, actor: source }) })).value
  for (const [method, params] of [
    ['items.patch', { id: task, title: 'HTTP 标题私密', note: 'HTTP 备注私密', priority: 'high',
      steps: [{ text: '步骤私密', done: true }], tags: ['标签私密'], remindAt: '2026-02-04 09:00' }],
    ['items.patch', { id: issue, category: '质量', severity: 'high' }],
    ['items.setDue', { id: task, dueAt: '2026-02-07', delayReason: '等材料' }],
    ['items.setPlanDate', { ids: [task], date: '2026-02-04' }],
    ['items.setDomain', { ids: [task], domain: 'daily' }],
    ['items.setStatus', { ids: [task, issue], status: 'done' }],
  ] as const) {
    const r = await rpc(method, params)
    assert.equal(r.ok, true, JSON.stringify(r)); assert.equal(r.value.opId, actor.opId)
    for (const item of r.value.items) assert.equal(item.title, h.svc.get(item.id).text)
  }
  const stream = await events(c)
  const event = new Promise<string>(resolve => stream.res.once('data', chunk => resolve(String(chunk))))
  const before = (await rpc('meta.revision', {})).value.revision
  const undone = await rpc('ai.undo', { opId: actor.opId })
  assert.equal(undone.ok, true); assert.ok(undone.value.undone >= 12)
  assert.match(await event, new RegExp(`"revision":${before + 1}`))
  stream.res.destroy(); stream.req.destroy()
  const after = await rpc('items.get', { id: task })
  for (const field of ['text', 'note', 'priority', 'tags', 'steps', 'dueAt', 'myDayDate', 'remindAt', 'status', 'domain', 'closedAtMs', 'closedBy', 'result'] as const) {
    assert.deepEqual(h.svc.get(task)[field], original[field], field)
  }
  assert.equal(h.svc.get(issue).category, originalIssue.category)
  assert.equal(h.svc.get(issue).severity, originalIssue.severity)
  assert.equal(after.value.title, original.text)
  assert.equal(after.value.timeline.filter((e: any) => e.action === 'delay').length, 1)
  const status = JSON.stringify(controller.status())
  for (const secret of ['HTTP 标题私密', 'HTTP 备注私密', '步骤私密', '标签私密']) assert.equal(status.includes(secret), false)
  assert.equal(controller.status().lastAccess?.method, 'items.get')
  const created = await rpc('records.add', { text: 'HTTP 记录', date: '2026-02-01' }, {})
  assert.equal(created.ok, true); assert.ok(created.value.opId)
  assert.equal(created.value.items[0].businessDate, '2026-02-01')
  assert.equal((await rpc('ai.undo', { opId: created.value.opId })).value.undone, 1)
  const newTask = await rpc('items.create', { type: 'task', title: 'HTTP 新建' }, {})
  assert.equal(newTask.ok, true)
  assert.equal((await rpc('ai.undo', { opId: newTask.value.opId })).value.undone, 1)
})

test('L2b 写方法继承 HTTP 全部守卫；失败不写库，日志不带写入内容', async t => {
  const { h, connection, controller } = await setup(t)
  const c = await connection()
  const body = JSON.stringify({ method: 'items.create', params: { type: 'task', title: '私密写入内容' } })
  for (const headers of [{ Origin: 'http://localhost' }, { Host: 'evil.example:80' }, { Authorization: 'Bearer wrong' }]) {
    assert.equal((await call(c, { body, headers })).value.ok, false)
  }
  assert.equal(h.svc.list().length, 0)
  assert.equal(JSON.stringify(controller.status()).includes('私密写入内容'), false)
  h.clock.tick(1000)
  const rejected = await call(c, { body: JSON.stringify({ method: 'items.setDue', params: { id: h.seed({ dueAt: '2026-02-01' }), dueAt: null } }) })
  assert.equal(rejected.status, 400); assert.equal(rejected.value.code, 'DELAY_REASON_REQUIRED')
})

test('L2c main 接线允许随手记预览、批量保存和撤回；接入配置仅本机读取', async t => {
  const { h, connection, controller } = await setup(t)
  const c = await connection()
  const rpcCall = async (method: string, params: unknown, opId = 'l2c-main') => (await call(c, { body: JSON.stringify({ method, params, actor: { client: '测试', model: 'unknown', opId } }) })).value
  const input = { text: '明天下午三点交资料\n后天前买菜' }
  const preview = await rpcCall('capture.preview', input)
  assert.equal(preview.ok, true); assert.equal(preview.value.length, 2); assert.equal(h.svc.list().length, 0)
  const saved = await rpcCall('items.capture', input)
  assert.equal(saved.ok, true); assert.equal(saved.value.items.length, 2)
  assert.equal((await rpcCall('ai.undo', { opId: saved.value.opId })).value.undone, 2)
  assert.equal((await rpcCall('agentAccess.connectionConfig', {})).code, 'UNKNOWN_METHOD')
  assert.equal(METHODS['agentAccess.connectionConfig']!.permission, 'local-only')
  await controller.stop()
})

test('L2b 开关偏好从旧 meta 迁移一次，ui-state 优先；新库和导入不改变本机选择', async t => {
  const { h, dir, controller } = await setup(t, false)
  await controller.stop()
  h.db.run("INSERT INTO meta(k,v) VALUES ('agent_access_enabled','true')")
  const prefs = new UiStateStore(dir)
  prefs.savePrefs({ dateTimezone: 'local', page: 'all' })
  const migrated = new AgentAccess({ db: h.db, items: h.svc, clock: h.clock, stateDir: dir, uiState: prefs, onStatus: () => {} })
  try {
    assert.equal(migrated.status().enabled, true)
    assert.equal(h.db.get("SELECT v FROM meta WHERE k='agent_access_enabled'"), undefined)
    const disk = JSON.parse(await readFile(join(dir, 'ui-state.json'), 'utf8'))
    assert.equal(disk.prefs.agentAccessEnabled, true); assert.equal(disk.prefs.dateTimezone, 'local')
    await migrated.configure({ enabled: false })
    prefs.savePrefs({ page: 'settings' }); prefs.flush()
    assert.equal(JSON.parse(await readFile(join(dir, 'ui-state.json'), 'utf8')).prefs.agentAccessEnabled, false)
  } finally { await migrated.stop() }
  // 备份恢复带来的旧行不能覆盖已有的本机关闭决定。
  h.db.run("INSERT INTO meta(k,v) VALUES ('agent_access_enabled','true')")
  const restored = new AgentAccess({ db: h.db, items: h.svc, clock: h.clock, stateDir: dir, onStatus: () => {} })
  try {
    assert.equal(restored.status().enabled, false)
    assert.equal(h.db.get("SELECT v FROM meta WHERE k='agent_access_enabled'"), undefined)
  } finally { await restored.stop() }
})

test('L2b 偏好迁移落盘失败保留旧行；开关保存失败不改变内存或监听', async t => {
  const { h, dir, controller } = await setup(t, false)
  await controller.stop()
  const prefs = new UiStateStore(dir)
  h.db.run("INSERT INTO meta(k,v) VALUES ('agent_access_enabled','true')")
  const failure = t.mock.method(prefs, 'saveAgentAccessEnabled', () => { throw new Error('注入磁盘失败') })
  assert.throws(() => new AgentAccess({ db: h.db, items: h.svc, clock: h.clock, stateDir: dir, uiState: prefs, onStatus: () => {} }))
  assert.equal(h.db.get<{ v: string }>("SELECT v FROM meta WHERE k='agent_access_enabled'")!.v, 'true')
  failure.mock.restore()
  h.db.run("DELETE FROM meta WHERE k='agent_access_enabled'")
  const next = new AgentAccess({ db: h.db, items: h.svc, clock: h.clock, stateDir: dir, uiState: prefs, onStatus: () => {} })
  try {
    t.mock.method(prefs, 'saveAgentAccessEnabled', () => { throw new Error('注入磁盘失败') })
    await assert.rejects(next.configure({ enabled: true }))
    assert.equal(next.status().enabled, false); assert.equal(next.status().running, false)
  } finally { await next.stop() }
})

test('L2b configure 是写方法且显式禁止业务广播；实际配置仍持久化并启停', async t => {
  const { h, controller } = await setup(t, false)
  assert.equal(METHODS['agentAccess.configure']!.kind, 'write')
  assert.equal(METHODS['agentAccess.configure']!.broadcast, false)
  let changes = 0
  const rpc = new Rpc({ items: h.svc, filters: {} as never, templates: {} as never, sync: null, saveFile: null, remote: null, agentAccess: controller }, () => changes++)
  await rpc.dispatch('agentAccess.configure', { enabled: true })
  assert.equal(controller.status().running, true); assert.equal(changes, 0)
  await rpc.dispatch('agentAccess.configure', { enabled: false })
  assert.equal(controller.status().running, false); assert.equal(changes, 0)
})
