import { createServer, type Server, type IncomingMessage, type ServerResponse } from 'node:http'
import type { Socket } from 'node:net'
import { randomBytes } from 'node:crypto'
import { writeFile, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { RpcError } from '../errors.ts'
import { LoginBackoff } from '../remote/backoff.ts'
import { isLoopback, hostAllowed, originAbsent, tokenMatches } from './guards.ts'
import { READ_METHODS } from './reader.ts'
import { PHOTO_METHODS } from './photos.ts'
import { WRITE_METHODS } from './writer.ts'
import { MEMORY_METHODS } from './memory.ts'
import { NOTE_AGENT_METHODS } from './notes.ts'
import type { AgentAccessLog } from './types.ts'

export const MAX_BODY = 1024 * 1024
export const MAX_CONCURRENT = 8
export const MAX_EVENTS = 8

interface Options {
  stateDir: string
  dispatch(method: unknown, params: unknown, actor?: unknown): unknown
  revision(): number
  nowMs(): number
  onLog(log: AgentAccessLog): void
}

/** 只有两个固定路由，不接任何文件路径，也不转发主进程通用 RPC。 */
export class AgentServer {
  readonly #opts: Options
  readonly #backoff = new LoginBackoff()
  readonly #sockets = new Set<Socket>()
  readonly #events = new Set<ServerResponse>()
  #server: Server | null = null
  #token = ''
  #port = 0
  #active = 0
  #heartbeat: ReturnType<typeof setInterval> | null = null
  #closing = true

  constructor(opts: Options) { this.#opts = opts }
  get port(): number { return this.#port }

  async start(): Promise<void> {
    if (this.#server) return
    this.#closing = false
    this.#token = randomBytes(32).toString('base64url')
    this.#backoff.clear()
    const server = createServer({ maxHeaderSize: 16 * 1024 }, (req, res) => { void this.#handle(req, res) })
    this.#server = server
    server.requestTimeout = 15_000
    server.headersTimeout = 10_000
    server.timeout = 15_000
    server.maxConnections = 32
    server.on('connection', socket => {
      this.#sockets.add(socket)
      socket.on('close', () => this.#sockets.delete(socket))
    })
    const temp = join(this.#opts.stateDir, `agent-access.${process.pid}.${randomBytes(8).toString('hex')}.tmp`)
    try {
      await new Promise<void>((resolve, reject) => {
        const failed = (error: Error) => { reject(error) }
        server.once('error', failed)
        server.listen(0, '127.0.0.1', () => { server.off('error', failed); resolve() })
      })
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('监听失败')
      this.#port = address.port
      await writeFile(temp, JSON.stringify({ port: this.#port, token: this.#token, version: '0.1', pid: process.pid, startedAtMs: this.#opts.nowMs() }), { encoding: 'utf8', mode: 0o600, flag: 'wx' })
      await rename(temp, join(this.#opts.stateDir, 'agent-access.json'))
      this.#heartbeat = setInterval(() => {
        for (const res of this.#events) if (!res.write(': heartbeat\n\n')) res.destroy()
      }, 10_000)
      this.#heartbeat.unref()
    } catch (error) {
      try { await this.stop() } finally { await rm(temp, { force: true }) }
      throw error
    }
  }

  async stop(): Promise<void> {
    // 在第一个 await 前断开所有在途连接，关开关不能等 SSE 自己结束。
    this.#closing = true
    this.#token = ''
    if (this.#heartbeat) clearInterval(this.#heartbeat)
    this.#heartbeat = null
    for (const socket of this.#sockets) socket.destroy()
    this.#sockets.clear(); this.#events.clear()
    const server = this.#server
    this.#server = null; this.#port = 0
    try {
      if (server?.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    } finally {
      await rm(join(this.#opts.stateDir, 'agent-access.json'), { force: true })
    }
  }

  broadcast(): void {
    const data = `data: ${JSON.stringify({ revision: this.#opts.revision() })}\n\n`
    for (const res of this.#events) if (!res.write(data)) res.destroy()
  }

  async #handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const started = this.#opts.nowMs()
    let method = 'http', actor: AgentAccessLog['actor'] = {}, code = 'OK', counted = false
    const reply = (status: number, value: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'close' })
      res.end(JSON.stringify(value))
    }
    try {
      if (this.#closing) throw new RpcError('DISABLED', 'AI 工具接入已关闭')
      if (!isLoopback(req.socket.remoteAddress)) throw new RpcError('FORBIDDEN', '只允许本机连接')
      if (!hostAllowed(req.headers.host, this.#port)) throw new RpcError('BAD_HOST', 'Host 不允许')
      if (!originAbsent(req.headers.origin)) throw new RpcError('FORBIDDEN_ORIGIN', '不允许浏览器网页调用')
      const peer = req.socket.remoteAddress!
      if (this.#backoff.waitMs(peer, started)) throw new RpcError('RATE_LIMITED', '鉴权失败过于频繁，请稍后再试')
      if (!tokenMatches(req.headers.authorization, this.#token)) {
        this.#backoff.fail(peer, started)
        throw new RpcError('UNAUTHORIZED', '连接口令不正确')
      }
      this.#backoff.succeed(peer)
      if (req.method === 'GET' && req.url === '/events') {
        method = 'events'
        if (this.#events.size >= MAX_EVENTS) throw new RpcError('RATE_LIMITED', '订阅数已达上限')
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' })
        req.socket.setTimeout(0)
        res.write(`data: ${JSON.stringify({ revision: this.#opts.revision() })}\n\n`)
        this.#events.add(res)
        res.on('close', () => this.#events.delete(res))
        return
      }
      if (req.method !== 'POST' || req.url !== '/rpc') throw new RpcError('UNKNOWN_METHOD', '未知方法')
      if (this.#active >= MAX_CONCURRENT) throw new RpcError('RATE_LIMITED', '并发请求过多')
      this.#active++; counted = true
      if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type'] ?? '')) throw new RpcError('BAD_PARAMS', '只接收 JSON')
      if (Number(req.headers['content-length']) > MAX_BODY) throw new RpcError('BAD_PARAMS', '请求体超过 1 MB')
      const body = await this.#body(req)
      let parsed: unknown
      try { parsed = JSON.parse(body) } catch { throw new RpcError('BAD_PARAMS', 'JSON 格式不正确') }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new RpcError('BAD_PARAMS', '请求要求对象')
      const p = parsed as Record<string, unknown>
      // 未知方法内容也可能是事项文本；日志只保存已知方法名，其他统一记 unknown。
      method = typeof p.method === 'string' && ([...READ_METHODS, ...PHOTO_METHODS, ...WRITE_METHODS, ...MEMORY_METHODS, ...NOTE_AGENT_METHODS] as readonly string[]).includes(p.method) ? p.method : 'unknown'
      // actor 仅作为调用方声明记录，不当作身份或权限依据，也不拒绝其内容。
      if (p.actor && typeof p.actor === 'object' && !Array.isArray(p.actor)) {
        const a = p.actor as Record<string, unknown>
        for (const key of ['client', 'session', 'opId'] as const) if (typeof a[key] === 'string') actor[key] = a[key].slice(0, 200)
      }
      // 看图可等待缓存二十秒；其余请求沿用原空闲超时。
      if (p.method === 'photos.get') req.socket.setTimeout(30_000)
      const value = await this.#opts.dispatch(p.method, p.params ?? {}, p.actor)
      if (!this.#closing && !res.destroyed) reply(200, { ok: true, value })
    } catch (error) {
      const e = error instanceof RpcError ? error : new RpcError('INTERNAL', '内部错误')
      code = e.code
      const status = e.code === 'UNAUTHORIZED' ? 401 : e.code === 'RATE_LIMITED' ? 429
        : ['BAD_HOST', 'FORBIDDEN', 'FORBIDDEN_ORIGIN'].includes(e.code) ? 403 : e.code === 'INTERNAL' ? 500 : 400
      if (!res.destroyed && !res.headersSent) reply(status, { ok: false, code: e.code, message: e.message })
    } finally {
      if (counted) this.#active--
      this.#opts.onLog({ atMs: started, method, actor, durationMs: Math.max(0, this.#opts.nowMs() - started), code })
    }
  }

  #body(req: IncomingMessage): Promise<string> {
    return new Promise((resolve, reject) => {
      let size = 0
      const chunks: Buffer[] = []
      const timeout = setTimeout(() => { reject(new RpcError('BAD_PARAMS', '请求体读取超时')); req.destroy() }, 10_000)
      const cleanup = () => { clearTimeout(timeout); req.off('data', data); req.off('end', end); req.off('error', failed); req.off('aborted', aborted) }
      const failed = () => { cleanup(); reject(new RpcError('BAD_PARAMS', '请求体读取中断')) }
      const aborted = () => failed()
      const data = (chunk: Buffer) => {
        size += chunk.length
        if (size > MAX_BODY) { cleanup(); req.pause(); reject(new RpcError('BAD_PARAMS', '请求体超过 1 MB')); return }
        chunks.push(chunk)
      }
      const end = () => { cleanup(); resolve(Buffer.concat(chunks).toString('utf8')) }
      req.on('data', data); req.once('end', end); req.once('error', failed); req.once('aborted', aborted)
    })
  }
}
