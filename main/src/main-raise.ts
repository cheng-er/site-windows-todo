/** 主窗唤起的唯一截图守卫。框选进行中不显示主窗，只把焦点还给框选窗。 */

export interface MainRaiseHost {
  isSelecting(): boolean
  refocusSelectors(): void
  present(): void
}

export interface RaiseWindow {
  isDestroyed(): boolean
  webContents: {
    isLoading(): boolean
    once(event: 'did-finish-load', cb: () => void): void
  }
}

let host: MainRaiseHost | null = null

export function bindMainRaise(next: MainRaiseHost | null): void {
  host = next
}

/** 截图框选中拦截。返回 true 表示已经 refocus，调用方不得再 show、hide 或 focus 主窗。 */
export function interceptMainRaise(): boolean {
  if (!host?.isSelecting()) return false
  host.refocusSelectors()
  return true
}

export function showMainWindow(): boolean {
  if (interceptMainRaise()) return false
  host?.present()
  return true
}

/** 小窗打开事项：先过截图守卫，框选中不唤起主窗，也不发送定位。 */
export function openItemGuarded(id: string, focus: (id: string) => void): boolean {
  if (!showMainWindow()) return false
  focus(id)
  return true
}

/** 不经过守卫。只用于对照「第二实例绕过」；提醒接线用主进程自己的 present，不走这里。 */
export function presentUnprotected(): void {
  host?.present()
}

export function handleQuickAdd(send: () => void): void {
  if (!showMainWindow()) return
  send()
}

export function handleActivate(hasWindow: boolean, create: () => void): void {
  if (interceptMainRaise()) return
  if (!hasWindow) create()
}

/** 主窗已经在的时候再定位。加载中推迟到 did-finish-load，执行时再查一次截图守卫。 */
function scheduleMainPlacement<W extends RaiseWindow>(
  w: W | undefined,
  id: string | undefined,
  focus: (win: W, id: string) => void,
): void {
  const place = (): void => {
    if (interceptMainRaise()) return;
    if (id !== undefined && w && !w.isDestroyed()) focus(w, id)
  }
  if (id !== undefined && w && w.webContents.isLoading()) w.webContents.once('did-finish-load', place)
  else if (id !== undefined && w) place()
}

/** 小窗打开事项：调用方已经显示过主窗。这里只负责等到页面能收消息再定位。 */
export function focusCapturedItemWhenReady<W extends RaiseWindow>(
  win: W | undefined,
  id: string,
  focus: (win: W, id: string) => void,
): void {
  scheduleMainPlacement(win, id, focus)
}

export function handleOpenUnanswered<W extends RaiseWindow>(deps: {
  showMainWindow: () => boolean
  unansweredIds: () => string[]
  window: () => W | undefined
  focusItem: (win: W, id: string) => void
  clearUnanswered: () => void
}): void {
  if (!deps.showMainWindow()) return
  const ids = deps.unansweredIds()
  const w = deps.window()
  scheduleMainPlacement(w, ids[0], deps.focusItem)
  // 不在截图时与 HEAD 相同：点的这一下就清掉当时的标记，加载完成后只定位。
  deps.clearUnanswered()
}
