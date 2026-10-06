import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { listenOnFetchSafePort } from './safe-listen.ts'
import { makeHarness } from './helpers.ts'
import { complete, type AiConfig } from '../src/ai/index.ts'
import { Rpc } from '../src/rpc.ts'
import { FilterService } from '../src/service/filters.ts'
import { TemplateService } from '../src/service/templates.ts'
import { CAPTURE_SCHEMA, type CaptureRecognition } from '../src/capture/ai.ts'
import type { AiFacade } from '../src/service/ai-gateway.ts'
import { withCaptureSignal } from '../src/capture/request-signal.ts'

for (const format of ['openai', 'anthropic'] as const) {
  test(`C11 ${format} 本地服务完整 capture.recognize，真实接口层接受 schema`, async t => {
    const requests: any[] = []
    const payload = { drafts: [{ original: '明天联系监理', title: '联系监理', type: 'WORK_TASK', category: null, domain: 'work', planDate: '2026-10-05', due: null, date: null, remind: null }], duplicates: [] }
    const server = createServer((req, res) => {
      let raw = ''; req.on('data', c => { raw += c }); req.on('end', () => {
        requests.push({ path: req.url, body: JSON.parse(raw) }); res.setHeader('content-type', 'application/json')
        const text = JSON.stringify(payload)
        res.end(JSON.stringify(format === 'openai'
          ? { choices: [{ message: { role: 'assistant', content: text }, finish_reason: 'stop' }] }
          : { content: [{ type: 'text', text }], stop_reason: 'end_turn' }))
      })
    })
    const port = await listenOnFetchSafePort(server)
    t.after(async () => { server.closeAllConnections(); await new Promise<void>(r => server.close(() => r())) })
    const h = makeHarness(); t.after(() => h.db.close())
    t.mock.method(Date, 'now', () => Date.parse('2026-10-04T10:00:00+08:00'))
    const config: AiConfig = { enabled: true, providers: [{ id: 'fake', name: '本地测试', format, baseUrl: `http://127.0.0.1:${port}` }],
      routes: { fast: { providerId: 'fake', model: 'fake-model' }, deep: null, vision: null },
      capabilities: { fake: { 'fake-model': { ok: true, structured: true, stream: false, vision: false, checkedAt: '2026-10-04', latencyMs: 1 } } } }
    const ai: AiFacade = { available: () => true, contentScope: () => ({ title: false, steps: true, note: true, timeline: true }),
      complete: (purpose, req) => complete(config, { ...req, purpose }),
      settings: () => { throw new Error('unused') }, configure: () => { throw new Error('unused') }, probe: async () => { throw new Error('unused') } }
    const rpc = new Rpc({ items: h.svc, filters: new FilterService(h.db, () => 'f'), templates: new TemplateService(h.db, () => 't'), ai, sync: null, remote: null, saveFile: null })
    const result = await rpc.dispatch('capture.recognize', { text: '明天联系监理', side: 'work' }) as CaptureRecognition
    assert.equal(result.source, 'ai'); assert.equal(result.drafts[0]!.title, '联系监理'); assert.equal(requests.length, 1)
    if (format === 'openai') assert.deepEqual(requests[0].body.response_format.json_schema.schema, CAPTURE_SCHEMA)
    else assert.match(requests[0].body.system, /JSON/)
    assert.equal(h.svc.list().length, 0)
  })
}

test('m1 PA IPC上下文经RPC与真实complete中止本地HTTP连接', async t => {
  let received!: () => void, closed!: () => void
  const got = new Promise<void>(r => { received = r }), disconnected = new Promise<void>(r => { closed = r })
  const server = createServer((req, res) => { req.resume(); res.on('close', closed); received() })
  const port = await listenOnFetchSafePort(server)
  t.after(async () => { server.closeAllConnections(); await new Promise<void>(r => server.close(() => r())) })
  const h = makeHarness(); t.after(() => h.db.close()); t.mock.method(Date, 'now', () => Date.parse('2026-10-04T10:00:00+08:00'))
  const config: AiConfig = { enabled: true, providers: [{ id: 'fake', name: '本地', format: 'openai', baseUrl: `http://127.0.0.1:${port}` }], routes: { fast: { providerId: 'fake', model: 'm' }, deep: null, vision: null }, capabilities: {} }
  let forwarded: AbortSignal | undefined
  const ai: AiFacade = { available: () => true, contentScope: () => ({ title: false, steps: false, note: false, timeline: false }),
    complete: (purpose, req) => { forwarded = req.signal; return complete(config, { ...req, purpose }) }, settings: () => { throw new Error('unused') }, configure: () => { throw new Error('unused') }, probe: async () => { throw new Error('unused') } }
  const rpc = new Rpc({ items: h.svc, filters: new FilterService(h.db, () => 'f'), templates: new TemplateService(h.db, () => 't'), ai, sync: null, remote: null, saveFile: null })
  const controller = new AbortController(), job = withCaptureSignal(controller.signal, () => Promise.resolve(rpc.dispatch('capture.recognize', { text: '明天联系监理', side: 'work' })))
  await got; controller.abort()
  // 变异时不等网络超时：释放本地响应，结果将不再是 aborted。
  if (!forwarded) server.closeAllConnections()
  const r = await job as CaptureRecognition; assert.equal(r.fail?.reason, 'aborted'); await disconnected
})
