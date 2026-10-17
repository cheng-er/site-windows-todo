/* AppClient —— renderer 唯一依赖的接口
 *
 * `docs/architecture/01-架构-进程分工与传输壳.md` §2.1：本机走 IPC、远程走网络，是两条物理链路，共享不了。
 * 两端共享的是**方法契约 · 运行时 schema · handler registry · service**。
 * 所以 renderer 只认下面这个接口，桌面注入 IPC adapter，远程（阶段 4）注入 HTTPS adapter。
 *
 * 不这么做，阶段 4 接 HTTP 时 renderer 要二次改造——那正是旧版
 * Hybrid（本机）＋ Blazor Server（远程）双模式的老路。
 *
 * 本文件**不 import electron，也不 import 任何浏览器 API**，所以能脱离两者单测。
 */

import type { RpcErrorCode } from './errors.ts'   // 不从 rpc.ts 取：那条链会把 db 层拖进 renderer

/** 传输层。IPC / HTTP 各实现一个，client 不关心是哪个。 */
export interface Transport {
  send(method: string, params: unknown, requestId?: string): Promise<unknown>
  /** 订阅变更通知；可选的重订阅信号表示传输曾中断、需要全量对账。返回退订函数。 */
  onChange(cb: (revision: number) => void, onResubscribe?: () => void): () => void
}

/** 从 main 传回来的错误。**只有码是稳定的**，message 仅供人看。 */
export class ClientError extends Error {
  readonly code: RpcErrorCode
  constructor(code: RpcErrorCode, message: string) {
    super(message)
    this.code = code
    this.name = 'ClientError'
  }
}

export interface AppClient {
  request<T = unknown>(method: string, params?: unknown): Promise<T>
  /** 写方法用。自动带幂等键，网络抖动或用户连点不会写两次。 */
  mutate<T = unknown>(method: string, params?: unknown): Promise<T>
  /**
   * 订阅「缓存已失效」。回调收到 `stale` 就该重拉。
   * 返回退订函数——**组件卸载时必须调**，否则订阅会越积越多。
   */
  subscribe(cb: (reason: StaleReason, revision?: number) => void): () => void
  /** 窗口重新聚焦、网络恢复之类的时机手动触发一次全量重拉 */
  invalidate(reason?: StaleReason): void
}

export type StaleReason =
  /** 收到了连续的 revision，正常增量 */
  | 'change'
  /** revision 跳号——中间漏了通知，必须全量重拉 */
  | 'gap'
  /** 订阅刚建立或重连，本地状态可能已经旧了 */
  | 'resubscribe'
  /** 调用方主动要求（窗口聚焦等） */
  | 'manual'

let seq = 0
const newRequestId = (): string =>
  `r${Date.now().toString(36)}-${(seq++).toString(36)}`

export function createClient(transport: Transport): AppClient {
  const subs = new Set<(r: StaleReason, revision?: number) => void>()

  /* 上一次见到的 revision。
   * 广播**只是提示，不是事实源**（§3.3）——它可能丢、可能乱序、
   * 也可能在 renderer 忙的时候被合并掉。所以这里只用它判断
   * 「有没有漏」，漏了就升级成全量重拉，而不是拿它去打补丁。 */
  let lastRevision = 0
  let started = false

  /** 单个订阅者的异常隔离。**所有**调用订阅者的地方都要过这里。 */
  const guard = (cb: (r: StaleReason, revision?: number) => void, reason: StaleReason, revision?: number): void => {
    try { cb(reason, revision) } catch { /* 一个订阅者炸了不该拖累其他人 */ }
  }

  const fanout = (reason: StaleReason, revision?: number): void => {
    for (const cb of subs) guard(cb, reason, revision)
  }

  const onRevision = (rev: number): void => {
    const expected = lastRevision + 1
    const reason: StaleReason = lastRevision === 0 || rev === expected ? 'change' : 'gap'
    lastRevision = rev
    // 兼容原来的单参数订阅者；gap 仍由 reason 表达。手动失效不伪造版本。
    fanout(reason, rev)
  }

  let stop: (() => void) | null = null

  const ensureStarted = (): void => {
    if (started) return
    started = true
    stop = transport.onChange(onRevision, () => {
      lastRevision = 0
      fanout('resubscribe')
    })
  }

  return {
    async request<T>(method: string, params: unknown = {}): Promise<T> {
      return await transport.send(method, params) as T
    },

    async mutate<T>(method: string, params: unknown = {}): Promise<T> {
      // 幂等键在这里生成而不是在调用点：忘记传的话防重就白做了
      return await transport.send(method, params, newRequestId()) as T
    },

    subscribe(cb) {
      ensureStarted()
      subs.add(cb)
      /* 刚订阅上就先要求一次全量——订阅建立之前发生的变更没人告诉你，
       * 假设「订阅上了就同步了」是这类设计最常见的洞。
       *
       * 这一次也必须走异常隔离：直接 `cb(...)` 的话，订阅者抛异常会把
       * subscribe() 本身炸掉。放在 React 里就是组件挂载直接崩，
       * 而且崩的位置在 useEffect 而不是出错的那个回调里，很难看出是谁的问题。 */
      guard(cb, 'resubscribe')
      return () => {
        subs.delete(cb)
        if (subs.size === 0) {
          stop?.()
          stop = null
          started = false
          /* 重置 revision：下次订阅时无从判断中间漏了多少，
           * 一律当作要全量重拉，别拿一个陈旧的基准去比。 */
          lastRevision = 0
        }
      }
    },

    invalidate(reason = 'manual') {
      fanout(reason)
    },
  }
}
