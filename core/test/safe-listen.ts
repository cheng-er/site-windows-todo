import { once } from 'node:events'
import type { Server } from 'node:net'

// WHATWG Fetch §2.9 的完整 bad port 表（包括 0）；仅检查实际分配的端口。
// https://fetch.spec.whatwg.org/#port-blocking
const FETCH_BAD_PORTS = new Set([
  0, 1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53,
  69, 77, 79, 87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117,
  119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465, 512, 513, 514,
  515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989,
  990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061,
  6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080,
])
const MAX_LISTEN_ATTEMPTS = 20

/** 一次分配应持有监听资源，close 完成后才可重新分配。 */
export interface PortAllocator {
  listen(): Promise<number>
  close(): Promise<void>
}

function allocatorFor(server: Server): PortAllocator {
  return {
    async listen() {
      server.listen(0, '127.0.0.1')
      await once(server, 'listening')
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('测试服务未分配 TCP 端口')
      return address.port
    },
    close: () => new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve())
    }),
  }
}

export async function listenOnFetchSafePort(
  server: Server, allocator: PortAllocator = allocatorFor(server),
): Promise<number> {
  let lastPort = 0
  for (let attempt = 0; attempt < MAX_LISTEN_ATTEMPTS; attempt++) {
    lastPort = await allocator.listen()
    if (!FETCH_BAD_PORTS.has(lastPort)) return lastPort
    // 等待当前监听真正关闭，再请求新的随机端口；返回的可用端口持续由服务持有。
    await allocator.close()
  }
  throw new Error(`${MAX_LISTEN_ATTEMPTS} 次监听后仍无 Fetch 可用端口，最后禁用端口：${lastPort}`)
}
