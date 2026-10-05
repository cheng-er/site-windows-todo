/** 按窗口和方法隔离在途请求，按请求 ID 取消；信号经异步上下文到 core。 */
import { withCaptureSignal } from '@core/capture/request-signal.ts'
import { RpcError } from '@core/errors.ts'
export class CaptureAiRequests {
  #running = new Map<number, Map<string, { requestId: string; controller: AbortController }>>()
  #cancellingWindows = new Set<number>()
  run<T>(senderId: number, requestId: string, action: () => Promise<T> | T, method: string): Promise<T> {
    const requests = this.#running.get(senderId) ?? new Map<string, { requestId: string; controller: AbortController }>()
    if ([...requests].some(([activeMethod, active]) => activeMethod !== method && active.requestId === requestId)) {
      return Promise.reject(new RpcError('BAD_PARAMS', '请求编号已被另一方法使用'))
    }
    const previous = requests.get(method)
    const controller = new AbortController()
    requests.set(method, { requestId, controller })
    this.#running.set(senderId, requests)
    // 先占住新编号再通知旧任务；同步重入只能看到最新登记，不能把它挂回旧表。
    if (this.#cancellingWindows.has(senderId)) this.cancel(senderId, requestId)
    previous?.controller.abort()
    return Promise.resolve().then(() => withCaptureSignal(controller.signal, action)).finally(() => {
      if (requests.get(method)?.controller === controller) requests.delete(method)
      if (!requests.size && this.#running.get(senderId) === requests) this.#running.delete(senderId)
    })
  }
  cancel(senderId: number, requestId?: string): void {
    const requests = this.#running.get(senderId)
    if (!requests) return
    const wholeWindow = !requestId, alreadyCancelling = this.#cancellingWindows.has(senderId)
    if (wholeWindow) this.#cancellingWindows.add(senderId)
    try {
      const controllers: AbortController[] = []
      for (const [method, running] of requests) {
        if (!requestId || running.requestId === requestId) {
          requests.delete(method)
          controllers.push(running.controller)
        }
      }
      // 先释放登记，再通知取消；整窗 abort 回调中重入的新任务也立即中止。
      if (!requests.size) this.#running.delete(senderId)
      controllers.forEach(controller => controller.abort())
    } finally {
      if (wholeWindow && !alreadyCancelling) this.#cancellingWindows.delete(senderId)
    }
  }
}
