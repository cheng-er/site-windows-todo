/** 桌面组件与提醒卡片共用的置顶策略。
 * Electron 43 在 Windows 上会把默认 floating 插到任务栏之后；
 * 任务栏暂时不置顶时，这次 SetWindowPos 也会撤掉浮窗的 WS_EX_TOPMOST。
 * pop-up-menu 跳过任务栏相对排序，保持原生置顶，且不改变焦点。 */
export interface TopmostWindowLike {
  setAlwaysOnTop(flag: boolean, level?: 'pop-up-menu'): void
}

export function pinFloatingWindow(win: TopmostWindowLike): void {
  win.setAlwaysOnTop(true, 'pop-up-menu')
}
