/* 假 WebDAV 服务器 —— **真的 HTTP 服务器**，不是把 fetch 换掉
 *
 * 为什么不 mock fetch：
 *   mock 掉之后测不到超时、重试、状态码、Basic auth 这些真正容易错的地方，
 *   测出来的只是「我写的调用顺序和我以为的一样」。
 *
 * 用 `node:http`，零依赖。
 */

import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

export interface FakeDav {
  baseUrl: string
  /** 服务器上的文件。测试直接读写它来摆场景。 */
  files: Map<string, string>
  /** 收到的请求流水，用来断言「有没有真的写过」 */
  log: { method: string; path: string; auth: string | undefined; bodyLen: number }[]
  /** 下一次（或接下来 n 次）请求强制返回这个状态码 */
  failNext(status: number, times?: number): void
  /** 下一次请求挂住不响应，用来验超时 */
  hangNext(ms: number): void
  /**
   * 清空文件、流水**以及未用完的强制状态**。
   *
   * 最后那半句是踩出来的：`failNext(403, 5)` 若只被用掉 1 次，
   * 剩下 4 次会泄漏到后续测试里，表现为一串莫名其妙的 403。
   * 排查时很容易以为是产品 bug —— 实际是测试之间没隔离干净。
   */
  reset(): void
  close(): Promise<void>
}

export async function startFakeDav(): Promise<FakeDav> {
  const files = new Map<string, string>()
  const log: FakeDav['log'] = []
  let forced: { status: number; times: number } | null = null
  let hang = 0

  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', c => chunks.push(c as Buffer))
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8')
      const path = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname)
      log.push({
        method: req.method ?? '?', path,
        auth: req.headers.authorization,
        bodyLen: body.length,
      })

      if (hang > 0) {
        const ms = hang; hang = 0
        setTimeout(() => { res.writeHead(200); res.end('') }, ms)
        return
      }
      if (forced && forced.times > 0) {
        forced.times--
        const s = forced.status
        if (forced.times === 0) forced = null
        res.writeHead(s); res.end('forced')
        return
      }

      // 最小的 Basic auth：没带头就 401
      if (!req.headers.authorization?.startsWith('Basic ')) {
        res.writeHead(401); res.end('need auth'); return
      }

      if (req.method === 'GET') {
        const v = files.get(path)
        if (v === undefined) { res.writeHead(404); res.end('not found'); return }
        res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(v); return
      }
      if (req.method === 'PUT') {
        files.set(path, body)
        res.writeHead(201); res.end(''); return
      }
      res.writeHead(405); res.end('')
    })
  })

  await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
  const port = (server.address() as AddressInfo).port

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    files, log,
    reset() { files.clear(); log.length = 0; forced = null; hang = 0 },
    failNext(status, times = 1) { forced = { status, times } },
    hangNext(ms) { hang = ms },
    close: () => new Promise<void>(r => server.close(() => r())),
  }
}
