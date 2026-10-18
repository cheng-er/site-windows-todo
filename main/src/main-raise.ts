/** 托盘、快捷键与桌面组件共用的主窗口唤起和定位。 */

export interface MainRaiseHost {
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

export function showMainWindow(): void {
  host?.present()
}

/** 桌面组件打开事项：先显示主窗口，再定位。 */
export function openItem(id: string, focus: (id: string) => void): void {
  showMainWindow()
  focus(id)
}

export function handleQuickAdd(send: () => void): void {
  showMainWindow()
  send()
}

export function handleActivate(hasWindow: boolean, create: () => void): void {
  if (!hasWindow) create()
}

/** 主窗已经在的时候再定位。加载中推迟到 did-finish-load。 */
function scheduleMainPlacement<W extends RaiseWindow>(
  w: W | undefined,
  id: string | undefined,
  focus: (win: W, id: string) => void,
): void {
  const place = (): void => {
    if (id !== undefined && w && !w.isDestroyed()) focus(w, id)
  }
  if (id !== undefined && w && w.webContents.isLoading()) w.webContents.once('did-finish-load', place)
  else if (id !== undefined && w) place()
}

/** 桌面组件打开事项：调用方已经显示过主窗。这里只负责等到页面能收消息再定位。 */
export function focusItemWhenReady<W extends RaiseWindow>(
  win: W | undefined,
  id: string,
  focus: (win: W, id: string) => void,
): void {
  scheduleMainPlacement(win, id, focus)
}

export function handleOpenUnanswered<W extends RaiseWindow>(deps: {
  showMainWindow: () => void
  unansweredIds: () => string[]
  window: () => W | undefined
  focusItem: (win: W, id: string) => void
  clearUnanswered: () => void
}): void {
  deps.showMainWindow()
  const ids = deps.unansweredIds()
  const w = deps.window()
  scheduleMainPlacement(w, ids[0], deps.focusItem)
  // 只清掉点击时的标记，加载期间新增的提醒留给用户处理。
  deps.clearUnanswered()
}
