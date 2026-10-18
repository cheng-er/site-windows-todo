/* 桌面组件的 preload —— 窄桥 `window.widget`（P4）
 *
 * 与主窗的 window.api **故意分开**，走的是自己的 `widget:call` 通道：
 *   · 方法白名单在 main 的 ipc.ts（WIDGET_METHODS）——这里只管搬运，
 *     白名单放行不了的东西这里也构造不出来；
 *   · openItem / openMain 是单向 send，不返回值；
 *   · 只转发一个事件频道：数据变了（app:changed）。
 * 不暴露任意 ipcRenderer.invoke / on ——桥面到此为止。
 */

import { contextBridge, ipcRenderer } from 'electron'

const CALL_CHANNEL = 'widget:call'
const OPEN_MAIN_CHANNEL = 'widget:open-main'
const OPEN_ITEM_CHANNEL = 'widget:open-item'
const CHANGE_CHANNEL = 'app:changed'

let businessZone = process.argv.find(v => v.startsWith('--business-zone='))?.slice('--business-zone='.length) ?? 'Asia/Shanghai'
ipcRenderer.on('app:business-zone', (_e: unknown, zone: string) => { businessZone = zone })

contextBridge.exposeInMainWorld('widget', {
  businessZone: (): string => businessZone,
  /** 白名单内的 RPC；返回值是信封 {ok,value|code,message}，不 throw。 */
  call: (method: unknown, params?: unknown, requestId?: unknown): Promise<unknown> => {
    if (typeof method !== 'string' || method.length === 0 || method.length > 128) {
      return Promise.resolve({ ok: false, code: 'BAD_PARAMS', message: '操作没有完成，请重试。' })
    }
    return ipcRenderer.invoke(CALL_CHANNEL, { method, params, requestId })
  },
  /** 点某条 → 主窗口定位（main 走 openItemGuarded，截屏选区中不抬主窗）。 */
  openItem: (id: unknown): void => {
    if (typeof id === 'string' && id.length > 0 && id.length <= 128) {
      ipcRenderer.send(OPEN_ITEM_CHANNEL, id)
    }
  },
  /** 「打开主窗口」按钮。 */
  openMain: (): void => { ipcRenderer.send(OPEN_MAIN_CHANNEL) },
  /** 数据变了 → 重新拉。返回退订函数。 */
  onChanged: (cb: (revision: number) => void): (() => void) => {
    const h = (_e: unknown, revision: unknown): void => { if (typeof revision === 'number') cb(revision) }
    ipcRenderer.on(CHANGE_CHANNEL, h)
    return () => { ipcRenderer.off(CHANGE_CHANNEL, h) }
  },
})
