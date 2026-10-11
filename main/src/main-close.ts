import type { UiPrefs } from './ui-state.ts'

/** 已过升级 close 守卫后调用；quit 与托盘共用同一退出入口，仍触发 before-quit。 */
export function handleMainClose(event: { preventDefault(): void }, deps: {
  quitting: boolean
  closeAction: UiPrefs['closeAction']
  canHideToTray: boolean
  hide(): void
  quit(): void
}): void {
  if (deps.quitting) return
  if (deps.closeAction === 'quit') {
    event.preventDefault()
    deps.quit()
    return
  }
  if (!deps.canHideToTray) return
  event.preventDefault()
  deps.hide()
}
