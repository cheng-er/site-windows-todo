/* 提醒卡片窗 —— 独立 BrowserWindow，不是 toast，也绝不惊动主窗口
 *
 * 任务单 §3.1 的硬性条目逐条落在这里：
 *   · 独立窗口（不是主窗口弹层）、无边框、置顶；
 *   · 宽约 460px、高度随内容（renderer 报内容高，service 换算窗口 bounds）；
 *   · 钉在主屏工作区右下角，边距 16px（定位 math 在 reminder-service.setHeight）；
 *   · 不占任务栏按钮（skipTaskbar）；
 *   · **show:false 建好**——第一次要弹时才 showInactive（返工 r1：不抢焦点）；
 *     主窗口自始至终没被碰；
 *   · webPreferences 与主窗完全一致：contextIsolation + sandbox + nodeIntegration:false
 *     + 同一份 preload.cjs——卡片也要走 RPC（reminders.state / reminders.act）。
 *
 * 视觉上的圆角和投影靠 `transparent: true`：窗口比卡片大一圈 CARD_BLEED 透明出血，
 * 阴影画在出血里。**CARD_BLEED 必须和 app/src/reminder/reminder.css 里 body 的 margin 一致。**
 * （常量定义在 reminder-service.ts——窗口 bounds 的定位数学是它做的。）
 */

import { BrowserWindow, ipcMain, shell } from 'electron'
import { join } from 'node:path'
import { CARD_BLEED, type CardWindowLike, type CardWinHandlers } from './reminder-service.ts'
import { trustWindow } from './ipc.ts'
import { pinFloatingWindow } from './floating-topmost.ts'

export interface ReminderWindowOpts {
  /** 开发态 vite 地址；打包态 undefined → loadFile */
  devUrl: string | undefined
}

export function createReminderWindow(
  opts: ReminderWindowOpts,
  handlers: CardWinHandlers,
): CardWindowLike {
  const win = new BrowserWindow({
    width: 460 + CARD_BLEED * 2,
    height: 200 + CARD_BLEED * 2,
    frame: false,
    transparent: true,
    resizable: false,
    show: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    /* 弹出用 showInactive 不抢焦点，但用户点击卡片要能拿到焦点——
     * Esc/数字键只在聚焦后生效，所以 focusable 必须是 true。 */
    focusable: true,
    /* 不透明底色会填满 Windows 透明出血；卡片底色只由卡片 CSS 绘制。 */
    backgroundColor: '#00000000',
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      additionalArguments: [`--business-zone=${Intl.DateTimeFormat().resolvedOptions().timeZone}`],
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  })

  /* 卡片窗也是「我们的窗口」——它的 reminders.* RPC 要走 ipc.ts 的信任校验。
   * URL 校验同一条：dev 认 vite 源，打包态认 file://。 */
  trustWindow(win, 'reminder')

  win.webContents.on('did-finish-load', () => { handlers.onLoad() })
  win.on('closed', () => { handlers.onClosed() })

  /* 内容高度回报。校验 sender——这个 channel 只许这扇窗的 webContents 用。 */
  const onHeight = (_e: Electron.IpcMainEvent, h: unknown): void => {
    if (_e.sender !== win.webContents) return
    if (typeof h === 'number' && Number.isFinite(h) && h > 0) handlers.onHeight(h)
  }
  ipcMain.on('reminder:height', onHeight)
  win.on('closed', () => { ipcMain.off('reminder:height', onHeight) })

  /* 与主窗同一套导航纪律：站内导航之外不开窗，外链交系统浏览器。 */
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e, url) => {
    const allowed = opts.devUrl ? url.startsWith(opts.devUrl) : url.startsWith('file://')
    if (!allowed) e.preventDefault()
  })

  if (opts.devUrl) void win.loadURL(`${opts.devUrl.replace(/\/?$/, '/')}reminder.html`)
  else void win.loadFile(join(__dirname, '..', 'renderer', 'reminder.html'))

  /* 只在窗口边界统一置顶层级；service 的到点、队列、显示与焦点逻辑保持原样。 */
  return {
    isDestroyed: () => win.isDestroyed(),
    isVisible: () => win.isVisible(),
    show: () => { win.show() },
    showInactive: () => { win.showInactive() },
    hide: () => { win.hide() },
    focus: () => { win.focus() },
    setAlwaysOnTop: flag => { if (flag) pinFloatingWindow(win); else win.setAlwaysOnTop(false) },
    setBounds: bounds => { win.setBounds(bounds) },
    webContents: win.webContents,
  }
}
