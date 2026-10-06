/** 可注入的退出闸；不依赖 Electron。占位同步开始，所有结束路径都释放。 */
export function createUpgradeExitGuard(notify: (message: string) => void) {
  let running = 0
  return {
    async run<T>(action: () => Promise<T>): Promise<T> {
      running++
      try { return await action() }
      finally { running-- }
    },
    intercept(event: { preventDefault: () => void }): boolean {
      if (running === 0) return false
      event.preventDefault()
      notify('正在升级，请稍候')
      return true
    },
  }
}
