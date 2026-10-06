/* AI 设置存取 + 门面（P2 线 A）
 *
 * 真内存库、桩 safeStorage（可控「可用/解得开」）、本地假 HTTP 服务。
 * **不调任何真实 AI 厂商**——fake 起在 127.0.0.1。
 * 守的是任务单 §1/§2：key 加密落库、视图无明文、解不开的区分、
 * 删家连 key 删、门面「不可用时不发请求」。
 */

import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest'
import { createServer, type Server } from 'node:http'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { openDb, type Db } from '@core/db.ts'
import { ItemService } from '@core/service/items.ts'
import { FilterService } from '@core/service/filters.ts'
import { TemplateService } from '@core/service/templates.ts'
import { Rpc } from '@core/rpc.ts'
import { listenOnFetchSafePort } from '../../core/test/safe-listen.ts'
import {
  applyConfigure, buildAiConfig, createAiFacade, loadAiSettings, toView,
} from '../src/ai-settings.ts'

/* safeStorage 桩。enc: 前缀假装密文，corrupt 时解不开。 */
const h = vi.hoisted(() => ({ available: true, corrupt: false }))
vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => h.available,
    encryptString: (s: string) => Buffer.from(`enc:${s}`, 'utf8'),
    decryptString: (b: Buffer) => {
      const s = b.toString('utf8')
      if (h.corrupt || !s.startsWith('enc:')) throw new Error('解不开')
      return s.slice(4)
    },
  },
}))

const SCHEMA = readFileSync(join(__dirname, '../../core/schema/001-init.sql'), 'utf8')

let db: Db
beforeEach(() => {
  h.available = true
  h.corrupt = false
  db = openDb(':memory:')
  db.exec(SCHEMA)
})
afterEach(() => { db.close() })

const addOai = (over: Record<string, unknown> = {}) =>
  ({ presetId: null, name: '假服务', format: 'openai', baseUrl: 'http://127.0.0.1:1/v1', models: ['m1'], ...over })

/* ── 存取往返 ─────────────────────────────────────────────── */

describe('设置存取', () => {
  test('往返：写进去的字段读回来一致', () => {
    applyConfigure(db, {
      enabled: true,
      addProvider: { presetId: 'deepseek', models: ['deepseek-flash', 'deepseek-v4-pro'], key: 'sk-secret-1234' },
      content: { note: false },
    })
    const s = loadAiSettings(db)
    expect(s.enabled).toBe(true)
    expect(s.providers).toHaveLength(1)
    const p = s.providers[0]!
    expect(p.presetId).toBe('deepseek')
    expect(p.name).toBe('DeepSeek')          // 预设名兜底
    expect(p.format).toBe('openai')
    expect(p.baseUrl).toBe('https://api.deepseek.com')
    expect(p.models).toEqual(['deepseek-flash', 'deepseek-v4-pro'])
    expect(s.content).toEqual({ title: true, steps: true, note: false, timeline: true })
    /* meta JSON 里不许出现 key */
    const row = db.get<{ v: string }>('SELECT v FROM meta WHERE k = ?', 'ai_settings')!
    expect(row.v).not.toContain('sk-secret')
    expect(row.v).not.toContain('1234')
  })

  test('坏掉的存档不崩启动，按默认值走', () => {
    db.run("INSERT INTO meta (k, v) VALUES ('ai_settings', '{not json')")
    const s = loadAiSettings(db)
    expect(s.enabled).toBe(false)
    expect(s.providers).toEqual([])
    db.run("UPDATE meta SET v = ? WHERE k = 'ai_settings'", JSON.stringify({
      enabled: true, providers: [{ id: 'x' }, { id: 'ok', name: 'n', format: 'openai', baseUrl: 'b', models: [1, 'm'] }],
      routes: { fast: { providerId: 'ok', model: 'm' }, weird: 1 }, content: { title: false, photos: true },
    }))
    const s2 = loadAiSettings(db)
    expect(s2.providers).toHaveLength(1)
    expect(s2.providers[0]!.models).toEqual(['m'])
    expect(s2.routes.fast).toEqual({ providerId: 'ok', model: 'm' })
    expect(s2.content.title).toBe(false)
  })

  test('只有添加第一家时才自动填三个用途的路由', () => {
    applyConfigure(db, { addProvider: addOai() })
    let s = loadAiSettings(db)
    const first = s.providers[0]!.id
    for (const purpose of ['fast', 'deep', 'vision'] as const) {
      expect(s.routes[purpose]).toEqual({ providerId: first, model: 'm1' })
    }
    /* I-3：拆三次 patch——先把 fast 清空，**再**加第二家。
     * 「每次添加都填空路由」的被否方案也想过这条：那时 fast 会被重新填上。 */
    applyConfigure(db, { routes: { fast: null } })
    applyConfigure(db, {
      addProvider: { presetId: null, name: '第二家', format: 'openai', baseUrl: 'http://127.0.0.1:2/v1', models: ['n1'] },
    })
    s = loadAiSettings(db)
    const second = s.providers.find(p => p.name === '第二家')!
    expect(s.routes.fast).toBeNull()
    expect(s.routes.deep).toEqual({ providerId: first, model: 'm1' })
    expect(s.routes.vision).toEqual({ providerId: first, model: 'm1' })
    expect(second.models).toEqual(['n1'])
  })

  test('路由校验：服务商不存在 / 模型不在列表里 → BAD_FIELD', () => {
    applyConfigure(db, { addProvider: addOai() })
    expect(() => applyConfigure(db, { routes: { fast: { providerId: 'ghost', model: 'm1' } } }))
      .toThrowError(expect.objectContaining({ code: 'BAD_FIELD' }))
    expect(() => applyConfigure(db, { routes: { fast: { providerId: loadAiSettings(db).providers[0]!.id, model: '不在' } } }))
      .toThrowError(expect.objectContaining({ code: 'BAD_FIELD' }))
    expect(() => applyConfigure(db, { addProvider: { presetId: '不认识的预设' } }))
      .toThrowError(expect.objectContaining({ code: 'BAD_FIELD' }))
  })
})

/* ── key 的加解密 ─────────────────────────────────────────── */

describe('key 的加密存储', () => {
  const setupProvider = () => {
    applyConfigure(db, { addProvider: addOai() })
    return loadAiSettings(db).providers[0]!.id
  }

  test('key 加密落库，密文不是明文', () => {
    const id = setupProvider()
    applyConfigure(db, { setKey: { id, value: 'sk-secret-1234' } })
    const row = db.get<{ v: string }>(`SELECT v FROM meta WHERE k = 'ai_key_enc:${id}'`)!
    expect(row).toBeTruthy()
    expect(row.v).not.toContain('sk-secret')
    expect(row.v).toBe(Buffer.from('enc:sk-secret-1234').toString('base64'))
    expect(buildAiConfig(db).providers[0]!.apiKey).toBe('sk-secret-1234')
  })

  test('视图永不带明文：只有 hasKey 和末 4 位', () => {
    const id = setupProvider()
    applyConfigure(db, { setKey: { id, value: 'sk-secret-1234' } })
    const view = toView(db)
    const pv = view.providers[0]!
    expect(pv.hasKey).toBe(true)
    expect(pv.keyTail).toBe('1234')
    expect(pv.keyUndecryptable).toBe(false)
    expect(JSON.stringify(view)).not.toContain('sk-secret')
  })

  test('短 key（≤4 位）不回尾，免得整把漏出去', () => {
    const id = setupProvider()
    applyConfigure(db, { setKey: { id, value: 'abc' } })
    const pv = toView(db).providers[0]!
    expect(pv.hasKey).toBe(true)
    expect(pv.keyTail).toBeNull()
    expect(JSON.stringify(toView(db))).not.toContain('abc')
  })

  test('加密不可用时不存 key，视图标明', () => {
    const id = setupProvider()
    h.available = false
    applyConfigure(db, { setKey: { id, value: 'sk-secret-1234' } })
    expect(db.get(`SELECT v FROM meta WHERE k = 'ai_key_enc:${id}'`)).toBeUndefined()
    const view = toView(db)
    expect(view.encryptionAvailable).toBe(false)
    expect(view.providers[0]!.hasKey).toBe(false)
  })

  test('密文解不开：hasKey=false 且带 keyUndecryptable 标记，和「没填过」分开', () => {
    const id = setupProvider()
    applyConfigure(db, { setKey: { id, value: 'sk-secret-1234' } })
    h.corrupt = true
    const pv = toView(db).providers[0]!
    expect(pv.hasKey).toBe(false)
    expect(pv.keyUndecryptable).toBe(true)
    /* 对比：从没填过 key 的家，两个都是 false */
    applyConfigure(db, { addProvider: { presetId: null, name: '别家', format: 'openai', baseUrl: 'x', models: [] } })
    const other = toView(db).providers.find(p => p.name === '别家')!
    expect(other.hasKey).toBe(false)
    expect(other.keyUndecryptable).toBe(false)
  })

  test('清空 key：密文行删掉', () => {
    const id = setupProvider()
    applyConfigure(db, { setKey: { id, value: 'sk-secret-1234' } })
    applyConfigure(db, { setKey: { id, value: '' } })
    expect(db.get(`SELECT v FROM meta WHERE k = 'ai_key_enc:${id}'`)).toBeUndefined()
    expect(toView(db).providers[0]!.hasKey).toBe(false)
  })

  test('key 先去首尾空白再存：全是空白等于清掉', () => {
    const id = setupProvider()
    /* 粘贴带了空格换行：存的是去完空白的那把 */
    applyConfigure(db, { setKey: { id, value: '  sk-secret-1234\n' } })
    expect(db.get<{ v: string }>(`SELECT v FROM meta WHERE k = 'ai_key_enc:${id}'`)!.v)
      .toBe(Buffer.from('enc:sk-secret-1234').toString('base64'))
    expect(toView(db).providers[0]!.keyTail).toBe('1234')
    /* 只剩空白 → 和清掉一样 */
    applyConfigure(db, { setKey: { id, value: '  \n ' } })
    expect(db.get(`SELECT v FROM meta WHERE k = 'ai_key_enc:${id}'`)).toBeUndefined()
  })

  test('加密不可用时重填 key：不存新的，也不动已有的密文', () => {
    const id = setupProvider()
    applyConfigure(db, { setKey: { id, value: 'sk-old-9999' } })
    const before = db.get<{ v: string }>(`SELECT v FROM meta WHERE k = 'ai_key_enc:${id}'`)!.v
    h.available = false
    applyConfigure(db, { setKey: { id, value: 'sk-new-0000' } })
    /* 旧密文原样还在——这次重填没生效，但也没把旧的毁掉 */
    expect(db.get<{ v: string }>(`SELECT v FROM meta WHERE k = 'ai_key_enc:${id}'`)!.v).toBe(before)
    /* 显式清掉还是清得掉（删除是确定动作，不依赖加密） */
    applyConfigure(db, { setKey: { id, value: '' } })
    expect(db.get(`SELECT v FROM meta WHERE k = 'ai_key_enc:${id}'`)).toBeUndefined()
  })

  test('给不存在的家填 key → NOT_FOUND', () => {
    expect(() => applyConfigure(db, { setKey: { id: 'ghost', value: 'k' } }))
      .toThrowError(expect.objectContaining({ code: 'NOT_FOUND' }))
  })
})

/* ── 删家 / 改家 ──────────────────────────────────────────── */

describe('删改服务商', () => {
  test('删服务商：连 key、能力记录、指向它的路由一起删', async () => {
    applyConfigure(db, { addProvider: addOai(), enabled: true })
    const id = loadAiSettings(db).providers[0]!.id
    applyConfigure(db, { setKey: { id, value: 'sk-secret-1234' } })
    /* 造一条能力记录 */
    const s = loadAiSettings(db)
    s.capabilities[id] = { m1: { ok: true, latencyMs: 1, structured: true, vision: false, stream: false, checkedAt: 'x' } }
    db.run('UPDATE meta SET v = ? WHERE k = ?', JSON.stringify(s), 'ai_settings')

    applyConfigure(db, { removeProvider: id })
    expect(loadAiSettings(db).providers).toHaveLength(0)
    expect(db.get(`SELECT v FROM meta WHERE k = 'ai_key_enc:${id}'`)).toBeUndefined()
    expect(loadAiSettings(db).capabilities[id]).toBeUndefined()
    for (const purpose of ['fast', 'deep', 'vision'] as const) {
      expect(loadAiSettings(db).routes[purpose]).toBeNull()
    }
  })

  test('改模型列表：被删的模型连能力、路由一起清', () => {
    applyConfigure(db, { addProvider: addOai({ models: ['m1', 'm2'] }) })
    const id = loadAiSettings(db).providers[0]!.id
    const s = loadAiSettings(db)
    s.capabilities[id] = { m1: { ok: true, latencyMs: 1, structured: false, vision: false, stream: false, checkedAt: 'x' } }
    db.run('UPDATE meta SET v = ? WHERE k = ?', JSON.stringify(s), 'ai_settings')

    applyConfigure(db, { updateProvider: { id, models: ['m2'] } })
    const after = loadAiSettings(db)
    expect(after.providers[0]!.models).toEqual(['m2'])
    expect(after.capabilities[id]?.['m1']).toBeUndefined()
    for (const purpose of ['fast', 'deep', 'vision'] as const) {
      expect(after.routes[purpose]).toBeNull()   // 之前指向 m1，已清
    }
  })

  /* m-2：能力记录是「这个地址、这种格式」的结论，二者变一个就得重测 */
  test('改地址或格式：整家能力记录清掉；改名字、模型、key 不清', () => {
    applyConfigure(db, { addProvider: addOai() })
    const id = loadAiSettings(db).providers[0]!.id
    const cap = { ok: true, latencyMs: 1, structured: false, vision: true, stream: false, checkedAt: 'x' }
    const seed = () => {
      const s = loadAiSettings(db)
      s.capabilities[id] = { m1: { ...cap } }
      db.run('UPDATE meta SET v = ? WHERE k = ?', JSON.stringify(s), 'ai_settings')
    }
    seed()

    applyConfigure(db, { updateProvider: { id, baseUrl: 'http://127.0.0.1:2/v1' } })
    expect(loadAiSettings(db).capabilities[id]).toBeUndefined()   // 地址变了

    seed()
    applyConfigure(db, { updateProvider: { id, format: 'anthropic' } })
    expect(loadAiSettings(db).capabilities[id]).toBeUndefined()   // 格式变了

    seed()
    applyConfigure(db, { updateProvider: { id, name: '换个名字' } })
    expect(loadAiSettings(db).capabilities[id]?.['m1']?.vision).toBe(true)   // 改名不清
    applyConfigure(db, { setKey: { id, value: 'sk-secret-1234' } })
    expect(loadAiSettings(db).capabilities[id]?.['m1']?.vision).toBe(true)   // 换 key 不清
    /* 原样再写一遍（同值）也不算「变了」——此时实际值是上面改过的地址和格式 */
    applyConfigure(db, { updateProvider: { id, baseUrl: 'http://127.0.0.1:2/v1', format: 'anthropic' } })
    expect(loadAiSettings(db).capabilities[id]?.['m1']?.vision).toBe(true)
  })

  test('删不存在的家 → NOT_FOUND', () => {
    expect(() => applyConfigure(db, { removeProvider: 'ghost' }))
      .toThrowError(expect.objectContaining({ code: 'NOT_FOUND' }))
  })
})

/* ── 门面：available / complete / contentScope ────────────── */

describe('门面', () => {
  test('总开关关 / 没路由 / 非本机没 key → available=false', () => {
    applyConfigure(db, { addProvider: addOai({ baseUrl: 'https://api.example.invalid/v1' }) })
    const f = createAiFacade(db)
    expect(f.available('fast')).toBe(false)            // 总开关没开
    applyConfigure(db, { enabled: true })
    expect(f.available('fast')).toBe(false)            // 非本机地址没 key
    applyConfigure(db, { setKey: { id: loadAiSettings(db).providers[0]!.id, value: 'sk-12345' } })
    expect(f.available('fast')).toBe(true)
    applyConfigure(db, { routes: { fast: null } })
    expect(f.available('fast')).toBe(false)            // 手动清空后
    expect(f.available('deep')).toBe(true)             // 别的用途不受影响
  })

  test('不可用时 complete 回 not-configured，一个请求都不发', async () => {
    let calls = 0
    const fakeFetch: typeof fetch = ((..._a: unknown[]) => { calls++; return Promise.reject(new Error('不该被调')) }) as typeof fetch
    const f = createAiFacade(db, { fetch: fakeFetch })

    /* 1. 总开关关 */
    applyConfigure(db, { addProvider: addOai() })
    let r = await f.complete('fast', { messages: [{ role: 'user', content: 'hi' }] })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toBe('not-configured')
    expect(calls).toBe(0)

    /* 2. 开了但没 key（非本机地址） */
    applyConfigure(db, {
      enabled: true,
      updateProvider: { id: loadAiSettings(db).providers[0]!.id, baseUrl: 'https://api.example.invalid/v1' },
    })
    r = await f.complete('fast', { messages: [{ role: 'user', content: 'hi' }] })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toBe('not-configured')
    expect(calls).toBe(0)

    /* 3. 清掉路由 */
    applyConfigure(db, { routes: { fast: null, deep: null, vision: null } })
    r = await f.complete('deep', { messages: [{ role: 'user', content: 'hi' }] })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toBe('not-configured')
    expect(calls).toBe(0)
  })

  test('contentScope 跟着设置走', () => {
    const f = createAiFacade(db)
    expect(f.contentScope()).toEqual({ title: true, steps: true, note: true, timeline: true })
    applyConfigure(db, { content: { note: false, timeline: false } })
    expect(f.contentScope()).toEqual({ title: true, steps: true, note: false, timeline: false })
  })
})

/* ── 真 HTTP 假服务：probe 记能力、complete 转发 ──────────── */

const oaiJson = (content: string | null) => ({
  id: 'c1', object: 'chat.completion', created: 1, model: 'm',
  choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
})

interface Fake { base: string; requests: { path: string; body: any }[]; close(): Promise<void> }

async function startFake(): Promise<Fake> {
  const requests: Fake['requests'] = []
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', c => chunks.push(c as Buffer))
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8')
      let body: unknown = raw
      try { body = JSON.parse(raw) } catch { /* 原文 */ }
      requests.push({ path: new URL(req.url ?? '/', 'http://x').pathname, body })
      res.writeHead(200, { 'content-type': 'application/json' })
      /* 结构化探测要回符合 {ok:boolean} 的 JSON */
      const b = body as { response_format?: unknown } | null
      res.end(JSON.stringify(oaiJson(b?.response_format ? '{"ok":true}' : 'pong')))
    })
  })
  const port = await listenOnFetchSafePort(server)
  return {
    base: `http://127.0.0.1:${port}`,
    requests,
    async close() { server.closeAllConnections(); await new Promise<void>(r => server.close(() => r())) },
  }
}

/* 挂起版假服务：请求进来先吊着，release() 之后才回——
 * 用来造「探测还没回来、设置先被改了」的窗口（m-12 / m-2）。 */
async function startHangingFake(): Promise<Fake & { release(): void }> {
  const requests: Fake['requests'] = []
  let release!: () => void
  const gate = new Promise<void>(r => { release = r })
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', c => chunks.push(c as Buffer))
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8')
      let body: unknown = raw
      try { body = JSON.parse(raw) } catch { /* 原文 */ }
      requests.push({ path: new URL(req.url ?? '/', 'http://x').pathname, body })
      void gate.then(() => {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify(oaiJson('pong')))
      })
    })
  })
  const port = await listenOnFetchSafePort(server)
  return {
    base: `http://127.0.0.1:${port}`,
    requests,
    release,
    async close() { release(); server.closeAllConnections(); await new Promise<void>(r => server.close(() => r())) },
  }
}

describe('门面接假服务（本地，不碰真实厂商）', () => {
  let fake: Fake
  beforeEach(async () => { fake = await startFake() })
  afterEach(async () => { await fake.close() })

  const setupLocal = () => {
    applyConfigure(db, {
      enabled: true,
      addProvider: { presetId: null, name: '本机假服务', format: 'openai', baseUrl: `${fake.base}/v1`, models: ['m1'] },
    })
    return loadAiSettings(db).providers[0]!.id
  }

  test('probe：四项都记进设置，视图能看到结论', async () => {
    const id = setupLocal()
    const f = createAiFacade(db)
    const cap = await f.probe({ providerId: id, model: 'm1' })
    expect(cap.ok).toBe(true)
    expect(cap.structured).toBe(true)
    expect(cap.vision).toBe(true)
    expect(cap.stream).toBe(false)               // 假服务没回 SSE
    expect(cap.latencyMs).not.toBeNull()
    /* 探测发了 4 个请求：普通/结构/看图/流式 */
    expect(fake.requests.length).toBe(4)
    /* 结果进了设置 */
    const recorded = toView(db).providers[0]!.capabilities['m1']!
    expect(recorded.ok).toBe(true)
    expect(recorded.checkedAt).toBe(cap.checkedAt)
  })

  test('complete：转发给接口层，结果带服务商名和模型名', async () => {
    setupLocal()                                  // 本机地址，免 key
    const f = createAiFacade(db)
    expect(f.available('fast')).toBe(true)
    const r = await f.complete('fast', { messages: [{ role: 'user', content: 'hi' }] })
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.text).toBe('pong')
      expect(r.provider).toBe('本机假服务')
      expect(r.model).toBe('m1')
    }
  })

  test('probe 校验：服务商/模型不在设置里 → 错，不发请求', async () => {
    setupLocal()
    const f = createAiFacade(db)
    await expect(f.probe({ providerId: 'ghost', model: 'm1' }))
      .rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(f.probe({ providerId: loadAiSettings(db).providers[0]!.id, model: '不在' }))
      .rejects.toMatchObject({ code: 'BAD_FIELD' })
    expect(fake.requests.length).toBe(0)
  })
})

describe('探测写回的窗口期（挂起的假服务）', () => {
  let hfake: Awaited<ReturnType<typeof startHangingFake>>
  beforeEach(async () => { hfake = await startHangingFake() })
  afterEach(async () => { await hfake.close() })

  const setupHanging = () => {
    applyConfigure(db, {
      enabled: true,
      addProvider: { presetId: null, name: '挂起假服务', format: 'openai', baseUrl: `${hfake.base}/v1`, models: ['m1'] },
    })
    return loadAiSettings(db).providers[0]!.id
  }
  /* 等探测请求真的发到服务端再往下走 */
  const untilRequest = async () => {
    for (let i = 0; i < 50 && hfake.requests.length === 0; i++) {
      await new Promise(r => setTimeout(r, 20))
    }
    expect(hfake.requests.length).toBeGreaterThan(0)
  }

  test('探测期间删掉这家：结果照样回来，但没人接收——丢弃', async () => {
    const id = setupHanging()
    const f = createAiFacade(db)
    const pending = f.probe({ providerId: id, model: 'm1' })
    await untilRequest()
    applyConfigure(db, { removeProvider: id })
    hfake.release()
    const cap = await pending
    expect(cap.ok).toBe(true)                                  // 探测本身是真的
    expect(loadAiSettings(db).capabilities[id]).toBeUndefined() // 但家没了，不写
  })

  test('探测期间地址被改：结果丢弃，不写进改了地址的记录里', async () => {
    const id = setupHanging()
    const f = createAiFacade(db)
    const pending = f.probe({ providerId: id, model: 'm1' })
    await untilRequest()
    applyConfigure(db, { updateProvider: { id, baseUrl: `${hfake.base}/v2` } })
    hfake.release()
    await pending
    expect(loadAiSettings(db).capabilities[id]?.['m1']).toBeUndefined()
  })

  test('探测期间只改了名字：结果照样写进去', async () => {
    const id = setupHanging()
    const f = createAiFacade(db)
    const pending = f.probe({ providerId: id, model: 'm1' })
    await untilRequest()
    applyConfigure(db, { updateProvider: { id, name: '改个名' } })
    hfake.release()
    await pending
    expect(loadAiSettings(db).capabilities[id]?.['m1']?.ok).toBe(true)
  })
})

/* ── RPC 端到端：真 Rpc + 真门面 ──────────────────────────── */

describe('RPC 端到端', () => {
  test('ai.configure → ai.settings 走通', () => {
    let seq = 0
    const svc = new ItemService({ db, clock: { nowMs: () => 1000, today: () => '2026-10-03' }, ids: { item: () => `i-${++seq}`, timeline: () => `t-${++seq}`, batch: () => `b-${++seq}` } })
    const rpc = new Rpc({
      items: svc,
      filters: new FilterService(db, () => `f-${++seq}`),
      templates: new TemplateService(db, () => `tp-${++seq}`),
      sync: null, saveFile: null, remote: null,
      ai: createAiFacade(db),
    })
    const view = rpc.dispatch('ai.configure', {
      addProvider: { presetId: 'deepseek', models: ['deepseek-flash'], key: 'sk-secret-1234' },
      enabled: true,
    }) as ReturnType<typeof toView>
    expect(view.providers[0]!.hasKey).toBe(true)
    expect(JSON.stringify(view)).not.toContain('sk-secret')
    const read = rpc.dispatch('ai.settings', {}) as ReturnType<typeof toView>
    expect(read.providers[0]!.keyTail).toBe('1234')
    expect(read.routes.fast).toEqual({ providerId: 'deepseek', model: 'deepseek-flash' })
  })
})
