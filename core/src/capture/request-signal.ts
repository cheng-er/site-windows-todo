/** IPC 的取消信号只存在于本次异步调用上下文，不进入 RPC 业务参数。 */
import { AsyncLocalStorage } from 'node:async_hooks'
const signals = new AsyncLocalStorage<AbortSignal>()
export const withCaptureSignal = <T>(signal: AbortSignal, run: () => T): T => signals.run(signal, run)
export const captureSignal = (): AbortSignal | undefined => signals.getStore()
