/* Transport 适配器：Electron IPC
 *
 * `docs/architecture/01-架构-进程分工与传输壳.md` §2.1：renderer 只依赖 `AppClient`，
 * 桌面注入这个适配器，远程（阶段 4）注入 HTTPS ＋ event-stream 适配器。
 * **换传输时只改这一个文件，组件一行不动。**
 *
 * 它的职责只有一件：把 preload 的信封还原成正常的 Promise 语义
 * （成功 resolve、失败 throw 一个带稳定 code 的错误）。
 * 为什么 preload 传信封而不直接抛：contextBridge 跨边界会丢掉
 * Error 的自定义属性，稳定错误码只能装在普通对象里过去。
 */

import { ClientError, type Transport } from '@core/client.ts'
import type { RpcErrorCode } from '@core/errors.ts'
import type { CaptureShotResult } from '@core/capture/shot.ts'

type Envelope =
  | { ok: true; value: unknown }
  | { ok: false; code: string; message: string }

interface Bridge {
  startCaptureShot?(requestId:string):Promise<CaptureShotResult>
  cancelCaptureShot?(requestId:string):void
  onCaptureShotReading?(cb:()=>void):()=>void
  onCaptureShotFocus?(cb:()=>void):()=>void
  /** 仅调试模式暴露；不传原话。 */
  reportCaptureShotFocus?(evidence:{selectionStart:number;selectionEnd:number;valueLength:number;activeElementIsInput:boolean}):void
  cancelCaptureRecognition?(requestId: string): void
  request(method: string, params: unknown, requestId?: string): Promise<Envelope>
  subscribe(cb: (revision: number) => void): () => void
  onFocusItem?(cb: (itemId: string) => void): () => void
  onQuickAdd?(cb: () => void): () => void
  onUiWarning?(cb: (message: string) => void): () => void
  /** 提醒卡片：main 推视图下来（只有卡片窗会收到） */
  onReminderCard?(cb: (view: unknown) => void): () => void
  /** 提醒卡片：main 推主题偏好下来（r2-D4） */
  onReminderTheme?(cb: (pref: unknown) => void): () => void
  /** 提醒卡片：回报内容高度 */
  reportReminderHeight?(px: number): void
  /** 早上汇总卡的「打开我的一天」：main 让主窗切页 */
  onOpenMyDay?(cb: () => void): () => void
  /** 随手记小窗：被快捷键叫出来了（只有小窗会收到） */
  onCaptureShow?(cb: () => void): () => void
  /** 随手记小窗：回报内容高度 */
  reportCaptureHeight?(px: number): void
  /** 随手记小窗：打开主窗里的一条事项 */
  openCaptureItem?(id: string): void
}

declare global {
  interface Window { api?: Bridge }
}

/** 在 Electron 里跑吗。浏览器里打开原型时为 false（阶段 4 会走 HTTP 适配器）。 */
export const hasBridge = (): boolean => typeof window !== 'undefined' && !!window.api

/**
 * 订阅「请定位到这一条」（点了提醒通知之后 main 发来的）。
 *
 * 不在 `AppClient` 上：那个接口是**数据通道**，
 * 这条是**桌面壳特有的指令**，远程浏览器根本没有对应物。
 * 混进去会让阶段 4 的 HTTP 适配器被迫实现一个它没有的东西。
 */
export function onFocusItem(cb: (itemId: string) => void): () => void {
  const api = window.api
  if (!api?.onFocusItem) return () => {}
  return api.onFocusItem(cb)
}

/** 全局快捷键 `Ctrl+Alt+N`。没有桥（浏览器预览态）时返回一个空退订函数。 */
export function onQuickAdd(cb: () => void): () => void {
  const api = window.api
  if (!api?.onQuickAdd) return () => {}
  return api.onQuickAdd(cb)
}

/** 运行期间界面偏好写盘失败（B6）。桌面壳特有，同 onFocusItem 不进 AppClient。 */
export function onUiWarning(cb: (message: string) => void): () => void {
  const api = window.api
  if (!api?.onUiWarning) return () => {}
  return api.onUiWarning(cb)
}

/* ── 提醒卡片（P1 批次 6）─────────────────────────────────────
 * 卡片窗是独立 BrowserWindow，视图由 main 主动推下来；
 * 卡片动作走普通 RPC（reminders.act），不在这条通道里。 */

/** main 推下来的卡片视图（ReminderCardView）。只在卡片窗里用。 */
export function onReminderCard(cb: (view: unknown) => void): () => void {
  const api = window.api
  if (!api?.onReminderCard) return () => {}
  return api.onReminderCard(cb)
}

/** main 推下来的主题偏好（r2-D4）。只在卡片窗里用。 */
export function onReminderTheme(cb: (pref: unknown) => void): () => void {
  const api = window.api
  if (!api?.onReminderTheme) return () => {}
  return api.onReminderTheme(cb)
}

/** 卡片报内容高度，main 换算窗口 bounds。只在卡片窗里用。 */
export function reportReminderHeight(px: number): void {
  window.api?.reportReminderHeight?.(px)
}

/** 「打开我的一天」：早上汇总卡点了之后，main 让主窗切到我的一天页。 */
export function onOpenMyDay(cb: () => void): () => void {
  const api = window.api
  if (!api?.onOpenMyDay) return () => {}
  return api.onOpenMyDay(cb)
}

/* ── 随手记小窗（P1 批次 7）─────────────────────────────────── */

/** 小窗被快捷键叫出来了。只在小窗里用。 */
export function onCaptureShow(cb: () => void): () => void {
  const api = window.api
  if (!api?.onCaptureShow) return () => {}
  return api.onCaptureShow(cb)
}

/** 小窗报内容高度，main 换算窗口 bounds。只在小窗里用。 */
export function reportCaptureHeight(px: number): void {
  window.api?.reportCaptureHeight?.(px)
}

/** 小窗点一条事项。主进程校验 id，并走截图守卫。 */
export function openCaptureItem(id: string): void {
  window.api?.openCaptureItem?.(id)
}

export function createIpcTransport(signal?: AbortSignal): Transport {
  const api = window.api
  if (!api) throw new Error('没有 contextBridge —— 这不是在 Electron 里跑')

  return {
    async send(method, params, requestId) {
      const cancellable = signal && (method === 'capture.recognize' || method === 'ask.run')
      const noun = method === 'ask.run' ? '问答' : '识别'
      if (cancellable && signal.aborted) throw new DOMException(`${noun}已取消`, 'AbortError')
      const id = cancellable ? crypto.randomUUID() : requestId
      let stop = (): void => {}
      const aborted = new Promise<never>((_resolve, reject) => {
        if (!cancellable) return
        const cancel = (): void => { api.cancelCaptureRecognition?.(id!); reject(new DOMException(`${noun}已取消`, 'AbortError')) }
        signal.addEventListener('abort', cancel, { once: true })
        stop = () => signal.removeEventListener('abort', cancel)
      })
      let env: Envelope
      try { env = await Promise.race([api.request(method, params, id), aborted]) } finally { stop() }
      if (env.ok) return env.value
      throw new ClientError(env.code as RpcErrorCode, env.message)
    },
    onChange(cb) {
      return api.subscribe(cb)
    },
  }
}
