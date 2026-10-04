import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { listenOnFetchSafePort } from './safe-listen.ts'
import { makeHarness } from './helpers.ts'
import { Rpc } from '../src/rpc.ts'
import { FilterService } from '../src/service/filters.ts'
import { complete, type AiConfig } from '../src/ai/index.ts'
import type { AiFacade } from '../src/service/ai-gateway.ts'
import type { AskResult } from '../src/ask/contracts.ts'
import { QUERY_SCHEMA } from '../src/ask/query.ts'
import { ANSWER_SCHEMA } from '../src/ask/answer.ts'
import { withCaptureSignal } from '../src/capture/request-signal.ts'

const query = { keywords: ['闭水'], domain: 'work', types: [], status: 'any', dateField: null, from: null, to: null, sort: null }
const answer = { answer: '仍未完成。', sources: [{ id: 'a', reason: '状态未完成' }], notFound: false }
function gateway(base: string, format: 'openai' | 'anthropic'): AiFacade {
  const config: AiConfig = { enabled: true, providers: [{ id: 'fake', name: '本地测试', format, baseUrl: base }],
    routes: { fast: { providerId: 'fake', model: 'fake-fast' }, deep: { providerId: 'fake', model: 'fake-deep' }, vision: null },
    capabilities: { fake: Object.fromEntries(['fake-fast', 'fake-deep'].map(m => [m, { ok: true, structured: true, stream: false, vision: false, checkedAt: '2026-10-04', latencyMs: 1 }])) } }
  return { available: () => true, contentScope: () => ({ title: false, steps: false, note: false, timeline: false }),
    complete: (purpose, req) => complete(config, { ...req, purpose }), settings: () => ({ enabled: true, encryptionAvailable: false,
      providers: [{ id: 'fake', presetId: null, name: '本地测试', format, baseUrl: base, models: ['fake-fast', 'fake-deep'], hasKey: false, keyTail: null, keyUndecryptable: false, capabilities: {} }], routes: config.routes,
      content: { title: false, steps: false, note: false, timeline: false } }), configure: () => { throw new Error('unused') }, probe: async () => { throw new Error('unused') } }
}
for (const format of ['openai', 'anthropic'] as const) {
  test(`D214 ${format} 真实接口层两步schema与隐私请求体，RPC只读`, async t => {
    const requests: any[] = []
    const server = createServer((req, res) => {
      let raw = ''; req.on('data', c => { raw += c }); req.on('end', () => {
        const body = JSON.parse(raw)
        requests.push({ path: req.url, body })
        const text = JSON.stringify(requests.length === 1 ? query : answer)
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify(format === 'openai' ? { choices: [{ message: { role: 'assistant', content: text }, finish_reason: 'stop' }] }
          : { content: [{ type: 'tool_use', id: 'ask-tool', name: body.tools[0].name, input: JSON.parse(text) }], stop_reason: 'tool_use' }))
      })
    })
    const port = await listenOnFetchSafePort(server)
    t.after(async () => { server.closeAllConnections(); await new Promise<void>(r => server.close(() => r())) })
    const h = makeHarness(); t.after(() => h.db.close()); h.seed({ id: 'a', text: '闭水秘密标题' })
    t.mock.method(Date, 'now', () => Date.parse('2026-10-04T10:00:00+08:00'))
    const ai = gateway(`http://127.0.0.1:${port}`, format)
    const rpc = new Rpc({ items: h.svc, filters: new FilterService(h.db, () => 'f'), templates: h.templates, ai, remote: null, sync: null, saveFile: null })
    const revision = h.svc.revision
    const result = await rpc.dispatch('ask.run', { text: '闭水', side: 'work' }) as AskResult
    assert.equal(result.mode, 'answer'); assert.equal(result.usage.model, 'fake-deep'); assert.equal(requests.length, 2)
    assert(!JSON.stringify(requests).includes('秘密标题')); assert(!JSON.stringify(requests[0].body).includes('"id":"a"'))
    assert.equal(requests[0].body.model, 'fake-fast'); assert.equal(requests[1].body.model, 'fake-deep')
    if (format === 'openai') {
      assert.deepEqual(requests[0].body.response_format.json_schema.schema, QUERY_SCHEMA)
      assert.deepEqual(requests[1].body.response_format.json_schema.schema, ANSWER_SCHEMA)
      assert.equal(requests[0].path, '/chat/completions')
    } else {
      assert.deepEqual(requests[0].body.tools[0].input_schema, QUERY_SCHEMA)
      assert.deepEqual(requests[1].body.tools[0].input_schema, ANSWER_SCHEMA)
      assert.equal(requests[0].body.tool_choice.type, 'tool'); assert.equal(requests[1].body.tool_choice.type, 'tool')
      assert.match(requests[0].body.system, /JSON/); assert.match(requests[1].body.system, /sources/); assert.equal(requests[0].path, '/v1/messages')
    }
    assert.equal(h.svc.revision, revision); assert.equal(h.svc.get('a').timeline.length, 0)
  })
}
for (const phase of ['fast', 'deep'] as const) {
  test(`D215 ${phase} IPC上下文经RPC与真实接口层断开HTTP连接，取消不走失败退路`, async t => {
    let received!: () => void, disconnected!: () => void
    const got = new Promise<void>(r => { received = r }), closed = new Promise<void>(r => { disconnected = r })
    let count = 0
    const server = createServer((req, res) => {
      req.resume(); count++
      if (phase === 'deep' && count === 1) {
        res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(query) }, finish_reason: 'stop' }] })); return
      }
      res.on('close', disconnected); received()
    })
    const port = await listenOnFetchSafePort(server)
    t.after(async () => { server.closeAllConnections(); await new Promise<void>(r => server.close(() => r())) })
    const h = makeHarness(); t.after(() => h.db.close()); h.seed({ id: 'a', text: '闭水' })
    const ai = gateway(`http://127.0.0.1:${port}`, 'openai'), rpc = new Rpc({ items: h.svc, filters: new FilterService(h.db, () => 'f'), templates: h.templates, ai, remote: null, sync: null, saveFile: null })
    const c = new AbortController(), job = withCaptureSignal(c.signal, () => Promise.resolve(rpc.dispatch('ask.run', { text: '闭水', side: 'work' })))
    await got; c.abort()
    await assert.rejects(job); await closed
    assert.equal(count, phase === 'fast' ? 1 : 2); assert.equal(h.svc.revision, 0)
  })
}
test('D220 真实接口层保留合法关键词、坏枚举交业务层逐字段默认，而非整问丢弃', async t => {
  const requests: any[] = []
  const server = createServer((req, res) => {
    let raw = ''; req.on('data', c => { raw += c }); req.on('end', () => {
      const body = JSON.parse(raw); requests.push(body)
      const reply = body.model === 'fake-fast' ? { ...query, status: 'bad', types: ['bad'], sort: 'bad', dateField: 'bad', domain: 'daily' } : answer
      res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(reply) }, finish_reason: 'stop' }] }))
    })
  })
  const port = await listenOnFetchSafePort(server)
  t.after(async () => { server.closeAllConnections(); await new Promise<void>(r => server.close(() => r())) })
  const h = makeHarness(); t.after(() => h.db.close()); h.seed({ id: 'a', text: '闭水' })
  const ai = gateway(`http://127.0.0.1:${port}`, 'openai'), rpc = new Rpc({ items: h.svc, filters: new FilterService(h.db, () => 'f'), templates: h.templates, ai, remote: null, sync: null, saveFile: null })
  const r = await rpc.dispatch('ask.run', { text: '闭水发了吗', side: 'work' }) as AskResult
  assert.equal(r.mode, 'answer'); assert.deepEqual(r.query.keywords, ['闭水']); assert.equal(r.query.status, 'any'); assert.deepEqual(r.query.types, []); assert.equal(r.query.dateField, null); assert.equal(r.query.sort, null); assert.equal(r.query.domain, 'work')
  assert.equal(requests.length, 2)
})

test('D221 真实接口层坏字段类型、缺失字段和多余字段不抹掉其余合法条件', async t => {
  let first: unknown = query, count = 0
  const server = createServer((req, res) => {
    let raw = ''; req.on('data', c => { raw += c }); req.on('end', () => {
      const body = JSON.parse(raw); count++
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(body.model === 'fake-fast' ? first : answer) }, finish_reason: 'stop' }] }))
    })
  })
  const port = await listenOnFetchSafePort(server)
  t.after(async () => { server.closeAllConnections(); await new Promise<void>(r => server.close(() => r())) })
  const h = makeHarness(); t.after(() => h.db.close()); h.seed({ id: 'a', text: '闭水' })
  const rpc = new Rpc({ items: h.svc, filters: new FilterService(h.db, () => 'f'), templates: h.templates,
    ai: gateway(`http://127.0.0.1:${port}`, 'openai'), remote: null, sync: null, saveFile: null })
  for (const bad of [{ status: 3 }, { types: 'WORK_TASK' }, { keywords: [3] }, { keywords: 3 }, { domain: {} },
    { dateField: 3 }, { from: 3 }, { to: [] }, { sort: false }]) {
    first = { ...query, ...bad }
    const before = count
    const r = await rpc.dispatch('ask.run', { text: '闭水发了吗', side: 'work' }) as AskResult
    const badKeywords = Object.hasOwn(bad, 'keywords')
    assert.equal(r.mode, badKeywords ? 'not-found' : 'answer', JSON.stringify(bad))
    assert.deepEqual(r.query.keywords, badKeywords ? ['闭水发了吗'] : ['闭水'])
    assert.equal(r.queryFail, undefined); assert.equal(count - before, badKeywords ? 1 : 2)
  }
  const { status: _status, ...partial } = query
  first = { ...partial, extra: '忽略' }
  const r = await rpc.dispatch('ask.run', { text: '闭水发了吗', side: 'work' }) as AskResult
  assert.equal(r.mode, 'answer'); assert.deepEqual(r.query.keywords, ['闭水']); assert.equal(r.query.status, 'any')
})
