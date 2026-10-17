/** Keep the first painted second free; hidden windows still get a tray within 1.5s. */
export function scheduleStartupWork(opts: {
  background: () => void
  check: () => void
  idle: () => boolean
}): { ready(ok: boolean): void; painted(): void; dispose(): void } {
  let ready: boolean | undefined, due = false, started = false, painted = false, disposed = false
  let checkTimer: ReturnType<typeof setTimeout> | undefined
  let backgroundTimer: ReturnType<typeof setTimeout>
  const runBackground = (): void => {
    due = true
    if (disposed || started || ready !== true) return
    started = true
    opts.background()
  }
  const runCheck = (): void => {
    if (disposed) return
    if (ready === undefined || !opts.idle()) {
      checkTimer = setTimeout(runCheck, 1000)
      return
    }
    opts.check()
  }
  backgroundTimer = setTimeout(runBackground, 1500)
  return {
    ready(ok) { ready = ok; if (due) runBackground() },
    painted() {
      if (disposed || painted) return
      painted = true
      // A received frame takes precedence over the no-frame fallback.
      if (!started) {
        clearTimeout(backgroundTimer)
        due = false
        // Leave a small margin for timer granularity and cross-process clock alignment.
        backgroundTimer = setTimeout(runBackground, 1050)
      }
      checkTimer = setTimeout(runCheck, 30_000)
    },
    dispose() { disposed = true; clearTimeout(backgroundTimer); clearTimeout(checkTimer) },
  }
}
