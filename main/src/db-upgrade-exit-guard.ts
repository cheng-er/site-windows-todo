/** 可注入的退出闸；不依赖 Electron。占位同步开始，所有结束路径都释放。 */
import { performance } from 'node:perf_hooks'

export const UPGRADE_FORCE_EXIT_MS = 10 * 60 * 1000

export function createUpgradeExitGuard(notify: (message: string) => void, now = () => performance.now()) {
  let running = 0
  let startedAt = 0
  let forced = false
  const canForceQuit = () => !forced && running > 0 && now() - startedAt > UPGRADE_FORCE_EXIT_MS
  return {
    canForceQuit,
    /* 「重新启动」要拒在升级进行中——与拦截关闭同一道口子。 */
    isRunning: () => running > 0,
    async run<T>(action: () => Promise<T>): Promise<T> {
      if (running === 0) startedAt = now()
      running++
      try { return await action() }
      finally { running-- }
    },
    forceQuit(quit: () => void): boolean {
      if (!canForceQuit()) return false
      forced = true
      quit()
      return true
    },
    intercept(event: { preventDefault: () => void }): boolean {
      if (forced || running === 0) return false
      event.preventDefault()
      notify('正在升级，请稍候')
      return true
    },
  }
}

/** 「重新启动」的门面实现：升级进行中必须拒（与拦截关闭同一道闸）；
 *  其余时候 relaunch + quit。返回形状给 IPC 壳层翻成响应。 */
export function upgradeAwareRelaunch(
  guard: { isRunning(): boolean }, relaunch: () => void, quit: () => void,
): { relaunched: boolean } {
  if (guard.isRunning()) return { relaunched: false }
  relaunch()
  quit()
  return { relaunched: true }
}
