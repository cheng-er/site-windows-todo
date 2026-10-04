/** 按窗口和请求 ID 隔离取消；信号经异步上下文到 core，不修改 RPC 参数。 */
import { withCaptureSignal } from '@core/capture/request-signal.ts'
export class CaptureAiRequests {
  #running = new Map<number, Map<string, AbortController>>()
  run<T>(senderId: number, requestId: string, action: () => Promise<T> | T): Promise<T> {
    const requests = this.#running.get(senderId) ?? new Map<string, AbortController>()
    this.#running.set(senderId, requests)
    for (const previous of requests.values()) previous.abort()
    requests.clear()
    const controller = new AbortController()
    requests.set(requestId, controller)
    return Promise.resolve().then(() => withCaptureSignal(controller.signal, action)).finally(() => {
      if (requests.get(requestId) === controller) requests.delete(requestId)
      if (!requests.size && this.#running.get(senderId) === requests) this.#running.delete(senderId)
    })
  }
  cancel(senderId: number, requestId?: string): void {
    const requests = this.#running.get(senderId)
    if (requestId) requests?.get(requestId)?.abort()
    else for (const controller of requests?.values() ?? []) controller.abort()
  }
}
