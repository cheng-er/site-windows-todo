/* 页边 AI 助手（P2 线 D1）· 接口层契约测试
 *
 * 假网关只能证明「我们以为发出了什么」。这里走**真接口层**
 * （`core/src/ai` 的 complete → 真 HTTP 假服务），验证两个方法给的
 * schema / 消息能被接口层接受、服务端回的 JSON 能校验回来。
 * 不调用任何真实厂商接口。
 */

import { test, describe, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import { listenOnFetchSafePort } from './safe-listen.ts'
import { complete, type AiConfig } from '../src/ai/index.ts'
import type { AiContentScope, AiGateway, AiGatewayRequest } from '../src/service/ai-gateway.ts'
import type { CompleteResult, Purpose } from '../src/ai/types.ts'
import { assistMyDayFirst, assistQuadCheckup, type AssistDeps } from '../src/service/assist.ts'
import type { Item } from '../src/types.ts'

const DAY = '2026-02-02'

/* ── 假服务：单端点 OpenAI 兼容，回固定 JSON 文本 ── */

let server: Server
let base = ''
let replyText = '{}'
const seen: { body: any }[] = []

before(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', c => chunks.push(c as Buffer))
    req.on('end', () => {
      seen.push({ body: JSON.parse(Buffer.concat(chunks).toString('utf8')) })
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        id: 'x', object: 'chat.completion', created: 1, model: 'm1',
        choices: [{ index: 0, message: { role: 'assistant', content: replyText }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      }))
    })
  })
  const port = await listenOnFetchSafePort(server)
  base = `http://127.0.0.1:${port}`
})
after(() => new Promise<void>(r => { server.closeAllConnections(); server.close(() => r()) }))
beforeEach(() => { seen.length = 0; replyText = '{}' })

const cfg = (): AiConfig => ({
  enabled: true,
  providers: [{ id: 'o', name: '本地假', format: 'openai', baseUrl: `${base}/v1` }],
  routes: { fast: { providerId: 'o', model: 'm1' }, deep: { providerId: 'o', model: 'm1' }, vision: null },
  capabilities: {},
})

/* 门面薄壳：接口层真发，scope 全开标题 */
const gateway = (c: AiConfig, scope: AiContentScope): AiGateway => ({
  available: () => c.enabled,
  complete: (purpose: Purpose, req: AiGatewayRequest): Promise<CompleteResult> =>
    complete(c, { ...req, purpose }),
  contentScope: () => scope,
})

const SCOPE: AiContentScope = { title: true, steps: false, note: false, timeline: false }

const item = (id: string, over: Partial<Item> = {}): Item => ({
  id, type: 'WORK_TASK', status: 'OPEN', text: `事项-${id}`,
  businessDate: '2026-02-01', createdBy: 'pc', createdAtMs: 1, updatedAtMs: 1,
  statusUpdatedAtMs: 1, photos: [], tags: [], domain: 'work', timeline: [],
  ...over,
})

const deps = (ai: AiGateway | null, items: Item[]): AssistDeps => ({ items: { list: () => items }, ai })

describe('契约：assist.myDayFirst', () => {
  test('schema 被接口层接受，回来的 JSON 校验通过并过滤', async () => {
    /* e = 以前排过没做完（D-1b 候选）；overdue 已不算候选 */
    const items = [item('a', { myDayDate: DAY }), item('b', { myDayDate: DAY }), item('e', { myDayDate: '2026-02-01' })]
    replyText = JSON.stringify({
      first: [{ id: 'a', reason: '先做它' }, { id: 'ghost', reason: '不存在' }],
      addToday: [{ id: 'e', reason: '逾期了' }],
    })
    const r = await assistMyDayFirst(deps(gateway(cfg(), SCOPE), items), { day: DAY, domain: 'all' })
    assert.equal(r.ok, true)
    if (!r.ok) return
    assert.deepEqual(r.first, [{ id: 'a', reason: '先做它' }])
    assert.deepEqual(r.addToday, [{ id: 'e', reason: '逾期了' }])
    assert.equal(r.provider, '本地假')
    assert.equal(r.model, 'm1')

    /* 接口层真把请求发出去了：response_format 带我们的 schema */
    assert.equal(seen.length, 1)
    const body = seen[0]!.body
    assert.equal(body.response_format.type, 'json_schema')
    assert.ok(body.response_format.json_schema.schema.properties.first, 'schema 里该有 first')
    assert.equal(body.response_format.json_schema.strict, true)
    const payload = JSON.parse(body.messages.at(-1).content)
    assert.deepEqual(Object.keys(payload).toSorted(), ['notToday', 'today', 'todo'])
  })

  test('服务端回不合格 JSON：接口层重试后仍失败 → failed（不是异常）', async () => {
    replyText = '我不会输出 JSON'
    const r = await assistMyDayFirst(deps(gateway(cfg(), SCOPE), [item('a')]), { day: DAY, domain: 'all' })
    assert.equal(r.ok, false)
    if (r.ok) return
    assert.equal(r.reason, 'failed')
    assert.ok(r.error && r.error.length > 0)
  })
})

describe('契约：assist.quadCheckup', () => {
  test('schema 被接口层接受；enum/null 联合类型校验通过', async () => {
    const items = [item('lo', { priority: 'normal' }), item('hi', { priority: 'high' })]
    replyText = JSON.stringify({
      suggestions: [
        { kind: 'up', id: 'lo', reason: '该标重要', date: null },
        { kind: 'down', id: 'hi', reason: '很久没动', date: null },
        { kind: 'plan', id: 'lo', reason: '排上', date: '2026-02-05' },
      ],
    })
    const r = await assistQuadCheckup(deps(gateway(cfg(), SCOPE), items), { day: DAY, domain: 'all' })
    assert.equal(r.ok, true)
    if (!r.ok) return
    assert.deepEqual(r.suggestions, [
      { kind: 'up', id: 'lo', reason: '该标重要' },
      { kind: 'down', id: 'hi', reason: '很久没动' },
      /* 同一 id 已有建议，后面的丢掉（程序校验，不靠模型自觉） */
    ])
    const body = seen[0]!.body
    assert.equal(body.response_format.json_schema.strict, true)
  })

  test('总开关关着：零请求', async () => {
    const c = cfg()
    c.enabled = false
    const r = await assistQuadCheckup(deps(gateway(c, SCOPE), [item('a')]), { day: DAY, domain: 'all' })
    assert.deepEqual(r, { ok: false, reason: 'not-configured' })
    assert.equal(seen.length, 0, '一个请求都不许发')
  })
})
