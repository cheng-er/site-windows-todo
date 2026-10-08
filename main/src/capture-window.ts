/* 随手记小窗 —— 真 Electron 的装配（P1 批次 7）
 *
 * 照批次 6 提醒卡片窗（reminder-window.ts）的做法：
 *   · 独立 BrowserWindow，同一份 preload.cjs、同一套安全设置，走同一个 RPC；
 *   · trustWindow 登记——它调 capture.* / items.createDrafts 要过 ipc.ts 的信任校验；
 *   · 导航纪律同主窗：站内之外不开窗、不跳转；
 *   · 多页入口的第三页：dev 载 `${DEV_URL}/capture.html`，打包态载 dist/renderer/capture.html。
 * 不同的地方只有一条：**这扇窗要拿焦点**（用户主动按快捷键叫的），
 * 所以失焦就收起——点到外面 = 收起，字留着。
 *
 * 「怎么开合、摆哪儿、快捷键怎么挑」全在 capture-service.ts，这里只接真东西。
 */

import { BrowserWindow, globalShortcut, ipcMain, screen, shell } from 'electron'
import { join } from 'node:path'
import type { Db } from '@core/db.ts'
import { trustWindow } from './ipc.ts'
import { createAiFacade } from './ai-settings.ts'
import { createCaptureShotWindows } from './capture-shot-window.ts'
import {createShotDiagnostics,guardShotCallback} from './capture-shot-debug.ts'
import {
  CAPTURE_HEIGHT_CHANNEL, CaptureService, captureWindowOptions,
  type CaptureWindowLike, type CaptureWinHandlers,
} from './capture-service.ts'

export interface CaptureWiring {
  db: Db
  /** 开发态 vite 地址；打包态 undefined */
  devUrl: string | undefined
  /** 本软件别的功能已经占着的全局快捷键（快速添加） */
  ownedElsewhere: (accel: string) => boolean
  /** 主窗唤起守卫读这一份会话；在托盘建立之前调用。 */
  bindShots?: (shots: { isSelecting(): boolean; refocusSelectors(): void }) => void
}

function createCaptureWindow(
  opts: { devUrl: string | undefined; registerShot: (win:BrowserWindow)=>void },
  handlers: CaptureWinHandlers,
): CaptureWindowLike {
  const win = new BrowserWindow(captureWindowOptions({ preload: join(__dirname, 'preload.cjs') }))
  const contents=win.webContents,windowId=contents.id,debug=createShotDiagnostics()
  const callback=(fn:()=>void):void=>{guardShotCallback(debug,windowId,fn)}

  trustWindow(win, 'capture')
  opts.registerShot(win)

  win.on('blur', () => { callback(()=>{if(!win.isDestroyed())handlers.onBlur()}) })
  win.on('closed', () => { callback(()=>handlers.onClosed()) })

  /* 内容高度回报。校验 sender——这个 channel 只许这扇窗的 webContents 用。 */
  const onHeight = (e: Electron.IpcMainEvent, h: unknown): void => {
    callback(()=>{
      if (win.isDestroyed() || e.sender !== contents) return
      if (typeof h === 'number' && Number.isFinite(h) && h > 0) handlers.onHeight(h)
    })
  }
  ipcMain.on(CAPTURE_HEIGHT_CHANNEL, onHeight)
  win.on('closed', () => { callback(()=>ipcMain.off(CAPTURE_HEIGHT_CHANNEL, onHeight)) })

  contents.setWindowOpenHandler(({ url }) => {
    if (!win.isDestroyed() && /^https?:\/\//.test(url)) void shell.openExternal(url).catch(()=>debug.stage('callback-error',windowId))
    return { action: 'deny' }
  })
  contents.on('will-navigate', (e, url) => {
    const allowed = opts.devUrl ? url.startsWith(opts.devUrl) : url.startsWith('file://')
    if (!allowed) callback(()=>{if(!win.isDestroyed())e.preventDefault()})
  })

  const loaded=opts.devUrl?win.loadURL(`${opts.devUrl.replace(/\/?$/, '/')}capture.html`):win.loadFile(join(__dirname, '..', 'renderer', 'capture.html'))
  void loaded.catch(()=>{if(!win.isDestroyed())debug.stage('callback-error',windowId)})

  return win as CaptureWindowLike
}

/** 起随手记：挑/注册快捷键。小窗懒建——第一次按快捷键才建。 */
export function startCapture(d: CaptureWiring): CaptureService {
  const shots=createCaptureShotWindows(createAiFacade(d.db,{log:line=>console.log(line)}),d.devUrl)
  d.bindShots?.(shots)
  const svc = new CaptureService({
    db: d.db,
    createWin: (h) => createCaptureWindow({ devUrl: d.devUrl, registerShot: shots.registerOwner }, h),
    shotSession: shots,
    cursorWorkArea: () => screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea,
    register: (accel, onPress) => {
      try {
        return globalShortcut.register(accel, onPress)
      } catch {
        /* 写法 Electron 不认也按「注册不上」处理——格式已由 captureShortcutProblem 把过关 */
        return false
      }
    },
    unregister: (accel) => { globalShortcut.unregister(accel) },
    ownedElsewhere: d.ownedElsewhere,
  })
  svc.start()
  return svc
}
