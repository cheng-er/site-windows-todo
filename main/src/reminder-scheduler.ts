/* 提醒调度（批次 6）—— 把 ReminderService 接进真 Electron
 *
 * 批次 6 之前这里是「到期弹 Windows 通知」。现在通知退成**附加件**，
 * 主体换成自己的置顶卡片窗（reminder-window.ts + ReminderService）。
 * 这个文件只做依赖装配：真窗口、真通知、主窗定位、托盘小点。
 * 「算什么」全部在 core/reminders.ts，「编排」在 reminder-service.ts。
 */

import { Notification, screen, type BrowserWindow } from 'electron'
import type { Db } from '@core/db.ts'
import type { ItemService } from '@core/service/items.ts'
import { pruneFired } from '@core/reminders.ts'
import { ReminderService } from './reminder-service.ts'
import { createReminderWindow } from './reminder-window.ts'

/** 触发账本保留多久 */
const KEEP_FIRED_MS = 60 * 24 * 3600 * 1000

export interface ReminderWiring {
  db: Db
  items: Pick<ItemService, 'toggleDone' | 'setPlanDate' | 'patch'>
  /** 开发态 vite 地址；打包态 undefined */
  devUrl: string | undefined
  /** 主窗口——可能已收进托盘隐藏中；「在主窗口打开」时才碰它 */
  mainWindow: () => BrowserWindow | undefined
  showMainWindow: () => void
  /** 托盘「没回应」小点：传当前标记数 */
  trayDot: (count: number) => void
  /** 数据账本变了 → 让主窗口重拉（没回应小标等） */
  broadcast: () => void
  /** 换日事件（1.4.5，main 的 DayClock.onChange）。提醒按绝对时刻存，不用重挂；
   *  换日时立刻跑一轮收集，早上汇总不等下一次轮询。 */
  subscribeDay?: (onDay: () => void) => () => void
}

/* 等页面就绪再把「定位到这条」发过去——窗口若是刚重建的，直接 send 会丢。 */
function sendWhenReady(win: BrowserWindow, channel: string, payload?: unknown): void {
  if (win.webContents.isLoading()) {
    win.webContents.once('did-finish-load', () => win.webContents.send(channel, payload))
  } else {
    win.webContents.send(channel, payload)
  }
}

export function startReminders(d: ReminderWiring): ReminderService {
  let prune: ReturnType<typeof setInterval> | undefined
  let unsubscribeDay: (() => void) | undefined
  let stopped = false
  const svc = new ReminderService({
    db: d.db,
    items: d.items,
    createWin: (h) => createReminderWindow({ devUrl: d.devUrl }, h),
    notify: (n, onClick) => {
      /* 附加件：系统通知不支持/被关就直接不发，卡片是主体不受影响 */
      if (!Notification.isSupported()) return
      const nt = new Notification({ title: n.title, body: n.body, silent: false })
      nt.on('click', onClick)
      nt.show()
    },
    focusItem: (itemId) => {
      d.showMainWindow()
      const w = d.mainWindow()
      if (w && !w.isDestroyed()) {
        if (w.isMinimized()) w.restore()
        w.focus()
        sendWhenReady(w, 'app:focus-item', itemId)
      }
    },
    openMyDay: () => {
      d.showMainWindow()
      const w = d.mainWindow()
      if (w && !w.isDestroyed()) sendWhenReady(w, 'app:open-myday')
    },
    trayDot: d.trayDot,
    broadcast: d.broadcast,
    workArea: () => screen.getPrimaryDisplay().workArea,
    pollMs: 30_000,
    onStop: () => { stopped = true; clearInterval(prune); unsubscribeDay?.() },
  })
  svc.start(3000)
  unsubscribeDay = d.subscribeDay?.(() => { svc.dayChanged() })

  /* 触发账本的卫生扫尾跟着调度走（原来在 tick 里做的事） */
  prune = setInterval(() => { if (!stopped) pruneFired(d.db, Date.now() - KEEP_FIRED_MS) }, 3600_000)
  prune.unref?.()

  return svc
}

/** 把主窗口叫到前面，并让 renderer 选中那一条。 */
export function focusItem(win: BrowserWindow | undefined, itemId: string): void {
  if (!win || win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
  win.webContents.send('app:focus-item', itemId)
}
