/* 提醒调度器 —— 「该弹哪几条」在 core，「怎么弹」在这里
 *
 * `00-总体规划` §2.3：到期弹 Windows 系统通知，**无按钮**，
 * 点通知打开应用并定位到该条。
 *
 * 「无按钮」是当初的选型结论：带按钮的通知在 Windows 上要一个原生 helper
 * （WinRT 的 toast activation），那是唯一需要 C# sidecar 的地方，已决定不做。
 * 无按钮的 `new Notification()` Electron 原生就支持。
 */

import { Notification, type BrowserWindow } from 'electron'
import type { Db } from '@core/db.ts'
import { findDueReminders, markFired, pruneFired } from '@core/reminders.ts'

/** 多久查一次。
 *
 *  30 秒是权衡：提醒的精度需求是「分钟级」，查得再密没有意义；
 *  而查一次就是一条带三个条件的 SELECT，96 条数据上是微秒级，
 *  再稀疏一点又会让「设成 5 分钟后」的提醒明显迟到。 */
const POLL_MS = 30_000

/** 触发账本保留多久 */
const KEEP_FIRED_MS = 60 * 24 * 3600 * 1000

export interface SchedulerDeps {
  db: Db
  /** 点通知时把窗口叫到前面并定位到那一条 */
  focus: (itemId: string) => void
  /** 开发态可以注入假通知，免得跑测试时满屏弹窗 */
  notify?: (title: string, body: string, onClick: () => void) => void
}

export function startReminderScheduler(deps: SchedulerDeps): () => void {
  const fire = deps.notify ?? defaultNotify
  const invalidDiagnostics = new Set<string>()
  let stopped = false

  const tick = (): void => {
    if (stopped) return
    try {
      const now = new Date()
      const due = findDueReminders(deps.db, now.toISOString(), {
        nowMs: now.getTime(),
        onInvalid: (itemId, raw) => {
          const key = `${itemId}\u0000${raw}`
          if (invalidDiagnostics.has(key)) return
          invalidDiagnostics.add(key)
          console.warn(`提醒时间非法，跳过事项 ${itemId}：${raw}`)
        },
      })
      for (const r of due) {
        /* **先记账再弹。** 反过来的话，弹窗抛异常会让这条永远弹不出去也永远记不上，
         * 下个周期又来一遍——变成一分钟一次的骚扰。
         * 记了但没弹出来，最坏是漏一次提醒；顺序反了是无限骚扰。 */
        markFired(deps.db, r, now.getTime())
        fire('工程记录', r.text, () => deps.focus(r.itemId))
      }
      pruneFired(deps.db, now.getTime() - KEEP_FIRED_MS)
    } catch (e) {
      // 调度器炸了不能拖垮应用——它是附属功能，不是主路径
      console.error('提醒调度出错：', e instanceof Error ? e.message : e)
    }
  }

  // 启动时立刻查一次：应用刚开，可能有刚过点的
  setTimeout(tick, 3000)
  const timer = setInterval(tick, POLL_MS)
  timer.unref?.()

  return () => { stopped = true; clearInterval(timer) }
}

function defaultNotify(title: string, body: string, onClick: () => void): void {
  if (!Notification.isSupported()) return
  const n = new Notification({ title, body, silent: false })
  n.on('click', onClick)
  n.show()
}

/** 把窗口叫到前面，并让 renderer 选中那一条。 */
export function focusItem(win: BrowserWindow | undefined, itemId: string): void {
  if (!win || win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
  win.webContents.send('app:focus-item', itemId)
}
