import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { AgentServer } from '../src/agent/server.ts'
import { AgentReader } from '../src/agent/reader.ts'
import { AgentWriter } from '../src/agent/writer.ts'
import { makeHarness } from './helpers.ts'

const data = (r: any) => JSON.parse(r.content[0].text.split('\n\n')[1])

for (const development of [true, false]) test(`Electron 内置 Node 启动 MCP（${development ? '开发态' : '正式态'}）：握手、全部工具、业务写入及撤销、轮换和错误均不泄漏口令`, { timeout: 20000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'shanji-mcp-'))
  const dir = join(root, development ? '工程记录-dev' : '工程记录'); await mkdir(dir)
  const h = makeHarness()
  const reader = new AgentReader(h.svc, h.clock, () => h.svc.revision)
  const writer = new AgentWriter(h.svc, h.clock, () => {})
  const actors: unknown[] = []
  const server = new AgentServer({ stateDir: dir, dispatch: (m, p, a) => {
    actors.push(a)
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
  t.after(async () => { child.kill(); lines.close(); await server.stop(); h.db.close(); await rm(root, { recursive: true, force: true }) })
  const init = await call('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'Claude Code 测试', version: '1' } })
  assert.equal(init.result.protocolVersion, '2025-11-25'); assert.equal(init.result.serverInfo.name, 'shanji')
  assert.ok(init.result.capabilities.tools); assert.match(init.result.instructions, /shanji_overview/)
  notify('notifications/initialized')
  assert.deepEqual((await call('ping')).result, {})
  const tools = (await call('tools/list')).result.tools
  assert.equal(tools.length, 16); assert.ok(tools.every((x: any) => /^[a-zA-Z0-9_-]+$/.test(x.name) && !/delete|remove/.test(x.name)))
  assert.equal((await call('unknown')).error.code, -32601)
  assert.equal((await call('tools/call', { name: 'items.delete' })).error.code, -32602)
  const missing = await tool('shanji_overview')
  assert.equal(missing.isError, true); assert.match(missing.content[0].text, /闪记没在运行/); assert.ok(data(missing).opId)
  await server.start()
  const original = JSON.parse(await readFile(join(dir, 'agent-access.json'), 'utf8'))
  const overview = await tool('shanji_overview'); assert.ok(data(overview).value.fieldNotes)
  const created = data(await tool('shanji_create', { type: 'task', title: '协议测试', dueAt: '2026-02-03' }))
  const id = created.value.items[0].id
  assert.equal(created.opId, created.value.opId)
  assert.deepEqual(actors.at(-1), { client: 'Claude Code 测试', model: 'unknown', opId: created.opId })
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
    rejected: ['连接文件缺失', '口令错误', '延期原因缺失', '未知方法', '未知工具', '连接拒绝'], tokenAbsent: true }))
  child.stdin.end()
  const [code] = await once(child, 'exit'); assert.equal(code, 0)
})

test('MCP 按客户端版本握手；坏 JSON、无效请求和握手前工具调用均明确拒绝', () => {
  for (const protocolVersion of ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25']) {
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
    assert.equal(replies[2].error.code, -32600); assert.equal(replies[3].result.protocolVersion, protocolVersion)
    assert.deepEqual(replies[4].result, {})
  }
})
