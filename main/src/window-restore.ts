import { interceptMainRaise } from './main-raise.ts'

/* 窗口首次显示的恢复策略 —— 拆出来只为一件事：调用顺序可测。
 *
 * 背景（返修单 R9）：保存的 maximized=true + 隐藏启动（--hidden，
 * 开机自启）时，ready-to-show 直接返回，「该最大化」被一起跳过——
 * 之后托盘/通知把窗口叫出来时是普通尺寸，退出时再把
 * maximized:false 写回。一次隐藏启动把用户记下的最大化偏好抹掉。
 *
 * 做法：把「还没机会执行的最大化」挂到首次 'show' 事件上补。
 * 'show' 在 show() 调用栈内同步派发，补最大化时窗口还没画出来，
 * 用户看到的第一帧就是最大化，不会有「先普通尺寸再跳大」的闪帧。
 * 正常启动走 ready-to-show 老路径，顺序照旧是先 maximize 再 show。
 */

/** 只依赖这四个方法——BrowserWindow 是 Electron 类型，测试里用桩就行。 */
export interface RevealWin {
  once(ev: 'ready-to-show', cb: () => void): void
  on(ev: 'show', cb: () => void): void
  maximize(): void
  show(): void
}

export interface RevealOpts {
  /** 恢复的 maximized 标记 */
  maximized: boolean
  /** 本次是不是 --hidden 拉起来的（main 里传 startedHidden） */
  startedHidden: () => boolean
}

/** 首次显示的进度。保存窗口状态的一方要问它。 */
export interface RevealHandle {
  /** 窗口已经显示过，保存的状态（含最大化）已经还原到窗口上 */
  revealed(): boolean
}

export function installWindowReveal(win: RevealWin, opts: RevealOpts): RevealHandle {
  let pending = opts.maximized
  let revealed = false
  win.once('ready-to-show', () => {
    if (opts.startedHidden()) return
    if (interceptMainRaise()) return
    if (pending) { pending = false; win.maximize() }
    win.show()
  })
  win.on('show', () => {
    revealed = true
    if (!pending) return
    pending = false
    win.maximize()
  })
  return { revealed: () => revealed }
}

/* ── 保存窗口状态 ───────────────────────────────────────────
 * main 的 createWindow 在 move/resize/maximize 防抖到点和 close 时调它。 */

/** 保存要问窗口的这几件事——BrowserWindow 的子集，测试里用桩。 */
export interface PersistWin {
  isDestroyed(): boolean
  isMinimized(): boolean
  isFullScreen(): boolean
  isMaximized(): boolean
  getNormalBounds(): { x: number; y: number; width: number; height: number }
}

export interface WindowSink {
  saveWindow(w: { x?: number; y?: number; width?: number; height?: number; maximized?: boolean }): void
}

/** getNormalBounds 拿到的是「非最大化时的矩形」——正好是要恢复的形状。
 *  最小化/全屏中跳过：那时取到的不是正常矩形，存了反而是错值。
 *
 *  **首次显示之前不存（B7）。** 隐藏启动时，保存的最大化要等首次 show 才补上；
 *  在那之前窗口的 isMaximized()=false 只是「还没恢复」，不是用户的选择。
 *  此时退出若照存，一次没露面的开机自启就把磁盘上的最大化抹成 false。
 *  没显示过的窗口用户也没法挪动或缩放，磁盘上的值本来就是对的，不存即可。 */
export function persistWindowBounds(win: PersistWin, sink: WindowSink, reveal: RevealHandle): void {
  if (win.isDestroyed()) return
  if (!reveal.revealed()) return
  if (win.isMinimized() || win.isFullScreen()) return
  const b = win.getNormalBounds()
  sink.saveWindow({ ...b, maximized: win.isMaximized() })
}
