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

function events(c: Connection): Promise<{ req: ClientRequest; res: IncomingMessage; first: string }> {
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
  assert.deepEqual(await readdir(dir), ['agent-access.json'])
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
  for (const method of ['items.create', 'items.patch', 'items.setStatus', 'ai.undo', 'photos.get', 'agentAccess.configure', 'export.save', '__proto__']) {
    const res = await call(c, { body: JSON.stringify({ method, params: { path: 'C:/secret.txt' } }) })
    assert.equal(res.value.code, 'UNKNOWN_METHOD')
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
  for (const chunked of [false, true]) assert.equal((await call(c, { body: large, chunked })).value.code, 'BAD_PARAMS')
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
  assert.ok(pushes() >= 106); assert.deepEqual(await readdir(dir), ['agent-access.json'])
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
  const failed = new AgentAccess({ db: h.db, items: h.svc, clock: h.clock, stateDir: join(dir, 'missing'), onStatus: () => {} })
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
