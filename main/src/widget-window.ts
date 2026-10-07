/* 桌面组件 —— 真 Electron 装配（P4）
 *
 * 照 capture-window.ts / reminder-window.ts 的做法：
 *   · 独立 BrowserWindow，自己的窄 preload（widget-preload.cjs）、同一套安全设置；
 *   · trustWidgetWindow 登记——它调 widget:call 要过 ipc.ts 的信任校验+白名单；
 *   · 导航纪律同主窗：站内之外不开窗、不跳转；
 *   · 多页入口：dev 载 `${DEV_URL}/widget.html`，打包态载 dist/renderer/widget.html。
 *
 * 与随手记不同的地方：这扇窗**是常驻桌面组件**——
 *   · 不拿焦点（启动恢复 showInactive 由服务定）；
 *   · 失焦不收起（它就是摆在那儿看的）；
 *   · 右上角 ✕ / Alt+F4 = 隐藏，不销毁（销毁了记住的位置、快捷键开合都要重来）。
 *
 * 「怎么开合、摆哪儿、快捷键怎么挑」全在 widget-service.ts，这里只接真东西。
 */

import { BrowserWindow, app, globalShortcut, screen, shell } from 'electron'
import { join } from 'node:path'
import type { Db } from '@core/db.ts'
import { trustWidgetWindow } from './ipc.ts'
import {
  WidgetService, widgetWindowOptions,
  type WidgetBounds, type WidgetWindowLike, type WidgetWinHandlers,
} from './widget-service.ts'

export interface WidgetWiring {
  db: Db
  /** 开发态 vite 地址；打包态 undefined */
  devUrl: string | undefined
  /** 本软件别的功能已经占着的全局快捷键（随手记） */
  ownedElsewhere: (accel: string) => boolean
  /** 主窗主题偏好（'light'|'dark'|'system'）——推给组件页 */
  themePref(): string
  /** 系统当前是不是深色——窗口底色要已解析的色，免得首帧闪白 */
  systemDark(): boolean
  /** 开合态变了——main 拿去刷托盘勾 */
  onVisibility?(): void
}

/** 主题 → 窗口底色。与 tokens.css 的 --canvas 同值。 */
function windowBackground(themePref: string, systemDark: boolean): string {
  const dark = themePref === 'dark' || (themePref === 'system' && systemDark)
  return dark ? '#1c1a17' : '#faf9f6'
}

function createWidgetWindow(
  devUrl: string | undefined,
  systemDark: boolean,
  handlers: WidgetWinHandlers,
  bounds: Required<WidgetBounds>,
  pinned: boolean,
  themePref: string,
): WidgetWindowLike {
  const win = new BrowserWindow(widgetWindowOptions({
    preload: join(__dirname, 'widget-preload.cjs'),
    bounds,
    pinned,
    background: windowBackground(themePref, systemDark),
  }))

  trustWidgetWindow(win)
  const contents = win.webContents

  /* 退出时窗口要真能关掉——before-quit 之后就不再拦 close，
   * 否则 preventDefault 会把整个退出也 veto 掉。 */
  let quitting = false
  app.on('before-quit', () => { quitting = true })

  win.on('moved', () => { if (!win.isDestroyed()) handlers.onMovedOrResized() })
  win.on('resized', () => { if (!win.isDestroyed()) handlers.onMovedOrResized() })
  win.on('closed', () => { handlers.onClosed() })
  contents.on('did-finish-load', () => { if (!win.isDestroyed()) handlers.onLoad() })

  /* Alt+F4 / 系统给的无边框关闭 = 隐藏，不是销毁 */
  win.on('close', (e) => {
    if (quitting || win.isDestroyed()) return
    e.preventDefault()
    handlers.onCloseRequested()
  })

  contents.setWindowOpenHandler(({ url }) => {
    if (!win.isDestroyed() && /^https?:\/\//.test(url)) void shell.openExternal(url).catch(() => {})
    return { action: 'deny' }
  })
  contents.on('will-navigate', (e, url) => {
    const allowed = devUrl ? url.startsWith(devUrl) : url.startsWith('file://')
    if (!allowed && !win.isDestroyed()) e.preventDefault()
  })

  const loaded = devUrl
    ? win.loadURL(`${devUrl.replace(/\/?$/, '/')}widget.html`)
    : win.loadFile(join(__dirname, '..', 'renderer', 'widget.html'))
  void loaded.catch(() => {})

  return win as WidgetWindowLike
}

/** 起桌面组件：注册快捷键、按上次开合恢复。小窗懒建——第一次要显示才建。 */
export function startWidget(d: WidgetWiring): WidgetService {
  const themePref = d.themePref()
  const svc = new WidgetService({
    db: d.db,
    createWin: (h, bounds, pinned) =>
      createWidgetWindow(d.devUrl, d.systemDark(), h, bounds, pinned, themePref),
    workAreas: () => screen.getAllDisplays().map(dsp => dsp.workArea),
    primaryArea: () => screen.getPrimaryDisplay().workArea,
    watchDisplays: (cb) => {
      /* 三个事件的 listener 签名各不相同，包一层无参 lambda 统一掉 */
      const fire = (): void => cb()
      screen.on('display-added', fire)
      screen.on('display-removed', fire)
      screen.on('display-metrics-changed', fire)
    },
    register: (accel, onPress) => {
      try {
        return globalShortcut.register(accel, onPress)
      } catch {
        /* 写法 Electron 不认也按「注册不上」处理 */
        return false
      }
    },
    unregister: (accel) => { globalShortcut.unregister(accel) },
    ownedElsewhere: d.ownedElsewhere,
    themePref: d.themePref,
    onVisibility: d.onVisibility,
  })
  svc.start()
  return svc
}
