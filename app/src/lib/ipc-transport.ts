/* Transport 适配器：Electron IPC
 *
 * `设计\01-架构` §2.1：renderer 只依赖 `AppClient`，
 * 桌面注入这个适配器，远程（阶段 4）注入 HTTPS ＋ event-stream 适配器。
 * **换传输时只改这一个文件，组件一行不动。**
 *
 * 它的职责只有一件：把 preload 的信封还原成正常的 Promise 语义
 * （成功 resolve、失败 throw 一个带稳定 code 的错误）。
 * 为什么 preload 传信封而不直接抛：contextBridge 跨边界会丢掉
 * Error 的自定义属性，稳定错误码只能装在普通对象里过去。
 */

import { ClientError, type Transport } from '@core/client.ts'
import type { RpcErrorCode } from '@core/errors.ts'

type Envelope =
  | { ok: true; value: unknown }
  | { ok: false; code: string; message: string }

interface Bridge {
  request(method: string, params: unknown, requestId?: string): Promise<Envelope>
  subscribe(cb: (revision: number) => void): () => void
  onFocusItem?(cb: (itemId: string) => void): () => void
  onQuickAdd?(cb: () => void): () => void
  onUiWarning?(cb: (message: string) => void): () => void
}

declare global {
  interface Window { api?: Bridge }
}

/** 在 Electron 里跑吗。浏览器里打开原型时为 false（阶段 4 会走 HTTP 适配器）。 */
export const hasBridge = (): boolean => typeof window !== 'undefined' && !!window.api

/**
 * 订阅「请定位到这一条」（点了提醒通知之后 main 发来的）。
 *
 * 不在 `AppClient` 上：那个接口是**数据通道**，
 * 这条是**桌面壳特有的指令**，远程浏览器根本没有对应物。
 * 混进去会让阶段 4 的 HTTP 适配器被迫实现一个它没有的东西。
 */
export function onFocusItem(cb: (itemId: string) => void): () => void {
  const api = window.api
  if (!api?.onFocusItem) return () => {}
  return api.onFocusItem(cb)
}

/** 全局快捷键 `Ctrl+Alt+N`。没有桥（浏览器预览态）时返回一个空退订函数。 */
export function onQuickAdd(cb: () => void): () => void {
  const api = window.api
  if (!api?.onQuickAdd) return () => {}
  return api.onQuickAdd(cb)
}

/** 运行期间界面偏好写盘失败（B6）。桌面壳特有，同 onFocusItem 不进 AppClient。 */
export function onUiWarning(cb: (message: string) => void): () => void {
  const api = window.api
  if (!api?.onUiWarning) return () => {}
  return api.onUiWarning(cb)
}

export function createIpcTransport(): Transport {
  const api = window.api
  if (!api) throw new Error('没有 contextBridge —— 这不是在 Electron 里跑')

  return {
    async send(method, params, requestId) {
      const env = await api.request(method, params, requestId)
      if (env.ok) return env.value
      throw new ClientError(env.code as RpcErrorCode, env.message)
    },
    onChange(cb) {
      return api.subscribe(cb)
    },
  }
}
