/* AI 接口层 · 两种格式的契约测试（P2 第 1 条 · 任务单 §3）
 *
 * 假服务是**真的 HTTP 服务器**（node:http），同时模拟：
 *   - OpenAI 兼容格式：POST {baseUrl}/chat/completions
 *   - Anthropic 格式：  POST {baseUrl}/v1/messages
 * 不 mock fetch——超时、断网、状态码、流式分片这些要走真实的网络栈才测得到。
 * **不调用任何真实厂商接口。**
 *
 * 假服务放在本文件里而不是单独的 helper：任务单限定只新建 core/test/ai-*.test.ts，
 * 而 `node --test core/test/*.test.ts` 会把任何 *.test.ts 都当测试文件跑。
 */

import { test, describe, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type Server, type IncomingHttpHeaders } from 'node:http'
import type { AddressInfo } from 'node:net'
import {
  complete, probe, DEFAULT_TIMEOUTS, PROBE_PNG_BASE64, PROBE_MAX_TOKENS, DEFAULT_MAX_TOKENS,
  type AiConfig, type AiDeps, type CompleteRequest, type JsonSchema,
} from '../src/ai/index.ts'

/* ─────────────── 假服务 ─────────────── */

interface Rec {
  method: string
  path: string
  headers: IncomingHttpHeaders
  body: any
}

type Reply =
  | { status?: number; json: unknown }
  | { status?: number; text: string }
  | { status?: number; sse: string[]; gapMs?: number; hangAfter?: boolean; destroyAfter?: boolean }
  | { hang: true }
  | { destroy: true }

interface FakeAi {
  base: string
  requests: Rec[]
  /** 设置本测试的应答规则；n 是第几个请求（从 1 数） */
  on(fn: (r: Rec, n: number) => Reply): void
  reset(): void
  close(): Promise<void>
}

const isOai = (r: Rec) => r.path.endsWith('/chat/completions')

function defaultReply(r: Rec): Reply {
  if (isOai(r)) return { json: oaiJson('pong') }
  return { json: antJson([{ type: 'text', text: 'pong' }]) }
}

async function startFakeAi(): Promise<FakeAi> {
  const requests: Rec[] = []
  let handler: (r: Rec, n: number) => Reply = defaultReply

  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', c => chunks.push(c as Buffer))
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8')
      let body: unknown = raw
      try { body = JSON.parse(raw) } catch { /* 留原文 */ }
      const rec: Rec = {
        method: req.method ?? '?',
        path: new URL(req.url ?? '/', 'http://x').pathname,
        headers: req.headers,
        body,
      }
      requests.push(rec)
      const reply = handler(rec, requests.length)

      if ('hang' in reply) return
      if ('destroy' in reply) { req.socket.destroy(); return }
      if ('sse' in reply) {
        res.writeHead(reply.status ?? 200, { 'content-type': 'text/event-stream; charset=utf-8' })
        const parts = [...reply.sse]
        const gap = reply.gapMs ?? 5
        const pump = () => {
          const p = parts.shift()
          if (p === undefined) {
            /* destroyAfter：分块传输没收尾就掐断连接，客户端读 body 会报错（异常断流） */
            if (reply.destroyAfter) req.socket.destroy()
            else if (!reply.hangAfter) res.end()
            return
          }
          res.write(p)
          setTimeout(pump, gap)
        }
        pump()
        return
      }
      if ('json' in reply) {
        res.writeHead(reply.status ?? 200, { 'content-type': 'application/json' })
        res.end(JSON.stringify(reply.json))
        return
      }
      res.writeHead(reply.status ?? 200, { 'content-type': 'text/plain' })
      res.end(reply.text)
    })
  })

  await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
  const { port } = server.address() as AddressInfo
  return {
    base: `http://127.0.0.1:${port}`,
    requests,
    on(fn) { handler = fn },
    reset() { requests.length = 0; handler = defaultReply },
    async close() {
      server.closeAllConnections()
      await new Promise<void>(r => server.close(() => r()))
    },
  }
}

/* ─────────────── 应答样本（形状按官方文档，链接见 core/src/ai/openai.ts、anthropic.ts） ─────────────── */

function oaiJson(content: string | null) {
  return {
    id: 'chatcmpl-1', object: 'chat.completion', created: 1, model: 'm',
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 },
  }
}

function oaiChunk(content: string) {
  return {
    id: 'chatcmpl-1', object: 'chat.completion.chunk', created: 1, model: 'm',
    choices: [{ index: 0, delta: { content }, finish_reason: null }],
  }
}

/** 最后一个分片故意从中间切开，验证跨读缓冲 */
function oaiSse(parts: string[]): string[] {
  const out = [
    `data: ${JSON.stringify({ ...oaiChunk(''), choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] })}\n\n`,
    ...parts.map(p => `data: ${JSON.stringify(oaiChunk(p))}\n\n`),
    `data: ${JSON.stringify({ ...oaiChunk(''), choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`,
    `data: ${JSON.stringify({ id: 'chatcmpl-1', object: 'chat.completion.chunk', choices: [], usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 } })}\n\n`,
    'data: [DONE]\n\n',
  ]
  const mid = out[1]!
  out.splice(1, 1, mid.slice(0, 9), mid.slice(9))
  return out
}

function antJson(content: unknown[], stop = 'end_turn') {
  return {
    id: 'msg_1', type: 'message', role: 'assistant', model: 'm', content,
    stop_reason: stop, stop_sequence: null,
    usage: { input_tokens: 11, output_tokens: 7 },
  }
}

const ev = (name: string, data: unknown) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`

function antSse(parts: string[]): string[] {
  const out = [
    ev('message_start', { type: 'message_start', message: { ...antJson([]), stop_reason: null, usage: { input_tokens: 11, output_tokens: 1 } } }),
    ev('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }),
    ev('ping', { type: 'ping' }),
    ...parts.map(p => ev('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: p } })),
    ev('content_block_stop', { type: 'content_block_stop', index: 0 }),
    ev('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 7 } }),
    ev('message_stop', { type: 'message_stop' }),
  ]
  const mid = out[3]!
  out.splice(3, 1, mid.slice(0, 20), mid.slice(20))
  return out
}

/* ─────────────── 配置 ─────────────── */

const KEY_O = 'sk-oai-SECRET-0123456789abcdef'
const KEY_A = 'sk-ant-SECRET-fedcba9876543210'

function baseConfig(base: string): AiConfig {
  return {
    enabled: true,
    providers: [
      { id: 'o', name: '兼容家', format: 'openai', baseUrl: `${base}/v1`, apiKey: KEY_O },
      { id: 'a', name: 'Claude', format: 'anthropic', baseUrl: base, apiKey: KEY_A },
    ],
    routes: {
      fast: { providerId: 'o', model: 'm-fast' },
      deep: { providerId: 'a', model: 'm-deep' },
      vision: { providerId: 'o', model: 'm-vis' },
    },
    capabilities: {},
  }
}

/** 三个用途都指向同一家的同一个模型 m1 */
function only(base: string, providerId: 'o' | 'a'): AiConfig {
  const c = baseConfig(base)
  const r = { providerId, model: 'm1' }
  c.routes = { fast: r, deep: r, vision: r }
  return c
}

const ask = (over: Partial<CompleteRequest> = {}): CompleteRequest => ({
  purpose: 'fast', system: 'sys', messages: [{ role: 'user', content: 'hi' }], ...over,
})

const TASK_SCHEMA: JsonSchema = {
  type: 'object',
  properties: { title: { type: 'string' }, kind: { enum: ['task', 'note'] } },
  required: ['title', 'kind'],
  additionalProperties: false,
}

const PNG = { mediaType: 'image/png' as const, data: 'AAA' }

/** 非本机地址；只用于“不发请求”的断言，真发出去也解析不到（.invalid 保留域名） */
const REMOTE = 'https://api.example.invalid/v1'

/* ─────────────── 测试 ─────────────── */

let fake: FakeAi
before(async () => { fake = await startFakeAi() })
after(async () => { await fake.close() })
beforeEach(() => fake.reset())

describe('OpenAI 兼容格式', () => {
  test('普通回答：地址、鉴权头、请求体、结果', async () => {
    fake.on(() => ({ json: oaiJson('你好') }))
    const r = await complete(only(fake.base, 'o'), ask())
    assert.equal(r.ok, true)
    if (!r.ok) return
    assert.equal(r.text, '你好')
    assert.equal(r.provider, '兼容家')
    assert.equal(r.providerId, 'o')
    assert.equal(r.model, 'm1')
    assert.deepEqual(r.usage, { inputTokens: 11, outputTokens: 7 })
    assert.ok(r.ms >= 0)

    assert.equal(fake.requests.length, 1)
    const q = fake.requests[0]!
    assert.equal(q.method, 'POST')
    assert.equal(q.path, '/v1/chat/completions')
    assert.equal(q.headers.authorization, `Bearer ${KEY_O}`)
    assert.match(String(q.headers['content-type']), /application\/json/)
    assert.equal(q.headers['x-api-key'], undefined)
    assert.equal(q.body.model, 'm1')
    assert.deepEqual(q.body.messages, [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'hi' },
    ])
    assert.equal(q.body.response_format, undefined)
    assert.equal(q.body.stream, undefined)
  })

  test('baseUrl 带结尾斜杠也拼对；自定义请求头会带上', async () => {
    const c = only(fake.base, 'o')
    c.providers[0]!.baseUrl = `${fake.base}/v1/`
    c.providers[0]!.headers = { 'HTTP-Referer': 'https://example.invalid' }
    await complete(c, ask())
    assert.equal(fake.requests[0]!.path, '/v1/chat/completions')
    assert.equal(fake.requests[0]!.headers['http-referer'], 'https://example.invalid')
  })

  test('没有 system 时不发 system 消息', async () => {
    await complete(only(fake.base, 'o'), ask({ system: undefined }))
    assert.deepEqual(fake.requests[0]!.body.messages, [{ role: 'user', content: 'hi' }])
  })

  test('固定结构：response_format 用 json_schema，结果解析成 json', async () => {
    fake.on(() => ({ json: oaiJson('{"title":"买菜","kind":"task"}') }))
    const r = await complete(only(fake.base, 'o'), ask({ schema: TASK_SCHEMA }))
    assert.equal(r.ok, true)
    if (!r.ok) return
    assert.deepEqual(r.json, { title: '买菜', kind: 'task' })
    const rf = fake.requests[0]!.body.response_format
    assert.equal(rf.type, 'json_schema')
    assert.equal(typeof rf.json_schema.name, 'string')
    assert.deepEqual(rf.json_schema.schema, TASK_SCHEMA)
    assert.equal(rf.json_schema.strict, true)
    assert.equal(fake.requests.length, 1)
  })

  test('schema 不满足 strict 的前提时 strict 为 false', async () => {
    fake.on(() => ({ json: oaiJson('{"title":"x"}') }))
    const loose: JsonSchema = { type: 'object', properties: { title: { type: 'string' } } }
    const r = await complete(only(fake.base, 'o'), ask({ schema: loose }))
    assert.equal(r.ok, true)
    assert.equal(fake.requests[0]!.body.response_format.json_schema.strict, false)
  })

  test('流式：onDelta 按顺序收到分片，拼接结果一致，usage 取最后一片', async () => {
    fake.on(() => ({ sse: oaiSse(['你', '好', '！']) }))
    const deltas: string[] = []
    const r = await complete(only(fake.base, 'o'), ask({ stream: true, onDelta: d => deltas.push(d) }))
    assert.equal(r.ok, true)
    if (!r.ok) return
    assert.deepEqual(deltas, ['你', '好', '！'])
    assert.equal(r.text, '你好！')
    assert.deepEqual(r.usage, { inputTokens: 11, outputTokens: 7 })
    const q = fake.requests[0]!
    assert.equal(q.body.stream, true)
    assert.deepEqual(q.body.stream_options, { include_usage: true })
  })

  test('要了流式但服务端回整段 JSON：照常成功，onDelta 收到一次全文', async () => {
    fake.on(() => ({ json: oaiJson('整段') }))
    const deltas: string[] = []
    const r = await complete(only(fake.base, 'o'), ask({ stream: true, onDelta: d => deltas.push(d) }))
    assert.equal(r.ok, true)
    assert.deepEqual(deltas, ['整段'])
  })

  test('看图：图片以 data URL 放进最后一条 user 消息', async () => {
    const c = only(fake.base, 'o')
    await complete(c, ask({ purpose: 'vision', messages: [{ role: 'user', content: '这是什么' }], images: [PNG] }))
    const msgs = fake.requests[0]!.body.messages
    assert.deepEqual(msgs.at(-1), {
      role: 'user',
      content: [
        { type: 'text', text: '这是什么' },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,AAA' } },
      ],
    })
  })

  test('固定结构原生返回不合格：带错误说明重试一次，合格即成功', async () => {
    fake.on((_r, n) => ({ json: oaiJson(n === 1 ? '{"title":1}' : '{"title":"a","kind":"note"}') }))
    const r = await complete(only(fake.base, 'o'), ask({ schema: TASK_SCHEMA }))
    assert.equal(r.ok, true)
    assert.equal(fake.requests.length, 2)
    assert.ok(fake.requests[1]!.body.response_format, '重试仍走原生结构')
    const last = fake.requests[1]!.body.messages.at(-1)
    assert.equal(last.role, 'user')
    assert.match(last.content, /title/)
  })
})

const reject400 = (r: Rec): Reply | null =>
  r.body.response_format ? { status: 400, json: { error: { message: 'response_format json_schema is not supported' } } } : null

const hasImage = (r: Rec) => JSON.stringify(r.body.messages).includes(PROBE_PNG_BASE64)

describe('OpenAI 兼容 · 不支持固定结构时降级为“提示词 + 校验”', () => {
  test('第一次不合格、重试后合格 → 成功', async () => {
    let prompts = 0
    fake.on(r => reject400(r) ?? (++prompts === 1
      ? { json: oaiJson('```json\n{"title": 1}\n```') }
      : { json: oaiJson('好的：{"title":"买菜","kind":"task"}') }))
    const r = await complete(only(fake.base, 'o'), ask({ schema: TASK_SCHEMA }))
    assert.equal(r.ok, true)
    if (!r.ok) return
    assert.deepEqual(r.json, { title: '买菜', kind: 'task' })
    assert.equal(fake.requests.length, 3)

    const p1 = fake.requests[1]!.body
    assert.equal(p1.response_format, undefined)
    assert.equal(p1.messages[0].role, 'system')
    assert.match(p1.messages[0].content, /^sys/)
    assert.match(p1.messages[0].content, /JSON/)
    assert.ok(p1.messages[0].content.includes('"required"'), '提示词里带 schema')

    const p2 = fake.requests[2]!.body.messages
    assert.equal(p2.at(-2).role, 'assistant')
    assert.equal(p2.at(-2).content, '```json\n{"title": 1}\n```')
    assert.equal(p2.at(-1).role, 'user')
    assert.match(p2.at(-1).content, /title/)
  })

  test('两次都不合格 → bad-json', async () => {
    fake.on(r => reject400(r) ?? { json: oaiJson('我不会输出 JSON') })
    const r = await complete(only(fake.base, 'o'), ask({ schema: TASK_SCHEMA }))
    assert.equal(r.ok, false)
    if (r.ok) return
    assert.equal(r.reason, 'bad-json')
    assert.equal(fake.requests.length, 3)
  })

  test('已探测为不支持固定结构：直接走提示词，不先试原生', async () => {
    fake.on(() => ({ json: oaiJson('{"title":"a","kind":"task"}') }))
    const c = only(fake.base, 'o')
    c.capabilities = { o: { m1: { ok: true, latencyMs: 10, structured: false, vision: true, stream: true, checkedAt: '2026-09-29T00:00:00.000Z' } } }
    const r = await complete(c, ask({ schema: TASK_SCHEMA }))
    assert.equal(r.ok, true)
    assert.equal(fake.requests.length, 1)
    assert.equal(fake.requests[0]!.body.response_format, undefined)
  })
})

describe('Anthropic 格式', () => {
  test('普通回答：地址、鉴权头、请求体、多个 text 块拼接', async () => {
    fake.on(() => ({ json: antJson([{ type: 'text', text: '你' }, { type: 'text', text: '好' }]) }))
    const r = await complete(only(fake.base, 'a'), ask())
    assert.equal(r.ok, true)
    if (!r.ok) return
    assert.equal(r.text, '你好')
    assert.equal(r.provider, 'Claude')
    assert.deepEqual(r.usage, { inputTokens: 11, outputTokens: 7 })

    const q = fake.requests[0]!
    assert.equal(q.method, 'POST')
    assert.equal(q.path, '/v1/messages')
    assert.equal(q.headers['x-api-key'], KEY_A)
    assert.equal(q.headers['anthropic-version'], '2023-06-01')
    assert.equal(q.headers.authorization, undefined)
    assert.match(String(q.headers['content-type']), /application\/json/)
    assert.equal(q.body.model, 'm1')
    assert.equal(q.body.system, 'sys')
    assert.ok(Number.isInteger(q.body.max_tokens) && q.body.max_tokens > 0)
    assert.deepEqual(q.body.messages, [{ role: 'user', content: 'hi' }])
    assert.equal(q.body.tools, undefined)
    assert.equal(q.body.stream, undefined)
  })

  test('没有 system 时不带 system 字段', async () => {
    await complete(only(fake.base, 'a'), ask({ system: undefined }))
    assert.equal('system' in fake.requests[0]!.body, false)
  })

  test('固定结构：强制调用工具，input_schema 就是 schema，取 tool_use.input', async () => {
    fake.on(r => ({ json: antJson([{ type: 'tool_use', id: 'toolu_1', name: r.body.tools?.[0]?.name, input: { title: '买菜', kind: 'task' } }], 'tool_use') }))
    const r = await complete(only(fake.base, 'a'), ask({ schema: TASK_SCHEMA }))
    assert.equal(r.ok, true)
    if (!r.ok) return
    assert.deepEqual(r.json, { title: '买菜', kind: 'task' })
    const b = fake.requests[0]!.body
    assert.equal(b.tools.length, 1)
    assert.deepEqual(b.tools[0].input_schema, TASK_SCHEMA)
    assert.deepEqual(b.tool_choice, { type: 'tool', name: b.tools[0].name })
  })

  test('根不是 object 的 schema 不能当工具入参：直接走提示词', async () => {
    fake.on(() => ({ json: antJson([{ type: 'text', text: '["a","b"]' }]) }))
    const arr: JsonSchema = { type: 'array', items: { type: 'string' } }
    const r = await complete(only(fake.base, 'a'), ask({ schema: arr }))
    assert.equal(r.ok, true)
    if (!r.ok) return
    assert.deepEqual(r.json, ['a', 'b'])
    assert.equal(fake.requests[0]!.body.tools, undefined)
    assert.match(fake.requests[0]!.body.system, /JSON/)
  })

  test('流式：事件解析、onDelta 顺序、usage 取 message_start + message_delta', async () => {
    fake.on(() => ({ sse: antSse(['Hel', 'lo', '！']) }))
    const deltas: string[] = []
    const r = await complete(only(fake.base, 'a'), ask({ stream: true, onDelta: d => deltas.push(d) }))
    assert.equal(r.ok, true)
    if (!r.ok) return
    assert.deepEqual(deltas, ['Hel', 'lo', '！'])
    assert.equal(r.text, 'Hello！')
    assert.deepEqual(r.usage, { inputTokens: 11, outputTokens: 7 })
    assert.equal(fake.requests[0]!.body.stream, true)
  })

  test('流式中途来 error 事件 → http 失败', async () => {
    fake.on(() => ({ sse: [
      ev('message_start', { type: 'message_start', message: { ...antJson([]), usage: { input_tokens: 1, output_tokens: 1 } } }),
      ev('error', { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }),
    ] }))
    const r = await complete(only(fake.base, 'a'), ask({ stream: true, onDelta: () => {} }))
    assert.equal(r.ok, false)
    if (r.ok) return
    assert.equal(r.reason, 'http')
    assert.match(r.message, /overloaded/i)
  })

  test('看图：base64 image 块放在文字前', async () => {
    await complete(only(fake.base, 'a'), ask({ purpose: 'vision', messages: [{ role: 'user', content: '这是什么' }], images: [PNG] }))
    assert.deepEqual(fake.requests[0]!.body.messages.at(-1), {
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAA' } },
        { type: 'text', text: '这是什么' },
      ],
    })
  })

  test('工具调用被拒（400）→ 降级提示词；第一次不合格、重试合格', async () => {
    let prompts = 0
    fake.on(r => r.body.tools
      ? { status: 400, json: { type: 'error', error: { type: 'invalid_request_error', message: 'tools not supported' } } }
      : { json: antJson([{ type: 'text', text: ++prompts === 1 ? '{"title":"a"}' : '```json\n{"title":"a","kind":"note"}\n```' }]) })
    const r = await complete(only(fake.base, 'a'), ask({ schema: TASK_SCHEMA }))
    assert.equal(r.ok, true)
    if (!r.ok) return
    assert.deepEqual(r.json, { title: 'a', kind: 'note' })
    assert.equal(fake.requests.length, 3)
    assert.match(fake.requests[1]!.body.system, /^sys/)
    const m = fake.requests[2]!.body.messages
    assert.deepEqual(m.at(-2), { role: 'assistant', content: '{"title":"a"}' })
    assert.match(m.at(-1).content, /kind/)
  })

  test('降级后两次都不合格 → bad-json', async () => {
    fake.on(r => r.body.tools
      ? { status: 400, json: { type: 'error', error: { type: 'invalid_request_error', message: 'no' } } }
      : { json: antJson([{ type: 'text', text: 'nope' }]) })
    const r = await complete(only(fake.base, 'a'), ask({ schema: TASK_SCHEMA }))
    assert.equal(r.ok, false)
    if (r.ok) return
    assert.equal(r.reason, 'bad-json')
    assert.equal(fake.requests.length, 3)
  })
})

describe('not-configured：一个请求都不发', () => {
  const cases: [string, (c: AiConfig) => void][] = [
    ['总开关关着', c => { c.enabled = false }],
    /* 假服务在 127.0.0.1 上，属于“本机免 key”；没 key 的情况要换成非本机地址才测得到 */
    ['非本机地址、没有 key', c => { c.providers[0]!.baseUrl = REMOTE; delete c.providers[0]!.apiKey }],
    ['非本机地址、key 是空白', c => { c.providers[0]!.baseUrl = REMOTE; c.providers[0]!.apiKey = '   ' }],
    ['形似本机的域名 localhost.example.com、没有 key', c => { c.providers[0]!.baseUrl = 'http://localhost.example.com/v1'; delete c.providers[0]!.apiKey }],
    ['127.0.0.2 不算本机、没有 key', c => { c.providers[0]!.baseUrl = 'http://127.0.0.2:11434/v1'; delete c.providers[0]!.apiKey }],
    ['Anthropic 格式、非本机、没有 key', c => { c.routes.fast = { providerId: 'a', model: 'm' }; c.providers[1]!.baseUrl = 'https://api.example.invalid'; delete c.providers[1]!.apiKey }],
    ['这个用途没选模型', c => { c.routes.fast = null }],
    ['路由指向不存在的服务商', c => { c.routes.fast = { providerId: 'ghost', model: 'm' } }],
    ['模型名为空', c => { c.routes.fast = { providerId: 'o', model: ' ' } }],
    ['地址为空', c => { c.providers[0]!.baseUrl = '' }],
  ]
  for (const [name, mutate] of cases) {
    test(name, async () => {
      const c = baseConfig(fake.base)
      mutate(c)
      let fetched = 0
      const r = await complete(c, ask(), { fetch: (...a) => { fetched++; return fetch(...a) } })
      assert.equal(r.ok, false)
      if (r.ok) return
      assert.equal(r.reason, 'not-configured')
      assert.equal(fetched, 0)
      assert.equal(fake.requests.length, 0)
    })
  }
})

describe('失败分类', () => {
  test('超时 → timeout（可覆盖默认值）', async () => {
    fake.on(() => ({ hang: true }))
    const t0 = Date.now()
    const r = await complete(only(fake.base, 'o'), ask({ timeoutMs: 150 }))
    assert.equal(r.ok, false)
    if (r.ok) return
    assert.equal(r.reason, 'timeout')
    assert.ok(Date.now() - t0 < 2000)
  })

  test('流式读到一半超时 → timeout', async () => {
    fake.on(() => ({ sse: [`data: ${JSON.stringify(oaiChunk('a'))}\n\n`], hangAfter: true }))
    const r = await complete(only(fake.base, 'o'), ask({ stream: true, onDelta: () => {}, timeoutMs: 200 }))
    assert.equal(r.ok, false)
    if (r.ok) return
    assert.equal(r.reason, 'timeout')
  })

  test('默认超时：fast 20 秒、deep 60 秒、vision 60 秒', () => {
    assert.deepEqual(DEFAULT_TIMEOUTS, { fast: 20_000, deep: 60_000, vision: 60_000 })
  })

  for (const status of [401, 500]) {
    for (const fmt of ['o', 'a'] as const) {
      test(`${fmt === 'o' ? 'OpenAI' : 'Anthropic'} ${status} → http，带状态码`, async () => {
        fake.on(() => ({ status, json: { error: { message: `boom ${status}` } } }))
        const r = await complete(only(fake.base, fmt), ask())
        assert.equal(r.ok, false)
        if (r.ok) return
        assert.equal(r.reason, 'http')
        assert.equal(r.status, status)
        assert.match(r.message, new RegExp(String(status)))
      })
    }
  }

  test('200 但响应体认不出 → http（带状态码 200）', async () => {
    fake.on(() => ({ text: '<html>gateway</html>' }))
    const r = await complete(only(fake.base, 'o'), ask())
    assert.equal(r.ok, false)
    if (r.ok) return
    assert.equal(r.reason, 'http')
    assert.equal(r.status, 200)
  })

  test('连接被掐断 → network', async () => {
    fake.on(() => ({ destroy: true }))
    const r = await complete(only(fake.base, 'a'), ask())
    assert.equal(r.ok, false)
    if (r.ok) return
    assert.equal(r.reason, 'network')
  })

  test('端口上没有服务 → network', async () => {
    const tmp = createServer()
    await new Promise<void>(r => tmp.listen(0, '127.0.0.1', r))
    const { port } = tmp.address() as AddressInfo
    await new Promise<void>(r => tmp.close(() => r()))
    const r = await complete(only(`http://127.0.0.1:${port}`, 'o'), ask())
    assert.equal(r.ok, false)
    if (r.ok) return
    assert.equal(r.reason, 'network')
  })

  test('signal 中途中止 → aborted', async () => {
    fake.on(() => ({ hang: true }))
    const ctrl = new AbortController()
    setTimeout(() => ctrl.abort(), 80)
    const r = await complete(only(fake.base, 'o'), ask({ signal: ctrl.signal, timeoutMs: 5000 }))
    assert.equal(r.ok, false)
    if (r.ok) return
    assert.equal(r.reason, 'aborted')
  })

  test('signal 已经中止 → aborted，不发请求', async () => {
    const ctrl = new AbortController()
    ctrl.abort()
    const r = await complete(only(fake.base, 'o'), ask({ signal: ctrl.signal }))
    assert.equal(r.ok, false)
    if (r.ok) return
    assert.equal(r.reason, 'aborted')
    assert.equal(fake.requests.length, 0)
  })

  test('onDelta 抛异常不让 complete 抛出', async () => {
    fake.on(() => ({ sse: oaiSse(['a', 'b']) }))
    const r = await complete(only(fake.base, 'o'), ask({ stream: true, onDelta: () => { throw new Error('ui') } }))
    assert.equal(typeof r.ok, 'boolean')
  })

  test('注入的 fetch 自己抛异常 → network，不抛出', async () => {
    const r = await complete(only(fake.base, 'o'), ask(), { fetch: async () => { throw new TypeError('fetch failed') } })
    assert.equal(r.ok, false)
    if (r.ok) return
    assert.equal(r.reason, 'network')
  })
})

describe('按用途路由', () => {
  test('fast / deep / vision 各自走自己的服务商和模型', async () => {
    const c = baseConfig(fake.base)
    const f = await complete(c, ask({ purpose: 'fast' }))
    const d = await complete(c, ask({ purpose: 'deep' }))
    const v = await complete(c, ask({ purpose: 'vision', images: [PNG] }))
    assert.deepEqual(fake.requests.map(q => [q.path, q.body.model]), [
      ['/v1/chat/completions', 'm-fast'],
      ['/v1/messages', 'm-deep'],
      ['/v1/chat/completions', 'm-vis'],
    ])
    assert.ok(f.ok && f.model === 'm-fast' && f.provider === '兼容家')
    assert.ok(d.ok && d.model === 'm-deep' && d.provider === 'Claude')
    assert.ok(v.ok && v.model === 'm-vis')
  })

  const noVision = { ok: true, latencyMs: 5, structured: true, vision: false, stream: true, checkedAt: '2026-09-29T00:00:00.000Z' }

  test('vision 用途选了已知不能看图的模型 → no-vision，不发请求', async () => {
    const c = baseConfig(fake.base)
    c.capabilities = { o: { 'm-vis': noVision } }
    const r = await complete(c, ask({ purpose: 'vision', images: [PNG] }))
    assert.equal(r.ok, false)
    if (r.ok) return
    assert.equal(r.reason, 'no-vision')
    assert.equal(fake.requests.length, 0)
  })

  test('别的用途带了图、模型不能看图 → no-vision', async () => {
    const c = baseConfig(fake.base)
    c.capabilities = { o: { 'm-fast': noVision } }
    const r = await complete(c, ask({ purpose: 'fast', images: [PNG] }))
    assert.equal(r.ok, false)
    if (r.ok) return
    assert.equal(r.reason, 'no-vision')
  })

  test('能力未探测过：照常发送，由服务端决定', async () => {
    const r = await complete(baseConfig(fake.base), ask({ purpose: 'vision', images: [PNG] }))
    assert.equal(r.ok, true)
    assert.equal(fake.requests.length, 1)
  })

  test('能力表只按“哪一家的哪个模型”生效，不串到同名模型', async () => {
    const c = baseConfig(fake.base)
    c.routes.vision = { providerId: 'a', model: 'm-vis' }
    c.capabilities = { o: { 'm-vis': noVision } }
    const r = await complete(c, ask({ purpose: 'vision', images: [PNG] }))
    assert.equal(r.ok, true)
  })
})

describe('probe 能力探测', () => {
  /** 一个“什么都会”的模型 */
  function capable(r: Rec): Reply {
    const b = r.body
    if (isOai(r)) {
      if (b.stream) return { sse: oaiSse(['O', 'K']) }
      if (b.response_format) return { json: oaiJson('{"ok":true}') }
      return { json: oaiJson('OK') }
    }
    if (b.stream) return { sse: antSse(['O', 'K']) }
    if (b.tools) return { json: antJson([{ type: 'tool_use', id: 't', name: b.tools[0].name, input: { ok: true } }], 'tool_use') }
    return { json: antJson([{ type: 'text', text: 'OK' }]) }
  }

  for (const fmt of ['o', 'a'] as const) {
    test(`${fmt === 'o' ? 'OpenAI' : 'Anthropic'}：四项都通过`, async () => {
      fake.on(capable)
      const cap = await probe(only(fake.base, fmt), { providerId: fmt, model: 'm1' })
      assert.equal(cap.ok, true)
      assert.equal(cap.structured, true)
      assert.equal(cap.vision, true)
      assert.equal(cap.stream, true)
      assert.equal(typeof cap.latencyMs, 'number')
      assert.equal(cap.error, undefined)
      assert.equal(fake.requests.length, 4)
      assert.ok(fake.requests.some(hasImage), '发了内置 PNG')
    })
  }

  test('PNG 是合法的 1×1 PNG', () => {
    const buf = Buffer.from(PROBE_PNG_BASE64, 'base64')
    assert.deepEqual([...buf.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    assert.equal(buf.readUInt32BE(16), 1)
    assert.equal(buf.readUInt32BE(20), 1)
  })

  test('固定结构、看图被拒：只这两项记 false，其余照样有结果', async () => {
    fake.on(r => {
      if (r.body.response_format) return { status: 400, json: { error: { message: 'no schema' } } }
      if (hasImage(r)) return { status: 400, json: { error: { message: 'no image' } } }
      return capable(r)
    })
    const cap = await probe(only(fake.base, 'o'), { providerId: 'o', model: 'm1' })
    assert.equal(cap.ok, true)
    assert.equal(cap.structured, false)
    assert.equal(cap.vision, false)
    assert.equal(cap.stream, true)
  })

  test('普通问答失败：ok 为 false、带错误说明，其余项照样探测', async () => {
    fake.on(r => (!r.body.stream && !r.body.tools && !hasImage(r))
      ? { status: 500, json: { error: { message: 'down' } } }
      : capable(r))
    const cap = await probe(only(fake.base, 'a'), { providerId: 'a', model: 'm1' })
    assert.equal(cap.ok, false)
    assert.match(cap.error ?? '', /500/)
    assert.equal(cap.structured, true)
    assert.equal(cap.vision, true)
    assert.equal(cap.stream, true)
  })

  test('服务端不按流式回（回整段 JSON）→ stream 记 false', async () => {
    fake.on(r => r.body.stream ? { json: oaiJson('OK') } : capable(r))
    const cap = await probe(only(fake.base, 'o'), { providerId: 'o', model: 'm1' })
    assert.equal(cap.ok, true)
    assert.equal(cap.stream, false)
  })

  test('结构化回了不合格的 JSON → structured 记 false（探测不降级）', async () => {
    fake.on(r => r.body.response_format ? { json: oaiJson('{"nope":1}') } : capable(r))
    const cap = await probe(only(fake.base, 'o'), { providerId: 'o', model: 'm1' })
    assert.equal(cap.structured, false)
    assert.equal(fake.requests.filter(q => q.body.response_format).length, 1)
  })

  test('总时长受超时控制：全部挂住时按时返回，四项都是 false', async () => {
    fake.on(() => ({ hang: true }))
    const t0 = Date.now()
    const cap = await probe(only(fake.base, 'o'), { providerId: 'o', model: 'm1' }, {}, { timeoutMs: 300 })
    const ms = Date.now() - t0
    assert.ok(ms < 1500, `用了 ${ms}ms`)
    assert.deepEqual([cap.ok, cap.structured, cap.vision, cap.stream], [false, false, false, false])
    assert.match(cap.error ?? '', /超时|timeout/i)
  })

  test('非本机地址没有 key：不发请求，ok 为 false', async () => {
    const c = only(fake.base, 'o')
    c.providers[0]!.baseUrl = REMOTE
    delete c.providers[0]!.apiKey
    let fetched = 0
    const cap = await probe(c, { providerId: 'o', model: 'm1' }, { fetch: (...a) => { fetched++; return fetch(...a) } })
    assert.equal(cap.ok, false)
    assert.equal(fetched, 0)
    assert.ok(cap.error)
  })

  test('探测不看总开关和路由：没开 AI 也能先测', async () => {
    fake.on(capable)
    const c = only(fake.base, 'o')
    c.enabled = false
    c.routes = { fast: null, deep: null, vision: null }
    const cap = await probe(c, { providerId: 'o', model: 'm1' })
    assert.equal(cap.ok, true)
  })

  test('checkedAt 用注入的时钟', async () => {
    fake.on(capable)
    const cap = await probe(only(fake.base, 'o'), { providerId: 'o', model: 'm1' }, { now: () => Date.parse('2026-09-29T08:00:00Z') })
    assert.equal(cap.checkedAt, '2026-09-29T08:00:00.000Z')
  })
})

describe('key 不出现在错误信息和日志里', () => {
  test('服务端把 key 原样回显在错误里：两种格式都打码', async () => {
    fake.on(r => ({ status: 401, json: { error: { message: `Incorrect API key provided: ${r.headers['x-api-key'] ?? r.headers.authorization}` } } }))
    const logs: string[] = []
    const deps: AiDeps = { log: l => logs.push(l) }
    for (const fmt of ['o', 'a'] as const) {
      const r = await complete(only(fake.base, fmt), ask(), deps)
      assert.equal(r.ok, false)
      if (r.ok) continue
      assert.equal(r.reason, 'http')
      assert.match(r.message, /Incorrect API key/, '错误说明保留')
      assert.ok(!JSON.stringify(r).includes('SECRET'), JSON.stringify(r))
    }
    assert.ok(logs.length > 0)
    for (const l of logs) assert.ok(!l.includes('SECRET'), l)
  })

  test('流式 error 事件里回显 key 也打码', async () => {
    fake.on(() => ({ sse: [ev('error', { type: 'error', error: { type: 'authentication_error', message: `bad key ${KEY_A}` } })] }))
    const r = await complete(only(fake.base, 'a'), ask({ stream: true }))
    assert.equal(r.ok, false)
    assert.ok(!JSON.stringify(r).includes('SECRET'))
  })

  test('底层异常信息里带 key 也打码', async () => {
    const logs: string[] = []
    const r = await complete(only(fake.base, 'o'), ask(), {
      log: l => logs.push(l),
      fetch: async () => { throw new Error(`proxy rejected Bearer ${KEY_O}`) },
    })
    assert.equal(r.ok, false)
    assert.ok(!JSON.stringify(r).includes('SECRET'))
    for (const l of logs) assert.ok(!l.includes('SECRET'), l)
  })

  test('成功、超时、降级、探测的日志都不含 key', async () => {
    const logs: string[] = []
    const deps: AiDeps = { log: l => logs.push(l) }
    await complete(only(fake.base, 'o'), ask(), deps)
    await complete(only(fake.base, 'a'), ask(), deps)
    fake.on(() => ({ hang: true }))
    await complete(only(fake.base, 'o'), ask({ timeoutMs: 50 }), deps)
    fake.on(r => r.body.response_format ? { status: 400, json: { error: { message: `no ${KEY_O}` } } } : { json: oaiJson('x') })
    await complete(only(fake.base, 'o'), ask({ schema: TASK_SCHEMA }), deps)
    fake.reset()
    await probe(only(fake.base, 'a'), { providerId: 'a', model: 'm1' }, deps)
    assert.ok(logs.length >= 5)
    for (const l of logs) {
      assert.ok(!l.includes(KEY_O) && !l.includes(KEY_A) && !l.includes('SECRET'), l)
    }
  })

  test('探测结果的 error 里不含 key', async () => {
    fake.on(r => ({ status: 401, json: { error: { message: `bad ${String(r.headers['x-api-key'])}` } } }))
    const cap = await probe(only(fake.base, 'a'), { providerId: 'a', model: 'm1' })
    assert.equal(cap.ok, false)
    assert.ok(!JSON.stringify(cap).includes('SECRET'))
  })
})

describe('返工 r1 · 本机地址免 key', () => {
  test('127.0.0.1、没有 key：照常发送，OpenAI 不带 Authorization', async () => {
    const c = only(fake.base, 'o')
    delete c.providers[0]!.apiKey
    const r = await complete(c, ask())
    assert.equal(r.ok, true)
    assert.equal(fake.requests.length, 1)
    assert.equal(fake.requests[0]!.headers.authorization, undefined)
  })

  test('127.0.0.1、key 是空白：照常发送，Anthropic 不带 x-api-key、仍带 anthropic-version', async () => {
    const c = only(fake.base, 'a')
    c.providers[1]!.apiKey = '  '
    const r = await complete(c, ask())
    assert.equal(r.ok, true)
    const h = fake.requests[0]!.headers
    assert.equal(h['x-api-key'], undefined)
    assert.equal(h.authorization, undefined)
    assert.equal(h['anthropic-version'], '2023-06-01')
  })

  test('本机地址填了 key：照样带鉴权头', async () => {
    const r = await complete(only(fake.base, 'o'), ask())
    assert.equal(r.ok, true)
    assert.equal(fake.requests[0]!.headers.authorization, `Bearer ${KEY_O}`)
  })

  for (const host of ['localhost', 'LOCALHOST', '[::1]']) {
    test(`${host}、没有 key：会发请求`, async () => {
      const c = only(fake.base, 'o')
      c.providers[0]!.baseUrl = `http://${host}:11434/v1`
      delete c.providers[0]!.apiKey
      const seen: { url: string; auth: string | null }[] = []
      const r = await complete(c, ask(), {
        fetch: async (input, init) => {
          seen.push({ url: String(input), auth: new Headers(init?.headers).get('authorization') })
          return new Response(JSON.stringify(oaiJson('本机')), { headers: { 'content-type': 'application/json' } })
        },
      })
      assert.equal(r.ok, true)
      assert.equal(seen.length, 1)
      assert.equal(seen[0]!.url.toLowerCase(), `http://${host.toLowerCase()}:11434/v1/chat/completions`)
      assert.equal(seen[0]!.auth, null)
    })
  }

  test('probe：本机地址没有 key 也能测', async () => {
    fake.on(r => r.body.stream ? { sse: oaiSse(['O', 'K']) } : r.body.response_format ? { json: oaiJson('{"ok":true}') } : { json: oaiJson('OK') })
    const c = only(fake.base, 'o')
    delete c.providers[0]!.apiKey
    const cap = await probe(c, { providerId: 'o', model: 'm1' })
    assert.equal(cap.ok, true)
    assert.equal(fake.requests.length, 4)
  })
})

describe('返工 r1 · maxTokens', () => {
  test('OpenAI：传了就发 max_tokens', async () => {
    await complete(only(fake.base, 'o'), ask({ maxTokens: 1000 }))
    assert.equal(fake.requests[0]!.body.max_tokens, 1000)
    assert.equal(fake.requests[0]!.body.max_completion_tokens, undefined)
  })

  test('OpenAI：不传就不发', async () => {
    await complete(only(fake.base, 'o'), ask())
    assert.equal('max_tokens' in fake.requests[0]!.body, false)
  })

  test('Anthropic：传了用传的，不传默认 4096', async () => {
    await complete(only(fake.base, 'a'), ask({ maxTokens: 1000 }))
    await complete(only(fake.base, 'a'), ask())
    assert.equal(fake.requests[0]!.body.max_tokens, 1000)
    assert.equal(fake.requests[1]!.body.max_tokens, 4096)
    assert.equal(DEFAULT_MAX_TOKENS, 4096)
  })

  test('非正整数忽略：Anthropic 回到 4096，OpenAI 不发', async () => {
    for (const bad of [0, -5, 1.5, Number.NaN]) {
      fake.reset()
      await complete(only(fake.base, 'a'), ask({ maxTokens: bad }))
      await complete(only(fake.base, 'o'), ask({ maxTokens: bad }))
      assert.equal(fake.requests[0]!.body.max_tokens, 4096, String(bad))
      assert.equal('max_tokens' in fake.requests[1]!.body, false, String(bad))
    }
  })

  test('结构化请求（含降级和重试）每一次都带上 maxTokens', async () => {
    let n = 0
    fake.on(r => r.body.response_format
      ? { status: 400, json: { error: { message: 'no' } } }
      : { json: oaiJson(++n === 1 ? 'bad' : '{"title":"a","kind":"task"}') })
    const r = await complete(only(fake.base, 'o'), ask({ schema: TASK_SCHEMA, maxTokens: 777 }))
    assert.equal(r.ok, true)
    assert.equal(fake.requests.length, 3)
    for (const q of fake.requests) assert.equal(q.body.max_tokens, 777)
  })

  test('probe：Anthropic 每项都用 256，OpenAI 不发 max_tokens', async () => {
    fake.on(r => {
      const b = r.body
      if (isOai(r)) return b.stream ? { sse: oaiSse(['O']) } : { json: oaiJson(b.response_format ? '{"ok":true}' : 'OK') }
      if (b.stream) return { sse: antSse(['O']) }
      if (b.tools) return { json: antJson([{ type: 'tool_use', id: 't', name: b.tools[0].name, input: { ok: true } }], 'tool_use') }
      return { json: antJson([{ type: 'text', text: 'OK' }]) }
    })
    await probe(only(fake.base, 'a'), { providerId: 'a', model: 'm1' })
    assert.equal(fake.requests.length, 4)
    for (const q of fake.requests) assert.equal(q.body.max_tokens, PROBE_MAX_TOKENS)
    assert.equal(PROBE_MAX_TOKENS, 256)
    fake.requests.length = 0
    await probe(only(fake.base, 'o'), { providerId: 'o', model: 'm1' })
    assert.equal(fake.requests.length, 4)
    for (const q of fake.requests) assert.equal('max_tokens' in q.body, false)
  })
})

/* ─────────────── 返工 r2：终验 D1～D3 的复现（设计\P2-AI接口层-终验.md §2） ─────────────── */

/** 终验报告里的虚构 key，足够长，截断后仍留得下可辨认的片段 */
const K = 'SYNTHETIC_KEY_0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmno'

/** 文本里有没有 K 的任意连续片段（长度 ≥ 6） */
function leaksK(text: string): string | null {
  for (let len = K.length; len >= 6; len--) {
    for (let i = 0; i + len <= K.length; i++) {
      const frag = K.slice(i, i + len)
      if (text.includes(frag)) return frag
    }
  }
  return null
}

/** 两家都用 K 作 key 的配置 */
function withK(base: string, providerId: 'o' | 'a'): AiConfig {
  const c = only(base, providerId)
  for (const p of c.providers) p.apiKey = K
  return c
}

const FMTS = [['OpenAI', 'o'], ['Anthropic', 'a']] as const

describe('返工 r2 · D1 截断不能留下 key 片段', () => {
  for (const [label, fmt] of FMTS) {
    test(`${label}：长 HTTP 错误（270 个 x + key）`, async () => {
      fake.on(() => ({ status: 503, json: { error: { message: 'x'.repeat(270) + K } } }))
      const logs: string[] = []
      const r = await complete(withK(fake.base, fmt), ask(), { log: l => logs.push(l) })
      assert.equal(r.ok, false)
      if (r.ok) return
      assert.equal(r.reason, 'http')
      assert.equal(r.status, 503)
      assert.equal(leaksK(JSON.stringify(r)), null, JSON.stringify(r))
      assert.ok(logs.length > 0)
      for (const l of logs) assert.equal(leaksK(l), null, l)
    })

    test(`${label}：认不出的 HTTP 200 响应（60 个 x + key）`, async () => {
      fake.on(() => ({ text: 'x'.repeat(60) + K }))
      const logs: string[] = []
      const r = await complete(withK(fake.base, fmt), ask(), { log: l => logs.push(l) })
      assert.equal(r.ok, false)
      if (r.ok) return
      assert.equal(r.reason, 'http')
      assert.equal(r.status, 200)
      assert.equal(leaksK(JSON.stringify(r)), null, JSON.stringify(r))
      for (const l of logs) assert.equal(leaksK(l), null, l)
    })

    test(`${label}：schema 校验错误里带着 key，两次都不合格 → bad-json 不含片段`, async () => {
      const schema: JsonSchema = {
        type: 'object', properties: { secret: { enum: ['allowed'] } }, required: ['secret'],
      }
      const out = JSON.stringify({ secret: K })
      fake.on(r => isOai(r) ? { json: oaiJson(out) } : { json: antJson([{ type: 'text', text: out }]) })
      const c = withK(fake.base, fmt)
      c.capabilities = { [fmt]: { m1: { ok: true, latencyMs: 1, structured: false, vision: true, stream: true, checkedAt: '2026-09-29T00:00:00.000Z' } } }
      const logs: string[] = []
      const r = await complete(c, ask({ schema }), { log: l => logs.push(l) })
      assert.equal(r.ok, false)
      if (r.ok) return
      assert.equal(r.reason, 'bad-json')
      assert.equal(fake.requests.length, 2)
      assert.equal(leaksK(JSON.stringify(r)), null, JSON.stringify(r))
      for (const l of logs) assert.equal(leaksK(l), null, l)
      /* 回喂给模型的错误说明同样走出口函数 */
      const feedback = fake.requests[1]!.body.messages.at(-1).content as string
      assert.equal(leaksK(feedback), null, feedback)
    })

    test(`${label}：打码后仍保留可读的错误说明`, async () => {
      fake.on(() => ({ status: 401, json: { error: { type: 'authentication_error', message: `invalid x-api-key ${K}` } } }))
      const r = await complete(withK(fake.base, fmt), ask())
      assert.equal(r.ok, false)
      if (r.ok) return
      assert.match(r.message, /401/)
      assert.match(r.message, /invalid/)
      assert.match(r.message, /\*\*\*/)
    })
  }

  test('probe 的 error 与日志：长错误也不留片段', async () => {
    fake.on(() => ({ status: 500, json: { error: { message: 'y'.repeat(290) + K } } }))
    const logs: string[] = []
    const cap = await probe(withK(fake.base, 'a'), { providerId: 'a', model: 'm1' }, { log: l => logs.push(l) })
    assert.equal(cap.ok, false)
    assert.equal(leaksK(JSON.stringify(cap)), null, JSON.stringify(cap))
    for (const l of logs) assert.equal(leaksK(l), null, l)
  })
})

describe('返工 r2 · D2 流式必须收到结束事件才算成功', () => {
  /** 只有合法的一片文字，然后正常 res.end()，没有结束标记 */
  function truncated(fmt: 'o' | 'a'): string[] {
    if (fmt === 'o') return [`data: ${JSON.stringify(oaiChunk('partial'))}\n\n`]
    return [
      ev('message_start', { type: 'message_start', message: { ...antJson([]), stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } }),
      ev('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }),
      ev('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'partial' } }),
    ]
  }

  for (const [label, fmt] of FMTS) {
    test(`${label}：没收到结束事件就 EOF → network，日志不写“完成”`, async () => {
      fake.on(() => ({ sse: truncated(fmt) }))
      const deltas: string[] = []
      const logs: string[] = []
      const r = await complete(only(fake.base, fmt), ask({ stream: true, onDelta: d => deltas.push(d) }), { log: l => logs.push(l) })
      assert.equal(r.ok, false)
      if (r.ok) return
      assert.equal(r.reason, 'network')
      assert.deepEqual(deltas, ['partial'], '已发出的分片照发，但不代表成功')
      assert.ok(!logs.some(l => l.includes('完成')), logs.join('\n'))
    })

    test(`${label}：只有 data: not JSON → http（格式坏）`, async () => {
      fake.on(() => ({ sse: ['data: not JSON\n\n'] }))
      const r = await complete(only(fake.base, fmt), ask({ stream: true, onDelta: () => {} }))
      assert.equal(r.ok, false)
      if (r.ok) return
      assert.equal(r.reason, 'http')
      assert.equal(r.status, 200)
    })

    test(`${label}：合法事件之后夹一条坏数据，即使后面有结束事件也失败`, async () => {
      const good = fmt === 'o' ? oaiSse(['a']) : antSse(['a'])
      fake.on(() => ({ sse: [good[0]!, 'data: {oops\n\n', ...good.slice(1)] }))
      const r = await complete(only(fake.base, fmt), ask({ stream: true, onDelta: () => {} }))
      assert.equal(r.ok, false)
      if (r.ok) return
      assert.equal(r.reason, 'http')
    })

    test(`${label}：空的 event-stream（一个事件都没有）→ network`, async () => {
      fake.on(() => ({ sse: [] }))
      const r = await complete(only(fake.base, fmt), ask({ stream: true, onDelta: () => {} }))
      assert.equal(r.ok, false)
      if (r.ok) return
      assert.equal(r.reason, 'network')
    })

    test(`${label}：probe 的流式项遇到提前结束 → stream=false，其余项不受影响`, async () => {
      fake.on(r => {
        const b = r.body
        if (b.stream) return { sse: truncated(fmt) }
        if (isOai(r)) return { json: oaiJson(b.response_format ? '{"ok":true}' : 'OK') }
        if (b.tools) return { json: antJson([{ type: 'tool_use', id: 't', name: b.tools[0].name, input: { ok: true } }], 'tool_use') }
        return { json: antJson([{ type: 'text', text: 'OK' }]) }
      })
      const cap = await probe(only(fake.base, fmt), { providerId: fmt, model: 'm1' })
      assert.equal(cap.stream, false)
      assert.equal(cap.ok, true)
      assert.equal(cap.structured, true)
      assert.equal(cap.vision, true)
    })
  }

  /** 带 finish_reason 的完整分片序列，但**没有** data: [DONE] */
  function finishedNoDone(): string[] {
    return oaiSse(['a', 'b']).filter(x => x !== 'data: [DONE]\n\n')
  }

  test('OpenAI（r2 放宽）：收到非空 finish_reason、之后连接正常关闭，没有 [DONE] 也算成功', async () => {
    const parts = finishedNoDone()
    assert.ok(!parts.some(x => x.includes('[DONE]')))
    assert.ok(parts.some(x => x.includes('"finish_reason":"stop"')))
    fake.on(() => ({ sse: parts }))
    const deltas: string[] = []
    const r = await complete(only(fake.base, 'o'), ask({ stream: true, onDelta: d => deltas.push(d) }))
    assert.equal(r.ok, true)
    if (!r.ok) return
    assert.equal(r.text, 'ab')
    assert.deepEqual(deltas, ['a', 'b'])
    assert.deepEqual(r.usage, { inputTokens: 11, outputTokens: 7 }, 'finish_reason 之后的 usage 分片照收')
  })

  test('OpenAI（r2 放宽）：有 finish_reason，但之后连接异常断开 → network', async () => {
    fake.on(() => ({ sse: finishedNoDone(), destroyAfter: true }))
    const r = await complete(only(fake.base, 'o'), ask({ stream: true, onDelta: () => {} }))
    assert.equal(r.ok, false)
    if (r.ok) return
    assert.equal(r.reason, 'network')
  })

  test('OpenAI（r2 放宽）：有 finish_reason，之后来了坏数据 → http', async () => {
    fake.on(() => ({ sse: [...finishedNoDone(), 'data: {oops\n\n'] }))
    const r = await complete(only(fake.base, 'o'), ask({ stream: true, onDelta: () => {} }))
    assert.equal(r.ok, false)
    if (r.ok) return
    assert.equal(r.reason, 'http')
  })

  test('OpenAI（r2 放宽）：finish_reason 为 null 的分片不算结束信号', async () => {
    fake.on(() => ({ sse: [`data: ${JSON.stringify(oaiChunk('a'))}\n\n`, `data: ${JSON.stringify(oaiChunk('b'))}\n\n`] }))
    const r = await complete(only(fake.base, 'o'), ask({ stream: true, onDelta: () => {} }))
    assert.equal(r.ok, false)
    if (r.ok) return
    assert.equal(r.reason, 'network')
  })

  test('Anthropic 不放宽：有 stop_reason 的 message_delta 但没有 message_stop → network', async () => {
    fake.on(() => ({ sse: antSse(['a']).filter(x => !x.startsWith('event: message_stop')) }))
    const r = await complete(only(fake.base, 'a'), ask({ stream: true, onDelta: () => {} }))
    assert.equal(r.ok, false)
    if (r.ok) return
    assert.equal(r.reason, 'network')
  })

  test('OpenAI：未知字段的合法 JSON 分片照常容忍', async () => {
    const good = oaiSse(['a', 'b'])
    fake.on(() => ({ sse: [good[0]!, `data: ${JSON.stringify({ object: 'keepalive' })}\n\n`, ': comment\n\n', ...good.slice(1)] }))
    const r = await complete(only(fake.base, 'o'), ask({ stream: true, onDelta: () => {} }))
    assert.equal(r.ok, true)
    if (r.ok) assert.equal(r.text, 'ab')
  })

  test('Anthropic：未知事件类型照常容忍', async () => {
    const good = antSse(['a', 'b'])
    fake.on(() => ({ sse: [good[0]!, ev('future_event', { type: 'future_event', x: 1 }), ...good.slice(1)] }))
    const r = await complete(only(fake.base, 'a'), ask({ stream: true, onDelta: () => {} }))
    assert.equal(r.ok, true)
    if (r.ok) assert.equal(r.text, 'ab')
  })
})

describe('返工 r2 · D3 enum 里的对象按深比较', () => {
  for (const [label, fmt] of FMTS) {
    test(`${label}：模型回的对象字段顺序不同，首轮就合格`, async () => {
      const schema: JsonSchema = {
        type: 'object', properties: { v: { enum: [{ a: 1, b: 2 }] } }, required: ['v'],
      }
      const out = '{"v":{"b":2,"a":1}}'
      fake.on(r => isOai(r) ? { json: oaiJson(out) } : { json: antJson([{ type: 'text', text: out }]) })
      const c = only(fake.base, fmt)
      c.capabilities = { [fmt]: { m1: { ok: true, latencyMs: 1, structured: false, vision: true, stream: true, checkedAt: '2026-09-29T00:00:00.000Z' } } }
      const r = await complete(c, ask({ schema }))
      assert.equal(r.ok, true)
      if (r.ok) assert.deepEqual(r.json, { v: { a: 1, b: 2 } })
      assert.equal(fake.requests.length, 1, '不能消耗重试')
    })
  }
})

/* ─────────────── 返工 r3：终验 §8.3 · SSE 末尾未被空行结束的事件不得派发 ─────────────── */

describe('返工 r3 · 未成帧的尾部不算结束信号', () => {
  const OAI_PARTIAL = `data: ${JSON.stringify(oaiChunk('partial'))}\n\n`
  const ANT_PARTIAL = [
    ev('message_start', { type: 'message_start', message: { ...antJson([]), stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } }),
    ev('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }),
    ev('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'partial' } }),
  ]
  /* 三种尾部：末尾刻意没有换行 / 空行（终验 §8.3 最小复现原样） */
  const OAI_DONE_TAIL = 'data: [DONE]'
  const ANT_STOP_TAIL = 'event: message_stop\ndata: {"type":"message_stop"}'
  const OAI_FINISH_TAIL = 'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}'

  async function expectNetwork(fmt: 'o' | 'a', sse: string[]) {
    fake.on(() => ({ sse }))
    const logs: string[] = []
    const r = await complete(only(fake.base, fmt), ask({ stream: true, onDelta: () => {} }), { log: l => logs.push(l) })
    assert.equal(r.ok, false, JSON.stringify(r))
    if (r.ok) return
    assert.equal(r.reason, 'network')
    assert.ok(!logs.some(l => l.includes('完成')), logs.join('\n'))
  }

  test('OpenAI：尾部 data: [DONE] 没有空行 → 失败', async () => {
    await expectNetwork('o', [OAI_PARTIAL, OAI_DONE_TAIL])
  })

  test('Anthropic：尾部 message_stop 没有空行 → 失败', async () => {
    await expectNetwork('a', [...ANT_PARTIAL, ANT_STOP_TAIL])
  })

  test('OpenAI：唯一的非空 finish_reason 在未成帧的尾部 → 失败', async () => {
    await expectNetwork('o', [OAI_PARTIAL, OAI_FINISH_TAIL])
  })

  test('OpenAI：尾部 [DONE] 只有一个换行、没有空行 → 仍算未成帧', async () => {
    await expectNetwork('o', [OAI_PARTIAL, OAI_DONE_TAIL + '\n'])
  })

  /** probe：只有流式项用带未成帧尾部的响应，其余三项正常 */
  function probeHandler(fmt: 'o' | 'a') {
    return (r: Rec): Reply => {
      const b = r.body
      if (b.stream) return { sse: fmt === 'o' ? [OAI_PARTIAL, OAI_DONE_TAIL] : [...ANT_PARTIAL, ANT_STOP_TAIL] }
      if (isOai(r)) return { json: oaiJson(b.response_format ? '{"ok":true}' : 'OK') }
      if (b.tools) return { json: antJson([{ type: 'tool_use', id: 't', name: b.tools[0].name, input: { ok: true } }], 'tool_use') }
      return { json: antJson([{ type: 'text', text: 'OK' }]) }
    }
  }

  for (const [label, fmt] of FMTS) {
    test(`${label}：probe 流式项遇到未成帧的结束尾部 → stream=false，其余三项照常`, async () => {
      fake.on(probeHandler(fmt))
      const cap = await probe(only(fake.base, fmt), { providerId: fmt, model: 'm1' })
      assert.equal(cap.stream, false)
      assert.deepEqual([cap.ok, cap.structured, cap.vision], [true, true, true])
    })
  }

  test('对照：同样的尾部补上空行就成功（三类）', async () => {
    for (const [fmt, sse] of [
      ['o', [OAI_PARTIAL, OAI_DONE_TAIL + '\n\n']],
      ['a', [...ANT_PARTIAL, ANT_STOP_TAIL + '\n\n']],
      ['o', [OAI_PARTIAL, OAI_FINISH_TAIL + '\n\n']],
    ] as const) {
      fake.reset()
      fake.on(() => ({ sse: [...sse] }))
      const r = await complete(only(fake.base, fmt), ask({ stream: true, onDelta: () => {} }))
      assert.equal(r.ok, true, `${fmt} ${JSON.stringify(r)}`)
      if (r.ok) assert.equal(r.text, 'partial')
    }
  })

  test('对照：\r\n 结尾的空行同样算成帧', async () => {
    fake.on(() => ({ sse: [OAI_PARTIAL.replace(/\n/g, '\r\n'), 'data: [DONE]\r\n\r\n'] }))
    const r = await complete(only(fake.base, 'o'), ask({ stream: true, onDelta: () => {} }))
    assert.equal(r.ok, true)
  })
})

describe('依赖注入', () => {
  test('请求走注入的 fetch', async () => {
    const seen: string[] = []
    const r = await complete(only(fake.base, 'o'), ask(), {
      fetch: (input, init) => { seen.push(String(input)); return fetch(input, init) },
    })
    assert.equal(r.ok, true)
    assert.deepEqual(seen, [`${fake.base}/v1/chat/completions`])
  })
})
