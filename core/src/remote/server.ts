/* 远程访问服务器 —— HTTPS ＋ SSE，同一个 bundle、同一份方法契约
 *
 * 裁定全文见 `docs/architecture/01-架构-进程分工与传输壳.md` §10.5。这里是它的实现。
 *
 * ## 三条贯穿全文的原则
 *
 * 1. **默认关闭，没口令不许开。** 一个没有口令的开放端口不能存在。
 * 2. **每一层守卫在 core 里都有纯函数版本并被测过**
 *    （`core/src/remote/guards.ts`）。写在 HTTP 处理函数里的判断基本没人测——
 *    要起服务器、要造请求，麻烦，于是就不测了。拆出去之后没有借口。
 * 3. **状态必须看得见**（§10.5.7）。一个你看不到状态的开着的端口，
 *    就是一个你会忘记它开着的端口。
 *
 * ## 为什么住在 core 而不是 main
 *
 * 它一行 Electron 都不用（`node:https` ＋ `node:fs` ＋ core 自己的东西）。
 * 放这儿是为了**能被 `node --test` 直接测**——
 * 这是整个项目里唯一一个对外开端口的面，不测等于没做。
 * 同样的理由 `sync/webdav.ts` 已经用过一次：那份也是网络 I/O 住在 core。
 *
 * main 负责的是「什么时候起它、起在哪个目录、状态推给谁」，那些还在 main。
 */

import { createServer, type Server } from 'node:https'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { readFileSync, existsSync, writeFileSync, mkdirSync, createReadStream } from 'node:fs'
import { join, extname, normalize, sep, resolve } from 'node:path'
import { networkInterfaces } from 'node:os'
import type { Db } from '../db.ts'
import type { Rpc } from '../rpc.ts'
import { RpcError } from '../errors.ts'
import { hostAllowed, isPrivatePeer, normalizeIp, originAllowed } from './guards.ts'
import { LoginBackoff } from './backoff.ts'
import { SessionStore, verifyPassword, safeEqual, type Session } from './session.ts'
import { certUsable, keyLoadable, makeSelfSigned, type SelfSigned } from './cert.ts'
import { loadRemote, canEnable } from './settings.ts'
import type { PhotoCacheService, PhotoCacheResult } from '../photo-cache.ts'

/** 请求体上限。RPC 参数再大也到不了 1MB；**不设上限等于给内存耗尽开门**。 */
const MAX_BODY = 1024 * 1024
/** 同时处理多少个请求。裁定（§10.5.4）：**已鉴权 RPC 不按次数限，限并发。** */
const MAX_INFLIGHT = 16
/** 同时几条 SSE。每条占一个 socket，反复重连的页面能把它耗光。 */
const MAX_STREAMS = 8
const HEARTBEAT_MS = 25_000
const COOKIE = 'gj_session'
const BACKSLASH = String.fromCharCode(92)

export interface RemoteStatus {
  running: boolean
  port: number
  /** 能连的地址，给设置页显示 */
  urls: string[]
  fingerprint: string
  sessions: { peer: string; sinceMs: number; lastSeenMs: number }[]
  lastAccessMs: number
  failedLogins: number
  lastError: string
}

export interface RemoteDeps {
  db: Db
  /**
   * **惰性取 rpc**。`Rpc` 的 Services 里有远程门面、门面又指回这个服务器——
   * 循环依赖。传一个取值函数比引一个注入容器便宜得多，
   * 而且它只在处理请求时被调，那时两边都建好了。
   */
  rpc: () => Rpc
  /** 渲染层静态文件目录（打包态在 asar 里） */
  webRoot: string
  /** 证书存哪儿 */
  stateDir: string
  /** 测试可收窄到环回；生产默认仍是显式 IPv4 0.0.0.0。 */
  listenHost?: '127.0.0.1'
  /** 本地受控照片缓存；远程只传 itemId/index，不能传引用或路径。 */
  photoCache?: PhotoCacheService
  onStatus?: (s: RemoteStatus) => void
}

/** 从创建起拥有实例；停止中的旧实例可以与新一代并存，资源各自结算。 */
interface RemoteInstance {
  server: Server
  generation: number
  phase: 'starting' | 'running' | 'stopping'
  port: number
  listenPhase: 'waiting' | 'pending' | 'settled'
  ready: Promise<void>
  settleReady: () => void
  started: Promise<void>
  stopped: Promise<void> | null
  timer: NodeJS.Timeout | null
}

export class RemoteServer {
  readonly #deps: RemoteDeps
  readonly #sessions = new SessionStore()
  readonly #backoff = new LoginBackoff()
  readonly #streams = new Map<ServerResponse, string>()
  readonly #instances = new Set<RemoteInstance>()
  #current: RemoteInstance | null = null
  #generation = 0
  #cert: SelfSigned | null = null
  #inflight = 0
  #lastAccessMs = 0
  #lastError = ''

  constructor(deps: RemoteDeps) { this.#deps = deps }

  get status(): RemoteStatus {
    const now = Date.now()
    const s = loadRemote(this.#deps.db)
    const running = this.#current?.phase === 'running'
    return {
      running,
      port: s.port,
      urls: running ? localIps().map(ip => `https://${ip}:${s.port}/`) : [],
      fingerprint: this.#cert?.fingerprint ?? '',
      sessions: this.#sessions.list(now)
        .map(x => ({ peer: x.peer, sinceMs: x.createdMs, lastSeenMs: x.lastSeenMs })),
      lastAccessMs: this.#lastAccessMs,
      failedLogins: this.#backoff.totalFails(now),
      lastError: this.#lastError,
    }
  }

  /** 按配置启停。配置变了调它就行，幂等。 */
  async sync(): Promise<void> {
    const s = loadRemote(this.#deps.db)
    const want = s.enabled && canEnable(s)
    if (want) await this.start(s.port)
    else await this.stop() // 启动中或旧实例排空中也必须关闭，不能只看 running。
  }

  /**
   * 停掉。**等 socket 真的关完再返回**——
   * 不等的话「关了再开」（换端口、改配置）会撞上 EADDRINUSE，
   * 而那个错误会以「远程打不开了」的形式出现在用户面前，跟原因毫无关系。
   */
  async stop(): Promise<void> {
    // 同步撤销这一代服务：读体或 scrypt 尚未完成的登录也不能再签发会话。
    this.#generation++
    for (const r of this.#streams.keys()) { try { r.end() } catch { /* 已经断了 */ } }
    this.#streams.clear()
    /* **关掉远程 = 所有会话立刻作废。** 不清的话重新打开时旧 cookie 还能用，
     * 而用户以为「我关过一次」等于「谁都得重新登」。 */
    this.#sessions.revokeAll()
    // 只等待本次关闭时已拥有的实例；随后新启动的资源不由旧 stop 撤销。
    await Promise.all([...this.#instances].map(instance => this.#closeInstance(instance)))
    this.#emit()
  }

  #closeInstance(instance: RemoteInstance): Promise<void> {
    if (instance.stopped) return instance.stopped
    instance.phase = 'stopping'
    if (instance.timer) { clearInterval(instance.timer); instance.timer = null }
    if (this.#current === instance) this.#current = null
    // 尚未调用 listen 的启动直接撤销，不等它所等待的旧实例，更不会反向等 started。
    if (instance.listenPhase === 'waiting') instance.settleReady()
    const close = (): Promise<void> => new Promise(done => instance.server.close(() => done()))
    // 已绑定的实例立即关闭；尚未绑定的等待 listen/error 结算，再关闭实际 socket。
    // ready 只表示底层监听结算，不等待 started，避免启动撤销互相等待。
    instance.stopped = (instance.server.listening ? close() : instance.ready.then(() => {
      if (instance.server.listening) return close()
    })).finally(() => { this.#instances.delete(instance) })
    return instance.stopped
  }

  /**
   * 清掉登录退避。
   *
   * **改口令之后要调**：退避记的是「有人拿错口令试了 N 次」，
   * 而口令刚换过，那 N 次针对的是一个已经不存在的口令——
   * 继续罚下去只会把刚设好口令的用户自己挡在门外 30 秒。
   */
  resetLoginBackoff(): void {
    this.#backoff.clear()
    this.#emit()
  }

  /** 变更广播：推给所有 SSE 订阅者。 */
  broadcast(revision: number): void {
    this.#writeStreams(`data: ${JSON.stringify({ revision })}\n\n`)
  }

  /** 起服务。**测试直接调它**，所以不是私有的。 */
  async start(port: number): Promise<void> {
    if (this.#current) { await this.#current.started; return }
    // 只等待仍可能绑定同端口的已撤销实例。已 close 的监听即使仍排空旧请求，也已释放端口。
    // 端口 0 由系统分别分配，不存在固定端口交接；等待只指向旧 stopped，不能反向等 started。
    const releasing = [...this.#instances].filter(old => port !== 0 && old.port === port
      && old.phase === 'stopping' && (old.listenPhase === 'pending' || old.server.listening)).map(old => old.stopped!)
    const ips = localIps()
    this.#cert = this.#loadOrMakeCert(ips)
    this.#lastError = ''

    const generation = ++this.#generation
    const server = createServer({ key: this.#cert.key, cert: this.#cert.cert },
      (req, res) => { void this.#handle(req, res, generation) })
    let resolveReady!: () => void
    const ready = new Promise<void>(done => { resolveReady = done })
    const settleReady = (): void => { instance.listenPhase = 'settled'; resolveReady() }
    const instance: RemoteInstance = { server, generation, phase: 'starting', port,
      listenPhase: 'waiting', ready, settleReady,
      started: ready, stopped: null, timer: null }
    this.#instances.add(instance)
    this.#current = instance
    instance.started = this.#finishStart(instance)
    server.once('listening', settleReady)
    server.once('close', settleReady)
    const onError = (e: Error): void => {
      settleReady()
      if (this.#current !== instance || instance.phase === 'stopping') return
      /* 端口被占是最常见的一种。**要说出来**——
       * 静默失败的话设置页显示「已开启」而实际没在听。 */
      /* 原文进日志，界面只拿到人话（I5）：EADDRINUSE 这类系统串不直接上屏 */
      this.#lastError = (e as NodeJS.ErrnoException).code === 'EADDRINUSE'
        ? `端口 ${instance.port} 被别的程序占用`
        : '服务没能启动'
      console.warn('remote: 监听失败：', e)
      void this.stop()
    }
    server.on('error', onError)

    if (releasing.length) await Promise.all(releasing)
    if (this.#current !== instance || instance.phase !== 'starting' || generation !== this.#generation) {
      settleReady()
      await instance.started
      return
    }
    try {
      /* **显式 IPv4。** 省掉 host 参数时 Node 监听 `::` 双栈：
       * ① 有全局 IPv6 地址的机器上端口会直通公网（IPv6 无 NAT）；
       * ② IPv4 客户端的 remoteAddress 变成 `::ffff:…`，白名单不归一就把所有人拒掉。
       * 写死 IPv4 一并解决两件事。 */
      instance.listenPhase = 'pending'
      server.listen(port, this.#deps.listenHost ?? '0.0.0.0')
    } catch (e) {
      onError(e as Error)
      await instance.started
      throw e
    }
    await instance.started
  }

  async #finishStart(instance: RemoteInstance): Promise<void> {
    await instance.ready
    if (this.#current !== instance || instance.phase !== 'starting'
      || instance.generation !== this.#generation || !instance.server.listening) {
      await this.#closeInstance(instance)
      return
    }
    instance.phase = 'running'
    instance.timer = setInterval(() => {
      if (this.#isActive(instance.generation)) this.#heartbeat()
    }, HEARTBEAT_MS)
    instance.timer.unref?.()
    this.#emit()
  }

  #isActive(generation: number): boolean {
    return generation === this.#generation && this.#current?.generation === generation
      && this.#current.phase === 'running'
  }

  /** 实际监听的端口。测试用 0 让系统分配，要问回来。 */
  get actualPort(): number {
    const a = this.#current?.server.address()
    return a && typeof a === 'object' ? a.port : 0
  }

  get fingerprint(): string { return this.#cert?.fingerprint ?? '' }
  /** 证书 PEM。目验脚本要拿它精确比对——**指纹的字符串格式各家不一**
   *  （Electron 给的是 `sha256/BASE64`，我们算的是冒号分隔十六进制），
   *  比 PEM 不吃这个亏。 */
  get certPem(): string { return this.#cert?.cert ?? '' }

  #heartbeat(): void {
    this.#writeStreams(': ping\n\n')
  }

  #pruneStreams(now: number): void {
    for (const [res, id] of this.#streams) {
      if (!this.#sessions.get(id, now)) {
        this.#streams.delete(res)
        res.end()
      }
    }
  }

  #writeStreams(data: string): void {
    this.#pruneStreams(Date.now())
    for (const res of this.#streams.keys()) {
      try { res.write(data) } catch { this.#streams.delete(res); res.destroy() }
    }
  }

  #loadOrMakeCert(ips: string[]): SelfSigned {
    const f = join(this.#deps.stateDir, 'remote-cert.json')
    let cur: SelfSigned | null = null
    try {
      const parsed = JSON.parse(readFileSync(f, 'utf8')) as SelfSigned
      if (keyLoadable(parsed.key)) cur = parsed
    } catch { /* 没有或坏了都当没有 */ }

    if (certUsable(cur, ips, Date.now())) return cur as SelfSigned

    /* 重新生成意味着**浏览器会重新报一次警**。这是预期行为：
     * 证书变了本来就该报警；客户端还需要重新核对身份。
     * 触发它的只有换网段（IP 变了）和到期，两者都不常见。 */
    const made = makeSelfSigned(ips, Date.now())
    try {
      mkdirSync(this.#deps.stateDir, { recursive: true })
      writeFileSync(f, JSON.stringify(made), 'utf8')
    } catch { /* 存不下就每次重新生成：功能仍可用，只是每次都报警 */ }
    return made
  }

  async #handle(req: IncomingMessage, res: ServerResponse, generation: number): Promise<void> {
    try {
      if (!this.#isActive(generation)) { deny(res, 503, 'remote stopped'); return }
      /* ── 第一道：来源必须是私网 ────────────────────────────
       * 挡的是公网直连（本来 NAT 也挡着）。**挡不住共享 Wi-Fi 上的人**——
       * 那一层靠口令 ＋ HTTPS ＋ 状态可见，见 §10.5.1。 */
      const peer = normalizeIp(req.socket.remoteAddress ?? undefined)
      if (!isPrivatePeer(peer)) { deny(res, 403, 'not a private peer'); return }

      /* ── 第二道：Host 必须是私网 IP 或精确 localhost ───────
       * 防 DNS rebinding；证书身份校验也提供保护，但不能假定
       * 所有客户端都正确验证证书，因此保留独立的 Host 检查。 */
      if (!hostAllowed(req.headers.host)) { deny(res, 421, 'bad host'); return }
      if (!originAllowed(req.headers.origin, req.headers.host)) { deny(res, 403, 'bad origin'); return }

      if (this.#inflight >= MAX_INFLIGHT) { deny(res, 503, 'busy'); return }
      this.#inflight++
      try {
        this.#lastAccessMs = Date.now()
        await this.#route(req, res, peer, generation)
      } finally { this.#inflight-- }
    } catch (e) {
      /* **内部细节绝不出门**：栈、路径、SQL 一律不回。 */
      void e
      if (!res.headersSent) deny(res, 500, 'internal')
    }
  }

  async #route(req: IncomingMessage, res: ServerResponse, peer: string, generation: number): Promise<void> {
    const url = new URL(req.url ?? '/', 'https://x')
    const path = url.pathname
    const session = this.#sessions.touch(cookieOf(req, COOKIE), Date.now())

    if (path === '/api/login' && req.method === 'POST') { await this.#login(req, res, peer, generation); return }
    if (path === '/api/logout' && req.method === 'POST') {
      if (session) {
        this.#sessions.revoke(session.id)
        for (const [stream, id] of this.#streams) {
          if (id === session.id) { this.#streams.delete(stream); stream.end() }
        }
      }
      res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`)
      json(res, 200, { ok: true })
      return
    }
    if (path === '/api/me') {
      json(res, 200, session ? { ok: true, csrf: session.csrf } : { ok: false })
      return
    }
    if (path === '/api/photos' || path.startsWith('/api/photos/')) {
      await this.#photo(req, res, path, session)
      return
    }
    if (path === '/api/rpc' && req.method === 'POST') { await this.#rpc(req, res, session); return }
    if (path === '/api/events') { this.#sse(req, res, session); return }

    this.#static(res, path)
  }

  async #login(req: IncomingMessage, res: ServerResponse, peer: string, generation: number): Promise<void> {
    const now = Date.now()
    const wait = this.#backoff.waitMs(peer, now)
    if (wait > 0) {
      /* **指数延迟而不是硬锁定**（§10.5.4）：硬锁会被坏掉的重试循环卡死，
       * 而那通常发生在你正好在工地要用的时候。 */
      res.setHeader('Retry-After', String(Math.ceil(wait / 1000)))
      json(res, 429, { error: `请等 ${Math.ceil(wait / 1000)} 秒再试` })
      return
    }

    const body = await readBody(req)
    if (!this.#isActive(generation)) { deny(res, 503, 'remote stopped'); return }
    if (body === null) { deny(res, 413, 'body too large'); return }
    let pw = ''
    try { pw = String((JSON.parse(body) as { password?: unknown }).password ?? '') } catch { /* 空口令必失败 */ }

    const s = loadRemote(this.#deps.db)
    const ok = !!s.passwordHash && await verifyPassword(pw, s.passwordHash)
    if (!this.#isActive(generation)) { deny(res, 503, 'remote stopped'); return }
    if (!ok) {
      this.#backoff.fail(peer, now)
      this.#emit()
      // 不区分「没设口令」和「口令错」——那是白送给攻击者的信息
      json(res, 401, { error: '口令不对' })
      return
    }

    this.#backoff.succeed(peer)
    const sess = this.#sessions.create(peer, now)
    res.setHeader('Set-Cookie',
      `${COOKIE}=${sess.id}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=43200`)
    this.#emit()
    json(res, 200, { ok: true, csrf: sess.csrf })
  }

  async #rpc(req: IncomingMessage, res: ServerResponse, session: Session | null): Promise<void> {
    if (!session) { json(res, 401, { error: '未登录' }); return }

    const body = await readBody(req)
    if (body === null) { deny(res, 413, 'body too large'); return }
    let msg: { method?: unknown; params?: unknown; requestId?: unknown }
    try { msg = JSON.parse(body) as typeof msg } catch { json(res, 400, { error: '不是合法 JSON' }); return }

    /* CSRF 票。`SameSite=Strict` 已经挡掉绝大部分，这一条是叠加的——
     * 裁定说「全要」，成本也就一个请求头。 */
    const token = req.headers['x-csrf']
    if (typeof token !== 'string' || !safeEqual(token, session.csrf)) {
      json(res, 403, { error: 'CSRF 校验失败' })
      return
    }

    try {
      /* **caller = 'remote'**：registry 里标 `local-only` 的方法在这里被拒。
       * 那份权限元数据 1b 就加了，这是它第一次真正起作用。 */
      const value = await this.#deps.rpc().dispatch(msg.method, msg.params, 'remote', msg.requestId)
      json(res, 200, { ok: true, value })
    } catch (e) {
      const code = e instanceof RpcError ? e.code : 'INTERNAL'
      const message = e instanceof RpcError ? e.message : '调用失败'
      json(res, 200, { ok: false, code, message })
    }
  }

  async #photo(
    req: IncomingMessage, res: ServerResponse, path: string, session: Session | null,
  ): Promise<void> {
    if (!session) { json(res, 401, { error: '未登录' }); return }
    if (req.method !== 'GET') { deny(res, 405, 'method not allowed'); return }
    const cache = this.#deps.photoCache
    if (!cache) { deny(res, 503, 'photo unavailable'); return }

    const parts = path.slice('/api/photos/'.length).split('/')
    if (parts.length !== 2 || !parts[0] || !/^\d+$/.test(parts[1] ?? '')) {
      deny(res, 400, 'bad photo selector')
      return
    }
    let itemId = ''
    try { itemId = decodeURIComponent(parts[0]!) } catch { deny(res, 400, 'bad photo selector'); return }
    const index = Number(parts[1])
    if (!Number.isSafeInteger(index) || index < 0 || itemId.length < 1 || itemId.length > 128
      || itemId.includes('/') || itemId.includes(BACKSLASH) || itemId.includes('\0')) {
      deny(res, 400, 'bad photo selector')
      return
    }

    const row = this.#deps.db.get<{ photos: string }>('SELECT photos FROM items WHERE id = ?', itemId)
    if (!row) { deny(res, 404, 'photo not found'); return }
    let photos: unknown
    try { photos = JSON.parse(row.photos) } catch { deny(res, 500, 'photo unavailable'); return }
    if (!Array.isArray(photos) || typeof photos[index] !== 'string') {
      deny(res, 404, 'photo not found')
      return
    }

    const result = await cache.ensure(photos[index] as string)
    if (result.status !== 'ready' || !result.path) {
      photoFailure(res, result)
      return
    }
    try {
      const stream = createReadStream(result.path)
      res.writeHead(200, {
        'Content-Type': result.mimeType ?? 'application/octet-stream',
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, max-age=300',
      })
      stream.on('error', () => { if (!res.headersSent) deny(res, 404, 'photo not found'); else res.destroy() })
      stream.pipe(res)
    } catch {
      deny(res, 404, 'photo not found')
    }
  }

  #sse(req: IncomingMessage, res: ServerResponse, session: Session | null): void {
    /* SSE 复用同一个 session cookie。理由是事实不是偏好：
     * **`EventSource` 根本不能设请求头**，cookie 是唯一选项。 */
    if (!session) { deny(res, 401, 'unauthorized'); return }
    // 第九个会话可能刚挤出旧会话；先释放失效流，不必等下一次心跳或广播。
    this.#pruneStreams(Date.now())
    if (this.#streams.size >= MAX_STREAMS) { deny(res, 503, 'too many streams'); return }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    })
    res.write(': open\n\n')
    this.#streams.set(res, session.id)
    const drop = (): void => { this.#streams.delete(res) }
    req.on('close', drop)
    res.on('close', drop)
    res.on('error', drop)
  }

  /**
   * 静态文件。**两道防穿越，复用照片协议那一套**（§10.3）：
   * 先拒可疑字符，再 resolve 之后比前缀（且前缀带分隔符）。
   */
  #static(res: ServerResponse, path: string): void {
    const rootAbs = resolve(this.#deps.webRoot)
    let rel: string
    try { rel = decodeURIComponent(path).replace(/^\/+/, '') || 'index.html' }
    catch { deny(res, 400, 'bad path'); return }

    /* 反斜杠一律拒 —— 和照片守卫同一个理由：
     * 按正斜杠切段的检查看不见它，而 Windows 的 path 把它当分隔符。
     * 那个洞在照片那边是实测踩出来的，不是理论担心。 */
    if (rel.includes(BACKSLASH) || rel.includes('\0')) { deny(res, 400, 'bad path'); return }

    const abs = resolve(join(rootAbs, normalize(rel)))
    if (abs !== rootAbs && !abs.startsWith(rootAbs + sep)) { deny(res, 403, 'outside root'); return }

    if (!existsSync(abs)) {
      /* **未知路径重定向到根，而不是直接回 index.html。**
       *
       * 打包产物里的资源引用是相对路径（`./assets/…`）——那是 Electron 用
       * `file://` 加载所必需的。于是在 `/foo/bar` 上回 index.html 的话，
       * 浏览器会去要 `/foo/assets/…`，全 404，页面白屏。
       *
       * 重定向让浏览器从根重新加载，相对路径就对了。
       * 这个应用的界面状态不走 URL，所以丢掉路径没有任何损失。 */
      if (path !== '/') { res.writeHead(302, { Location: '/' }); res.end(); return }
      deny(res, 404, 'not found')
      return
    }
    sendFile(res, abs)
  }

  #emit(): void { this.#deps.onStatus?.(this.status) }
}

/* ── 小工具 ───────────────────────────────────────────────── */

/** 本机的私网 IPv4。**只要 IPv4**——理由见 `start` 里的注释。 */
export function localIps(): string[] {
  const out: string[] = []
  for (const list of Object.values(networkInterfaces())) {
    for (const n of list ?? []) {
      if (n.family === 'IPv4' && !n.internal && isPrivatePeer(n.address)) out.push(n.address)
    }
  }
  return out
}

function cookieOf(req: IncomingMessage, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=')
    if (k === name) return v.join('=')
  }
  return undefined
}

/** 读请求体，超过上限直接断——**边读边数，不是读完再判**。 */
function readBody(req: IncomingMessage): Promise<string | null> {
  return new Promise((done) => {
    let n = 0
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => {
      n += c.length
      if (n > MAX_BODY) { req.destroy(); done(null); return }
      chunks.push(c)
    })
    req.on('end', () => done(Buffer.concat(chunks).toString('utf8')))
    req.on('error', () => done(null))
  })
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.woff2': 'font/woff2',
}

function sendFile(res: ServerResponse, abs: string): void {
  try {
    const body = readFileSync(abs)
    res.writeHead(200, {
      'Content-Type': MIME[extname(abs).toLowerCase()] ?? 'application/octet-stream',
      /* 远程页面不许被别人嵌进 iframe，也不许猜类型。 */
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
    })
    res.end(body)
  } catch {
    deny(res, 404, 'not found')
  }
}

function json(res: ServerResponse, code: number, body: unknown): void {
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
  })
  res.end(JSON.stringify(body))
}

/** 拒绝。**只回一个短句**，不带任何内部细节。 */
function deny(res: ServerResponse, code: number, why: string): void {
  res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8' })
  res.end(why)
}

/* 失败体与本机 `photo://` 协议**保持同一个形状**（`main/src/photo-protocol.ts`）。
 * renderer 那边只写一套解析：两条取图路径给出的失败原因必须一样，
 * 否则远程页会退化成「都显示缺失」——那正是本次要修的毛病。 */
function photoFailure(res: ServerResponse, result: PhotoCacheResult): void {
  const code = result.status === 'missing' ? 404 : result.status === 'unsupported' ? 415 : 503
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify({ status: result.status, code: result.code, message: result.message }))
}
