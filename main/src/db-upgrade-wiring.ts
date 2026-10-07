import type { DatabaseUpgradeBlock, DatabaseUpgradeResult } from '../../core/src/db-upgrade-result.ts'
import { upgradeAndRelaunch } from './db-upgrade.ts'
import type { createUpgradeExitGuard } from './db-upgrade-exit-guard.ts'

type Guard = ReturnType<typeof createUpgradeExitGuard>
type ExitEvent = { preventDefault(): void }

/** 三处主进程接线集中在可注入边界，测试走同一条调用链。 */
export function wireDatabaseUpgrade(run: () => Promise<DatabaseUpgradeResult>, guard: Guard,
  lifecycle: Parameters<typeof upgradeAndRelaunch>[1], onBlocked: (block: DatabaseUpgradeBlock) => void) {
  return upgradeAndRelaunch(() => guard.run(async () => {
    const result = await run()
    if (result.blocked) onBlocked(result.blocked)
    return result
  }), lifecycle)
}

export function installUpgradeCloseGuard(window: { on(name: 'close', listener: (event: ExitEvent) => void): unknown },
  guard: Guard, close: (event: ExitEvent) => void): void {
  window.on('close', event => {
    if (guard.intercept(event)) return
    close(event)
  })
}

export function openWithUpgradeBlock<T>(block: DatabaseUpgradeBlock | undefined, open: () => T): T {
  if (block) throw new Error(block.message)
  return open()
}
