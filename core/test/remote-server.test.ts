import { testTempDir as mkdtempSync } from './temp-dir-node.ts'
/* 远程服务器 —— 端到端，对着真的 HTTPS 服务器打
 *
 * 这是整个项目里**唯一一个对外开端口的面**。守卫的纯函数版本已经单测过了
 * （`remote-guards.test.ts`），但那证明不了「守卫真的挂在请求路径上」——
 * 一个忘了调 `hostAllowed` 的 handler 能通过所有纯函数测试。
 *
 * 所以这一组起真服务器、发真请求，验的是**装配**而不是逻辑。
 */

import { test, describe, before, after, mock, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { Agent, Server as HttpsServer, request as httpsRequest } from 'node:https'
import type { IncomingMessage } from 'node:http'
import { channel } from 'node:diagnostics_channel'
import { createHook } from 'node:async_hooks'
import { createServer as createTcpServer } from 'node:net'
import { rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { makeHarness } from './helpers.ts'
import { RemoteServer } from '../src/remote/server.ts'
import { saveRemote, loadRemote } from '../src/remote/settings.ts'
import { hashPassword } from '../src/remote/session.ts'
import { PhotoCacheService } from '../src/photo-cache.ts'

const PW = '工地口令-测试'
const agent = new Agent({ keepAlive: false })

let dir: string
let srv: RemoteServer
let port = 0
let h: ReturnType<typeof makeHarness>

before(async () => {
  mock.timers.enable({ apis: ['setInterval'] })
  dir = mkdtempSync(join(tmpdir(), 'remote-'))
  mkdirSync(join(dir, 'web'), { recursive: true })
  writeFileSync(join(dir, 'web', 'index.html'), '<h1>工程记录</h1>', 'utf8')
  /* **文件名用 ASCII**：Node 的 http 客户端拒发未转义的中文路径，
   * 用中文名会让穿越测试挂在客户端上，看着像「被挡住了」——
   * 那是假通过，比不测还糟。 */
  writeFileSync(join(dir, 'secret.txt'), '不该被读到', 'utf8')
  mkdirSync(join(dir, 'photos', '2026-08-25', '原图', 'photo-item'), { recursive: true })
  writeFileSync(join(dir, 'photos', '2026-08-25', '原图', 'photo-item', '01.jpg'),
    Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]), 'binary')

  h = makeHarness()
  h.seed({ id: 'photo-item', type: 'WORK_NOTE' })
  h.db.run('UPDATE items SET business_date = ?, photos = ? WHERE id = ?',
    '2026-08-25', JSON.stringify(['2026-08-25/原图/photo-item/01.jpg']), 'photo-item')
  saveRemote(h.db, { enabled: true, port: 0, passwordHash: await hashPassword(PW) })

  srv = new RemoteServer({
    db: h.db,
    rpc: () => h.rpc,
    webRoot: join(dir, 'web'),
    stateDir: dir,
    listenHost: '127.0.0.1',
    photoCache: new PhotoCacheService({
      cacheDir: join(dir, 'photos'), source: null,
      state: () => ({ enabled: false, configured: false }),
    }),
  })
  await srv.start(0)
  port = srv.actualPort
  assert.ok(port > 0, '服务器没起来')
})

after(async () => {
  agent.destroy()
  try { await srv?.stop() }
  finally {
    mock.timers.reset()
    h?.db.close()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

interface Res { status: number; body: string; bytes: Buffer; headers: Record<string, string | string[] | undefined> }

/** 发一个请求。**`rejectUnauthorized: false`** —— 自签证书，这里就是要连它。 */
function call(opts: {
  path: string
  method?: string
  host?: string
  origin?: string
  cookie?: string
  csrf?: string
  body?: string
}): Promise<Res> {
  return new Promise((done, fail) => {
    const req = httpsRequest({
      host: '127.0.0.1', port, path: opts.path, method: opts.method ?? 'GET',
      rejectUnauthorized: false,
      agent,
      headers: {
        Host: opts.host ?? `127.0.0.1:${port}`,
        ...(opts.origin !== undefined ? { Origin: opts.origin } : {}),
        ...(opts.cookie ? { Cookie: opts.cookie } : {}),
        ...(opts.csrf ? { 'X-CSRF': opts.csrf } : {}),
        ...(opts.body ? { 'Content-Type': 'application/json' } : {}),
      },
    }, res => {
      const chunks: Buffer[] = []
      res.on('data', c => { chunks.push(Buffer.from(c)) })
      res.on('error', fail)
      res.on('end', () => {
        const bytes = Buffer.concat(chunks)
        done({ status: res.statusCode ?? 0, body: bytes.toString(), bytes, headers: res.headers })
      })
    })
    req.on('error', fail)
    req.setTimeout(3000, () => req.destroy(new Error('HTTPS 请求超时')))
    if (opts.body) req.write(opts.body)
    req.end()
  })
}

/** SSE 由调用方拥有并销毁；请求错误与流错误都进入 await 链。 */
function openEvents(cookie: string): Promise<IncomingMessage> {
  return new Promise((done, fail) => {
    const req = httpsRequest({
      host: '127.0.0.1', port, path: '/api/events', method: 'GET',
      rejectUnauthorized: false, agent,
      headers: { Host: `127.0.0.1:${port}`, Cookie: cookie },
    }, done)
    req.on('error', fail)
    req.setTimeout(3000, () => req.destroy(new Error('SSE 请求超时')))
    req.end()
  })
}

/** HTTP chunk 边界不等于 SSE 帧边界，跨 chunk 累积到完整帧再断言。 */
async function* eventFrames(res: IncomingMessage): AsyncGenerator<string> {
  let buffer = ''
  for await (const chunk of res) {
    buffer += String(chunk)
    let end: number
    while ((end = buffer.indexOf('\n\n')) >= 0) {
      yield buffer.slice(0, end)
      buffer = buffer.slice(end + 2)
    }
  }
  assert.equal(buffer, '', 'SSE 不应在半帧处结束')
}

/** 登录一次，拿回 cookie 与 csrf 票。 */
async function login(pw = PW): Promise<{ cookie: string; csrf: string; status: number }> {
  const r = await call({ path: '/api/login', method: 'POST', body: JSON.stringify({ password: pw }) })
  const set = r.headers['set-cookie']
  const cookie = Array.isArray(set) ? (set[0] ?? '').split(';')[0]! : ''
  let csrf = ''
  try { csrf = (JSON.parse(r.body) as { csrf?: string }).csrf ?? '' } catch { /* 失败时没有 */ }
  return { cookie, csrf, status: r.status }
}

describe('HTTPS 起得来', () => {
  test('明文 HTTP 打不通（服务器只说 TLS）', async () => {
    /* 强制 HTTPS 是裁定的一部分：`Secure` cookie 属性必须有 HTTPS。
     * 这里验的是**确实没有 HTTP 端口**。 */
    const { request } = await import('node:http')
    const status = await new Promise<number>((done, fail) => {
      const req = request({ host: '127.0.0.1', port, path: '/', timeout: 2000 }, res => {
        // TLS 服务器收到明文请求要么断开要么回 400，绝不会 200
        res.on('error', fail)
        res.on('end', () => done(res.statusCode ?? 0))
        res.resume()
      })
      req.on('error', () => done(0))     // 直接断开也是对的
      req.on('timeout', () => { req.destroy(); done(0) })
      req.end()
    })
    assert.notEqual(status, 200)
  })
})

describe('装配：守卫真的挂在请求路径上', () => {
  test('**Host 是域名就拒** —— 防 DNS rebinding 那一下', async () => {
    const r = await call({ path: '/', host: 'evil.example' })
    assert.equal(r.status, 421)
    assert.equal(r.body.includes('机密'), false)
  })

  test('Host 是私网 IP 放行', async () => {
    const r = await call({ path: '/', host: `127.0.0.1:${port}` })
    assert.equal(r.status, 200)
  })

  test('跨站 Origin 拒', async () => {
    const r = await call({ path: '/', origin: 'https://evil.example' })
    assert.equal(r.status, 403)
  })

  test('**没有 Origin 要放行** —— 否则页面自己都打不开', async () => {
    assert.equal((await call({ path: '/' })).status, 200)
  })

  test('null、空值、跨协议和畸形 Origin 在入口拒绝，合法 HTTPS 同源继续通过', async () => {
    for (const origin of ['null', '', `http://127.0.0.1:${port}`,
      `https://user@127.0.0.1:${port}`, `https://127.0.0.1:${port}/path`]) {
      const r = await call({ path: '/api/login', method: 'POST', origin,
        body: JSON.stringify({ password: PW }) })
      assert.equal(r.status, 403, `${origin} 应在口令验证前拒绝`)
      assert.equal(r.body, 'bad origin')
      assert.equal(r.headers['set-cookie'], undefined)
    }
    const r = await call({ path: '/api/login', method: 'POST',
      origin: `https://127.0.0.1:${port}`, body: JSON.stringify({ password: PW }) })
    assert.equal(r.status, 200)
    assert.ok(r.headers['set-cookie'])
  })

  test('畸形 Host 拒绝，localhost 与链路本地 Host 保持可用', async () => {
    for (const host of ['[::1]evil', '127.0.0.1:bad', '192.168..1']) {
      assert.equal((await call({ path: '/', host })).status, 421)
    }
    for (const host of [`localhost:${port}`, `169.254.1.1:${port}`]) {
      assert.equal((await call({ path: '/', host, origin: `https://${host}` })).status, 200)
    }
  })
})

describe('静态文件不许穿越', () => {
  test('根路径给 index.html', async () => {
    const r = await call({ path: '/' })
    assert.equal(r.status, 200)
    assert.ok(r.body.includes('工程记录'))
  })

  test('**穿到 webRoot 外面一律拒**', async () => {
    for (const p of [
      '/../secret.txt',
      '/..%2fsecret.txt',
      '/%2e%2e/secret.txt',
      '/a/../../secret.txt',
      '/%2e%2e%2fsecret.txt',
    ]) {
      const r = await call({ path: p })
      assert.equal(r.body.includes('不该被读到'), false, `${p} 读到了外面的文件`)
    }
  })

  test('反斜杠拒 —— 和照片守卫同一个理由', async () => {
    const bs = String.fromCharCode(92)
    const r = await call({ path: `/..${encodeURIComponent(bs)}secret.txt` })
    assert.equal(r.body.includes('不该被读到'), false)
  })

  test('**未知路径重定向到根，不是回 index.html**', async () => {
    /* 产物里的资源是相对路径（`./assets/…`，Electron 的 file:// 加载需要）。
     * 在 `/foo/bar` 上回 index.html 的话，浏览器会去要 `/foo/assets/…`，
     * 全 404、页面白屏——而 HTTP 状态是 200，看着一切正常。 */
    const r = await call({ path: '/foo/bar' })
    assert.equal(r.status, 302)
    assert.equal(r.headers['location'], '/')
  })

  test('带 nosniff 与 DENY 帧头', async () => {
    const r = await call({ path: '/' })
    assert.equal(r.headers['x-content-type-options'], 'nosniff')
    assert.equal(r.headers['x-frame-options'], 'DENY')
  })
})

describe('登录', () => {
  test('口令对 → 拿到 cookie，且 cookie 三个属性齐', async () => {
    const r = await call({ path: '/api/login', method: 'POST', body: JSON.stringify({ password: PW }) })
    assert.equal(r.status, 200)
    const set = String((r.headers['set-cookie'] as string[])[0])
    assert.ok(set.includes('HttpOnly'), 'HttpOnly 必须有：否则 XSS 能读走会话')
    assert.ok(set.includes('Secure'), 'Secure 必须有：这就是强制 HTTPS 的理由')
    assert.ok(set.includes('SameSite=Strict'), 'SameSite=Strict 必须有')
  })

  test('**口令错拿不到 cookie**', async () => {
    const r = await call({ path: '/api/login', method: 'POST', body: JSON.stringify({ password: '错的' }) })
    assert.equal(r.status, 401)
    assert.equal(r.headers['set-cookie'], undefined)
  })

  test('错误提示不区分「没设口令」和「口令错」', async () => {
    /* 上一条刚失败过一次，退避已经在计时。先清账，
     * 否则这里拿到的是 429 而不是 401 —— 测的就成了退避，不是提示语。 */
    srv.resetLoginBackoff()
    const r = await call({ path: '/api/login', method: 'POST', body: JSON.stringify({ password: 'x' }) })
    assert.equal(JSON.parse(r.body).error, '口令不对')
  })

  test('连错几次开始退避（429 ＋ Retry-After）', async () => {
    // 前面几条测试已经失败过若干次，这里再补几次一定进退避
    let last = { status: 0, headers: {} as Res['headers'] }
    for (let i = 0; i < 4; i++) {
      last = await call({ path: '/api/login', method: 'POST', body: JSON.stringify({ password: '错' }) })
    }
    assert.equal(last.status, 429)
    assert.ok(last.headers['retry-after'], '要告诉客户端等多久')

    /* **清账，否则后面每一次 login 都是 429。**
     * 这不是给测试开的后门：`resetLoginBackoff` 的产品用途是「改完口令清退避」，
     * 这里只是复用它。
     *
     * 踩过一次同类的坑：假 WebDAV 的 `failNext(403, 5)` 用剩的次数
     * 泄漏到后面 7 个用例，表现是一串莫名其妙的 403，看着像产品 bug。 */
    srv.resetLoginBackoff()
  })
})

describe('RPC：没登录不给，登录了按权限给', () => {
  test('没 cookie → 401', async () => {
    const r = await call({
      path: '/api/rpc', method: 'POST',
      body: JSON.stringify({ method: 'items.counts', params: {} }),
    })
    assert.equal(r.status, 401)
  })

  test('有 cookie 但**没 CSRF 票 → 403**', async () => {
    const s = await login()
    assert.equal(s.status, 200, '先得能登进去')
    const r = await call({
      path: '/api/rpc', method: 'POST', cookie: s.cookie,
      body: JSON.stringify({ method: 'items.counts', params: {} }),
    })
    assert.equal(r.status, 403)
  })

  test('缺失 Origin 的原生客户端仍须会话与正确 CSRF，伪造票不能写事项', async () => {
    const s = await login()
    assert.equal(s.status, 200)
    const countBefore = h.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM items')!.n
    for (const csrf of [undefined, 'forged-token']) {
      const r = await call({ path: '/api/rpc', method: 'POST', cookie: s.cookie, csrf,
        body: JSON.stringify({ method: 'items.create', params: {} }) })
      assert.equal(r.status, 403)
    }
    assert.equal(h.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM items')!.n, countBefore)
    const r = await call({ path: '/api/rpc', method: 'POST', cookie: s.cookie, csrf: s.csrf,
      body: JSON.stringify({ method: 'items.counts', params: {} }) })
    assert.equal(JSON.parse(r.body).ok, true)
  })

  test('cookie ＋ CSRF 都对 → remote-allowed 的方法能调', async () => {
    const s = await login()
    const r = await call({
      path: '/api/rpc', method: 'POST', cookie: s.cookie, csrf: s.csrf,
      body: JSON.stringify({ method: 'items.counts', params: {} }),
    })
    assert.equal(r.status, 200)
    assert.equal(JSON.parse(r.body).ok, true)
  })

  test('**local-only 的方法一律 FORBIDDEN**（云盘凭据、远程开关、写盘）', async () => {
    const s = await login()
    for (const m of ['sync.settings', 'sync.configure', 'sync.acknowledge', 'sync.runNow', 'remote.configure', 'remote.status', 'export.save', 'photos.export']) {
      const r = await call({
        path: '/api/rpc', method: 'POST', cookie: s.cookie, csrf: s.csrf,
        body: JSON.stringify({ method: m, params: {} }),
      })
      const v = JSON.parse(r.body) as { ok: boolean; code?: string }
      assert.equal(v.ok, false, `${m} 不该对远程开放`)
      assert.equal(v.code, 'FORBIDDEN', `${m} 应回 FORBIDDEN，实得 ${v.code}`)
    }
  })

  test('未知方法不回显方法名（免得把注入内容反射回去）', async () => {
    const s = await login()
    const r = await call({
      path: '/api/rpc', method: 'POST', cookie: s.cookie, csrf: s.csrf,
      body: JSON.stringify({ method: '<script>alert(1)</script>', params: {} }),
    })
    assert.equal(r.body.includes('<script>'), false)
  })

  test('登出之后原 cookie 立刻失效', async () => {
    const s = await login()
    await call({ path: '/api/logout', method: 'POST', cookie: s.cookie })
    const r = await call({
      path: '/api/rpc', method: 'POST', cookie: s.cookie, csrf: s.csrf,
      body: JSON.stringify({ method: 'items.counts', params: {} }),
    })
    assert.equal(r.status, 401)
  })
})

describe('远程照片 endpoint', () => {
  test('复用 session；服务端只按 itemId/index 从数据库取引用并返回真实字节', async () => {
    const unauth = await call({ path: '/api/photos/photo-item/0' })
    assert.equal(unauth.status, 401)

    const s = await login()
    const r = await call({ path: '/api/photos/photo-item/0', cookie: s.cookie })
    assert.equal(r.status, 200)
    assert.match(String(r.headers['content-type']), /image\/jpeg/)
    assert.deepEqual([...r.bytes], [0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])

    const forged = await call({
      path: '/api/photos/photo-item/0?ref=..%2F..%2Fsecret.txt', cookie: s.cookie,
    })
    assert.equal(forged.status, 200, '查询参数不应改变服务端取出的引用')
    assert.equal(forged.body.includes('不该被读到'), false)
  })
})

describe('SSE', () => {
  test('没登录不给订阅', async () => {
    assert.equal((await call({ path: '/api/events' })).status, 401)
  })

  test('**登录后订阅得到，广播真的送达**', async (t) => {
    /* 这条是远程界面的命脉：本机改一条，远程页面靠这个信号重拉。
     * 不测的话，`broadcast()` 忘了接进 rpc 的 onChange 也不会有人发现——
     * 远程页面就只是「不自动刷新」，看着像慢，不像坏。 */
    srv.resetLoginBackoff()
    const s = await login()
    assert.equal(s.status, 200)

    const res = await openEvents(s.cookie)
    t.after(() => res.destroy())
    assert.equal(res.statusCode, 200)
    assert.match(String(res.headers['content-type']), /event-stream/)
    const chunks = eventFrames(res)
    assert.match(String((await chunks.next()).value), /: open/)
    srv.broadcast(42)
    assert.match(String((await chunks.next()).value), /data: {"revision":42}/)
  })

  test('登出立刻关闭该会话 SSE，其他合法会话仍能订阅与收广播', async (t) => {
    const revoked = await login()
    const live = await login()
    const res = await openEvents(revoked.cookie)
    const other = await openEvents(live.cookie)
    t.after(() => { res.destroy(); other.destroy() })
    const oldChunks = eventFrames(res)
    const liveChunks = eventFrames(other)
    await oldChunks.next()
    await liveChunks.next()
    const ended = oldChunks.next()
    await call({ path: '/api/logout', method: 'POST', cookie: revoked.cookie })
    assert.equal((await ended).done, true, '登出后旧流必须结束')
    srv.broadcast(43)
    assert.match(String((await liveChunks.next()).value), /"revision":43/)
  })

  test('12 小时过期 SSE 不再收广播；有效会话照常收', async (t) => {
    const s = await login()
    const res = await openEvents(s.cookie)
    t.after(() => res.destroy())
    const chunks = eventFrames(res)
    await chunks.next()
    srv.broadcast(44)
    assert.match(String((await chunks.next()).value), /"revision":44/)
    const future = Date.now() + 13 * 3600_000
    t.mock.method(Date, 'now', () => future)
    srv.broadcast(45)
    assert.equal((await chunks.next()).done, true, '过期流必须结束，不能收到45')
  })

  test('心跳在无广播时清理过期 SSE，普通心跳不能续期', async (t) => {
    const s = await login()
    const res = await openEvents(s.cookie)
    t.after(() => res.destroy())
    const chunks = eventFrames(res)
    await chunks.next()
    const start = Date.now()
    let now = start + 11 * 3600_000
    t.mock.method(Date, 'now', () => now)
    mock.timers.tick(25_000)
    assert.match(String((await chunks.next()).value), /: ping/)
    now = start + 13 * 3600_000
    mock.timers.tick(25_000)
    assert.equal((await chunks.next()).done, true)
  })

  test('第九个会话挤出旧会话后，旧 SSE 不再收广播', async (t) => {
    const s = await login()
    const res = await openEvents(s.cookie)
    t.after(() => res.destroy())
    const chunks = eventFrames(res)
    await chunks.next()
    for (let i = 0; i < 8; i++) assert.equal((await login()).status, 200)
    srv.broadcast(46)
    assert.equal((await chunks.next()).done, true)
  })

  test('8 条 SSE 满额后，第九个会话挤出旧会话即可立即订阅', async (t) => {
    const streams: IncomingMessage[] = []
    t.after(() => { for (const stream of streams) stream.destroy() })
    for (let i = 0; i < 8; i++) {
      const s = await login()
      assert.equal(s.status, 200)
      const stream = await openEvents(s.cookie)
      streams.push(stream)
      assert.equal(stream.statusCode, 200)
      stream.resume()
    }
    const ninth = await login()
    assert.equal(ninth.status, 200)
    const subscribed = await openEvents(ninth.cookie)
    streams.push(subscribed)
    assert.equal(subscribed.statusCode, 200, '不能等广播或心跳后才释放失效流的名额')
    const chunks = eventFrames(subscribed)
    assert.match(String((await chunks.next()).value), /: open/)
    srv.broadcast(47)
    assert.match(String((await chunks.next()).value), /"revision":47/)
  })
})

/** 换口令、重开后检查在途登录；finally 恢复共享夹具，失败也不污染其他用例。 */
async function assertStoppedLogin(r: Res, stopping: Promise<void>): Promise<void> {
  await stopping
  const remaining = srv.status.sessions.length
  const cookies = r.headers['set-cookie']
  const cookie = Array.isArray(cookies) ? cookies[0]!.split(';')[0]! : ''
  const replacement = '返工-替换后的口令'
  try {
    saveRemote(h.db, { passwordHash: await hashPassword(replacement) })
    await srv.start(0)
    port = srv.actualPort
    const me = await call({ path: '/api/me', cookie })
    const legitimate = await login(replacement)
    assert.equal(legitimate.status, 200, '新一代服务使用新口令仍能正常登录')
    assert.equal(r.status, 503, '关闭期间的登录必须被撤销')
    assert.equal(cookies, undefined, '旧代登录不得签发 cookie')
    assert.equal(remaining, 0, '关闭完成后不能留下会话')
    assert.equal(JSON.parse(me.body).ok, false, '旧代登录不能在换口令重开后复用')
  } finally {
    await srv.stop()
    saveRemote(h.db, { passwordHash: await hashPassword(PW) })
    await srv.start(0)
    port = srv.actualPort
  }
}

/** 确定已进入读体的真实 POST，供关闭与重开交错测试复用。 */
async function pendingPost(t: TestContext, opts: {
  path: string; prefix: string; suffix: string; cookie?: string; csrf?: string
}): Promise<{ finish: () => void; response: Promise<Res> }> {
  const started = channel('http.server.request.start')
  const observed = Promise.withResolvers<void>()
  const onRequest = (message: unknown): void => {
    const { request } = message as { request: IncomingMessage }
    if (request.socket.localPort === port && request.url === opts.path) observed.resolve()
  }
  started.subscribe(onRequest)
  t.after(() => started.unsubscribe(onRequest))
  const result = Promise.withResolvers<Res>()
  const req = httpsRequest({ host: '127.0.0.1', port, path: opts.path, method: 'POST',
    rejectUnauthorized: false, agent, headers: { 'Content-Type': 'application/json',
      ...(opts.cookie ? { Cookie: opts.cookie } : {}), ...(opts.csrf ? { 'X-CSRF': opts.csrf } : {}),
    } }, res => {
    const chunks: Buffer[] = []
    res.on('data', chunk => { chunks.push(Buffer.from(chunk)) })
    res.on('error', result.reject)
    res.on('end', () => {
      const bytes = Buffer.concat(chunks)
      result.resolve({ status: res.statusCode ?? 0, body: bytes.toString(), bytes, headers: res.headers })
    })
  })
  req.on('error', result.reject)
  req.setTimeout(3000, () => req.destroy(new Error('在途 POST 请求超时')))
  t.after(() => req.destroy())
  req.write(opts.prefix)
  await Promise.race([observed.promise, result.promise.then(() => {
    throw new Error('POST 处理开始前请求已结束')
  })])
  return { finish: () => { if (!req.writableEnded) req.end(opts.suffix) }, response: result.promise }
}

function pendingLogin(t: TestContext): ReturnType<typeof pendingPost> {
  return pendingPost(t, { path: '/api/login', prefix: '{"password":', suffix: JSON.stringify(PW) + '}' })
}

describe('关闭撤销在途登录', () => {
  test('读请求体期间关闭，换口令重开后不能留下可复用会话', async (t) => {
    const pending = await pendingLogin(t)
    const stopping = srv.stop()
    pending.finish()
    await assertStoppedLogin(await pending.response, stopping)
  })

  test('scrypt 计算期间关闭，换口令重开后不能留下可复用会话', async (t) => {
    let stopping: Promise<void> | undefined
    // 在真实 scrypt 异步资源初始化时关闭，早于回调；无需睡眠或模拟验证结果。
    const hook = createHook({ init(_id, type) {
      if (type === 'SCRYPTREQUEST') { hook.disable(); stopping = srv.stop() }
    } })
    t.after(() => hook.disable())
    hook.enable()
    const result = await call({ path: '/api/login', method: 'POST', body: JSON.stringify({ password: PW }) })
    assert.ok(stopping, '必须确实进入真实 scrypt 等待点')
    await assertStoppedLogin(result, stopping)
  })
})

/** 在真实 listen 边界记录实例，检查实际 socket 而非只检查产品 running 字段。 */
function captureServers(t: TestContext, observe?: (server: HttpsServer) => void): HttpsServer[] {
  const servers: HttpsServer[] = []
  const original = HttpsServer.prototype.listen
  t.mock.method(HttpsServer.prototype, 'listen', function (this: HttpsServer, ...args: unknown[]) {
    servers.push(this)
    observe?.(this)
    return Reflect.apply(original, this, args) as HttpsServer
  })
  return servers
}

/** 修前失败也清理捕获的合成监听，再恢复共享夹具。 */
async function restoreServer(servers: HttpsServer[]): Promise<void> {
  await srv.stop()
  for (const server of servers) {
    if (server.listening) await new Promise<void>(done => server.close(() => done()))
  }
  saveRemote(h.db, { ...loadRemote(h.db), enabled: true, port: 0 })
  await srv.start(0)
  port = srv.actualPort
}

describe('启动、运行和停止交错', () => {
  test('固定端口 start/stop/start 不等待：最后一代在原端口正常登录', async (t) => {
    const fixedPort = port // 来自夹具的真实环回 listen(0)，之后固定复用。
    await srv.stop()
    const servers = captureServers(t)
    try {
      const first = srv.start(fixedPort)
      const closing = srv.stop()
      const latest = srv.start(fixedPort)
      await Promise.all([first, closing, latest])
      port = srv.actualPort
      t.diagnostic(JSON.stringify({ running: srv.status.running, port, lastError: srv.status.lastError }))
      assert.equal(srv.status.running, true)
      assert.equal(port, fixedPort)
      assert.equal(srv.status.lastError, '')
      assert.equal(servers.length, 2)
      assert.equal(servers[0]!.listening, false)
      assert.equal(servers[1]!.listening, true)
      assert.equal((await login()).status, 200)
      await srv.stop()
      assert.ok(servers.every(server => !server.listening))
      assert.equal(srv.status.sessions.length, 0)
    } finally { await restoreServer(servers) }
  })

  test('固定端口 sync 开启/关闭/开启不等待：最终开启配置可正常登录', async (t) => {
    const fixedPort = port
    await srv.stop()
    const servers = captureServers(t)
    try {
      saveRemote(h.db, { ...loadRemote(h.db), enabled: true, port: fixedPort })
      const first = srv.sync()
      saveRemote(h.db, { ...loadRemote(h.db), enabled: false })
      const closing = srv.sync()
      saveRemote(h.db, { ...loadRemote(h.db), enabled: true })
      const latest = srv.sync()
      await Promise.all([first, closing, latest])
      port = srv.actualPort
      t.diagnostic(JSON.stringify({ enabled: loadRemote(h.db).enabled, running: srv.status.running,
        port, lastError: srv.status.lastError }))
      assert.equal(loadRemote(h.db).enabled, true)
      assert.equal(srv.status.running, true)
      assert.equal(port, fixedPort)
      assert.equal(srv.status.lastError, '')
      assert.equal(servers.length, 2)
      assert.equal(servers[0]!.listening, false)
      assert.equal(servers[1]!.listening, true)
      assert.equal((await login()).status, 200)
      saveRemote(h.db, { ...loadRemote(h.db), enabled: false })
      await srv.sync()
      assert.ok(servers.every(server => !server.listening))
      assert.equal(srv.status.sessions.length, 0)
    } finally { await restoreServer(servers) }
  })

  test('固定端口等待旧启动关闭期间再 stop：等待中的新启动不 listen、不留会话', async (t) => {
    const fixedPort = port
    await srv.stop()
    const servers = captureServers(t)
    const intervals = t.mock.method(globalThis, 'setInterval')
    try {
      const first = srv.start(fixedPort)
      const closing = srv.stop()
      const waiting = srv.start(fixedPort)
      assert.equal(servers.length, 1, '新启动应等待旧 stopped，而非抢先调用 listen')
      const finalStop = srv.stop()
      await Promise.all([first, closing, waiting, finalStop])
      assert.equal(srv.status.running, false)
      assert.equal(srv.actualPort, 0)
      assert.ok(servers.every(server => !server.listening))
      assert.equal(servers.length, 1, '等待途中撤销的实例不能迟到 listen')
      assert.equal(intervals.mock.callCount(), 0)
      assert.equal(srv.status.sessions.length, 0)
      await srv.start(fixedPort)
      port = srv.actualPort
      assert.equal(port, fixedPort)
      assert.equal((await login()).status, 200)
    } finally { await restoreServer(servers) }
  })

  test('旧固定端口连接仍排空：同端口新服务先完成合法登录', async (t) => {
    const fixedPort = port
    const servers = captureServers(t)
    const pending = await pendingLogin(t)
    try {
      const closing = srv.stop()
      await srv.start(fixedPort)
      port = srv.actualPort
      assert.equal(port, fixedPort)
      const current = await login()
      assert.equal(current.status, 200, '不等待旧请求体排空即可在原端口正常登录')
      pending.finish()
      const old = await pending.response
      await closing
      assert.equal(old.status, 503)
      assert.equal(old.headers['set-cookie'], undefined)
      assert.equal(srv.status.running, true)
      assert.equal(JSON.parse((await call({ path: '/api/me', cookie: current.cookie })).body).ok, true)
    } finally { pending.finish(); await restoreServer(servers) }
  })

  test('已准入旧代 RPC 在 stop 后正常排空：原端口新服务和新会话保持有效', async (t) => {
    const fixedPort = port
    const servers = captureServers(t)
    const session = await login()
    assert.equal(session.status, 200)
    const pending = await pendingPost(t, { path: '/api/rpc', prefix: '{"method":"items.counts",',
      suffix: '"params":{}}', cookie: session.cookie, csrf: session.csrf })
    try {
      const closing = srv.stop()
      await srv.start(fixedPort)
      port = srv.actualPort
      assert.equal(port, fixedPort)
      const current = await login()
      assert.equal(current.status, 200)
      pending.finish()
      const old = await pending.response
      await closing
      assert.equal(old.status, 200, '已准入 RPC 继续 dispatch，不能泛称为全部旧代业务都返回503')
      assert.equal(JSON.parse(old.body).ok, true)
      assert.equal(JSON.parse((await call({ path: '/api/me', cookie: session.cookie })).body).ok, false)
      assert.equal(JSON.parse((await call({ path: '/api/me', cookie: current.cookie })).body).ok, true)
      assert.equal(srv.status.running, true)
    } finally { pending.finish(); await restoreServer(servers) }
  })

  test('固定端口顺序启停：每次释放监听，正常登录且旧会话失效', async (t) => {
    const fixedPort = port
    const servers = captureServers(t)
    try {
      for (let i = 0; i < 3; i++) {
        const previous = await login()
        assert.equal(previous.status, 200)
        await srv.stop()
        assert.ok(servers.every(server => !server.listening))
        await srv.start(fixedPort)
        port = srv.actualPort
        assert.equal(port, fixedPort)
        assert.equal(JSON.parse((await call({ path: '/api/me', cookie: previous.cookie })).body).ok, false)
        assert.equal((await login()).status, 200)
      }
    } finally { await restoreServer(servers) }
  })

  test('旧启动刚绑定但未 close 时在 listening 事件重开：同端口仍等待释放', async (t) => {
    const fixedPort = port
    await srv.stop()
    let latest: Promise<void> | undefined
    const servers = captureServers(t, server => {
      if (!latest) server.once('listening', () => { latest = srv.start(fixedPort) })
    })
    try {
      const first = srv.start(fixedPort)
      const closing = srv.stop()
      await Promise.all([first, closing])
      assert.ok(latest, '必须进入旧实例已绑定、关闭续体尚未运行的窗口')
      await latest
      port = srv.actualPort
      assert.equal(srv.status.running, true)
      assert.equal(port, fixedPort)
      assert.equal(srv.status.lastError, '')
      assert.equal(servers.length, 2)
      assert.equal(servers[0]!.listening, false)
      assert.equal(servers[1]!.listening, true)
      assert.equal((await login()).status, 200)
    } finally { t.mock.restoreAll(); await restoreServer(servers) }
  })

  test('启动尚未完成即 stop：无监听、心跳或可签发会话', async (t) => {
    await srv.stop()
    const servers = captureServers(t)
    const intervals = t.mock.method(globalThis, 'setInterval')
    try {
      const starting = srv.start(0)
      const stopping = srv.stop()
      await Promise.all([starting, stopping])
      port = srv.actualPort
      const attempted = srv.status.running ? await login() : null
      t.diagnostic(JSON.stringify({ running: srv.status.running, listening: servers.map(s => s.listening),
        loginStatus: attempted?.status, cookieIssued: !!attempted?.cookie }))
      assert.equal(srv.status.running, false)
      assert.equal(srv.actualPort, 0)
      assert.equal(servers.length, 1)
      assert.ok(servers.every(server => !server.listening), '捕获的真实实例也必须已关闭')
      assert.equal(intervals.mock.callCount(), 0, '撤销的启动不能安装心跳')
      assert.equal(srv.status.sessions.length, 0)
    } finally { await restoreServer(servers) }
  })

  test('sync 开启未完成即关闭：最终关闭配置不能留下可登录服务', async (t) => {
    await srv.stop()
    const servers = captureServers(t)
    const intervals = t.mock.method(globalThis, 'setInterval')
    try {
      saveRemote(h.db, { ...loadRemote(h.db), enabled: true, port: 0 })
      const enabling = srv.sync()
      saveRemote(h.db, { ...loadRemote(h.db), enabled: false })
      await srv.sync()
      await enabling
      port = srv.actualPort
      const attempted = srv.status.running ? await login() : null
      t.diagnostic(JSON.stringify({ configuredEnabled: loadRemote(h.db).enabled, running: srv.status.running,
        listening: servers.map(s => s.listening), loginStatus: attempted?.status, cookieIssued: !!attempted?.cookie }))
      assert.equal(loadRemote(h.db).enabled, false)
      assert.equal(srv.status.running, false)
      assert.equal(srv.actualPort, 0)
      assert.ok(servers.every(server => !server.listening))
      assert.equal(intervals.mock.callCount(), 0)
      assert.equal(srv.status.sessions.length, 0)
    } finally { await restoreServer(servers) }
  })

  test('socket 已绑定、启动续体未完成时关闭：仍清理监听且不安装心跳', async (t) => {
    await srv.stop()
    let stopping: Promise<void> | undefined
    let bound = false
    const servers = captureServers(t, server => {
      server.once('listening', () => { bound = server.listening; stopping = srv.stop() })
    })
    const intervals = t.mock.method(globalThis, 'setInterval')
    try {
      await srv.start(0)
      assert.equal(bound, true, '必须确实经过底层已绑定的窗口')
      assert.ok(stopping)
      await stopping
      assert.equal(srv.status.running, false)
      assert.ok(servers.every(server => !server.listening))
      assert.equal(intervals.mock.callCount(), 0)
      assert.equal(srv.status.sessions.length, 0)
    } finally {
      // 恢复夹具的正常启动不再触发这条用例的关闭观察。
      t.mock.restoreAll()
      await restoreServer(servers)
    }
  })

  test('旧 stop 排空时启动新服务：旧登录被撤销，新会话保持有效且心跳正常', async (t) => {
    const servers = captureServers(t)
    const pending = await pendingLogin(t)
    let stream: IncomingMessage | undefined
    try {
      const stopping = srv.stop()
      await srv.start(0)
      port = srv.actualPort
      const current = await login()
      assert.equal(current.status, 200)
      pending.finish()
      const old = await pending.response
      await stopping
      assert.equal(old.status, 503)
      assert.equal(old.headers['set-cookie'], undefined)
      assert.equal(JSON.parse((await call({ path: '/api/me', cookie: current.cookie })).body).ok, true)
      assert.equal(srv.status.running, true)
      stream = await openEvents(current.cookie)
      const frames = eventFrames(stream)
      await frames.next()
      mock.timers.tick(25_000)
      assert.match(String((await frames.next()).value), /: ping/)
    } finally { pending.finish(); stream?.destroy(); await restoreServer(servers) }
  })

  test('被撤销启动的迟到 listening/error 不覆盖新一代状态或会话', async (t) => {
    await srv.stop()
    const servers = captureServers(t)
    try {
      const oldStart = srv.start(0)
      const oldStop = srv.stop()
      await srv.start(0)
      port = srv.actualPort
      const current = await login()
      assert.equal(current.status, 200)
      await Promise.all([oldStart, oldStop])
      const errorBefore = srv.status.lastError
      servers[0]!.emit('listening')
      servers[0]!.emit('error', new Error('synthetic stale lifecycle error'))
      assert.equal(srv.status.running, true)
      assert.equal(srv.status.lastError, errorBefore)
      assert.equal(servers[0]!.listening, false)
      assert.equal(servers[1]!.listening, true)
      assert.equal(JSON.parse((await call({ path: '/api/me', cookie: current.cookie })).body).ok, true)
    } finally { await restoreServer(servers) }
  })

  test('连续三次正常 stop/start：每次旧会话失效，新登录通过', async (t) => {
    const servers = captureServers(t)
    try {
      for (let i = 0; i < 3; i++) {
        const previous = await login()
        assert.equal(previous.status, 200)
        await srv.stop()
        assert.equal(srv.status.running, false)
        assert.equal(srv.status.sessions.length, 0)
        await srv.start(0)
        port = srv.actualPort
        assert.equal(JSON.parse((await call({ path: '/api/me', cookie: previous.cookie })).body).ok, false)
        assert.equal((await login()).status, 200)
      }
    } finally { await restoreServer(servers) }
  })

  test('普通 sync 一次开启一次关闭：登录正常，关闭后无监听或会话', async (t) => {
    await srv.stop()
    const servers = captureServers(t)
    try {
      saveRemote(h.db, { ...loadRemote(h.db), enabled: true, port: 0 })
      await srv.sync()
      port = srv.actualPort
      assert.equal(srv.status.running, true)
      assert.equal((await login()).status, 200)
      saveRemote(h.db, { ...loadRemote(h.db), enabled: false })
      await srv.sync()
      assert.equal(srv.status.running, false)
      assert.equal(srv.status.sessions.length, 0)
      assert.ok(servers.every(server => !server.listening))
    } finally { await restoreServer(servers) }
  })

  test('sync 开启、关闭、再开启交错：最后一代仍能正常登录', async (t) => {
    await srv.stop()
    const servers = captureServers(t)
    try {
      saveRemote(h.db, { ...loadRemote(h.db), enabled: true, port: 0 })
      const oldStart = srv.sync()
      saveRemote(h.db, { ...loadRemote(h.db), enabled: false })
      const oldStop = srv.sync()
      saveRemote(h.db, { ...loadRemote(h.db), enabled: true })
      await srv.sync()
      await Promise.all([oldStart, oldStop])
      port = srv.actualPort
      assert.equal(srv.status.running, true)
      assert.equal(servers.length, 2, '被关闭的启动与最新启动应分别管理')
      assert.equal(servers[0]!.listening, false)
      assert.equal(servers[1]!.listening, true)
      assert.equal((await login()).status, 200)
    } finally { await restoreServer(servers) }
  })

  test('当前启动遇到真实端口冲突：报告错误、清理状态并能再次开启', async (t) => {
    await srv.stop()
    const servers = captureServers(t)
    const blocker = createTcpServer()
    try {
      await new Promise<void>(done => blocker.listen(0, '127.0.0.1', done))
      const address = blocker.address()
      assert.ok(address && typeof address === 'object')
      await srv.start(address.port)
      assert.equal(srv.status.running, false)
      /* I5：原文进日志，状态字段只留中文人话，不带 EADDRINUSE 这类系统串 */
      assert.match(srv.status.lastError, /被别的程序占用/)
      assert.doesNotMatch(srv.status.lastError, /EADDRINUSE/)
      assert.ok(servers.every(server => !server.listening))
      assert.equal(srv.status.sessions.length, 0)
      await srv.start(0)
      port = srv.actualPort
      assert.equal(srv.status.lastError, '')
      assert.equal((await login()).status, 200)
    } finally {
      if (blocker.listening) await new Promise<void>(done => blocker.close(() => done()))
      await restoreServer(servers)
    }
  })
})

describe('状态可见（§10.5.7 —— 整张清单里性价比最高的一条）', () => {
  test('报得出在跑、端口、指纹、会话', async () => {
    await login()
    // 自己造一次失败，不靠前面的用例留下的账
    await call({ path: '/api/login', method: 'POST', body: JSON.stringify({ password: '错' }) })
    const st = srv.status
    assert.equal(st.running, true)
    assert.ok(st.fingerprint.includes(':'), '指纹要能显示给用户核对')
    assert.ok(st.sessions.length >= 1, '要看得见有几个会话')
    assert.ok(st.sessions[0]!.peer.length > 0, '要看得见对方是谁')
    assert.ok(st.lastAccessMs > 0, '要看得见最近什么时候被访问过')
    assert.ok(st.failedLogins > 0, '失败登录次数要留着 —— 那是被人试过的信号')
    srv.resetLoginBackoff()
  })

  test('**停掉之后所有会话立刻作废**', async () => {
    srv.resetLoginBackoff()
    const s = await login()
    assert.equal(s.status, 200)

    await srv.stop()
    assert.equal(srv.status.running, false)
    assert.equal(srv.status.sessions.length, 0)

    // 此处仅验证会话撤销；固定端口交接与正常重开由生命周期专项另外覆盖。
    await srv.start(0)
    port = srv.actualPort
    assert.ok(port > 0, '重起失败')
    const r = await call({
      path: '/api/rpc', method: 'POST', cookie: s.cookie, csrf: s.csrf,
      body: JSON.stringify({ method: 'items.counts', params: {} }),
    })
    assert.equal(r.status, 401, '关过一次就该谁都要重新登')
  })
})
