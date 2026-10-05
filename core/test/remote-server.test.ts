/* 远程服务器 —— 端到端，对着真的 HTTPS 服务器打
 *
 * 这是整个项目里**唯一一个对外开端口的面**。守卫的纯函数版本已经单测过了
 * （`remote-guards.test.ts`），但那证明不了「守卫真的挂在请求路径上」——
 * 一个忘了调 `hostAllowed` 的 handler 能通过所有纯函数测试。
 *
 * 所以这一组起真服务器、发真请求，验的是**装配**而不是逻辑。
 */

import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { request as httpsRequest } from 'node:https'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { makeHarness } from './helpers.ts'
import { RemoteServer } from '../src/remote/server.ts'
import { saveRemote } from '../src/remote/settings.ts'
import { hashPassword } from '../src/remote/session.ts'
import { PhotoCacheService } from '../src/photo-cache.ts'

const PW = '工地口令-测试'

let dir: string
let srv: RemoteServer
let port = 0
let h: ReturnType<typeof makeHarness>

before(async () => {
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
  await srv.stop()
  rmSync(dir, { recursive: true, force: true })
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
      headers: {
        Host: opts.host ?? `127.0.0.1:${port}`,
        ...(opts.origin ? { Origin: opts.origin } : {}),
        ...(opts.cookie ? { Cookie: opts.cookie } : {}),
        ...(opts.csrf ? { 'X-CSRF': opts.csrf } : {}),
        ...(opts.body ? { 'Content-Type': 'application/json' } : {}),
      },
    }, res => {
      const chunks: Buffer[] = []
      res.on('data', c => { chunks.push(Buffer.from(c)) })
      res.on('end', () => {
        const bytes = Buffer.concat(chunks)
        done({ status: res.statusCode ?? 0, body: bytes.toString(), bytes, headers: res.headers })
      })
    })
    req.on('error', fail)
    if (opts.body) req.write(opts.body)
    req.end()
  })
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
    await new Promise<void>((done) => {
      const req = request({ host: '127.0.0.1', port, path: '/', timeout: 2000 }, res => {
        // TLS 服务器收到明文请求要么断开要么回 400，绝不会 200
        assert.notEqual(res.statusCode, 200)
        done()
      })
      req.on('error', () => done())     // 直接断开也是对的
      req.on('timeout', () => { req.destroy(); done() })
      req.end()
    })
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

  test('**登录后订阅得到，广播真的送达**', async () => {
    /* 这条是远程界面的命脉：本机改一条，远程页面靠这个信号重拉。
     * 不测的话，`broadcast()` 忘了接进 rpc 的 onChange 也不会有人发现——
     * 远程页面就只是「不自动刷新」，看着像慢，不像坏。 */
    srv.resetLoginBackoff()
    const s = await login()
    assert.equal(s.status, 200)

    const got = await new Promise<number>((done, fail) => {
      const req = httpsRequest({
        host: '127.0.0.1', port, path: '/api/events', method: 'GET',
        rejectUnauthorized: false,
        headers: { Host: `127.0.0.1:${port}`, Cookie: s.cookie },
      }, res => {
        assert.equal(res.statusCode, 200)
        assert.match(String(res.headers['content-type']), /event-stream/)
        let buf = ''
        res.on('data', c => {
          buf += String(c)
          const m = /data: (\{.*?\})/.exec(buf)
          if (m) { res.destroy(); done((JSON.parse(m[1]!) as { revision: number }).revision) }
        })
        // 连上之后再广播，否则可能先于订阅发生
        setTimeout(() => srv.broadcast(42), 100)
      })
      req.on('error', fail)
      req.end()
      setTimeout(() => fail(new Error('等了 3 秒没收到广播')), 3000)
    })
    assert.equal(got, 42)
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

    /* 重起在一个新端口。**同端口立刻重起是另一回事**——
     * `stop()` 已经等 socket 关完，但系统的 TIME_WAIT 仍可能咬一下，
     * 那属于运行环境，不该混进这条用例要证明的事。 */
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
