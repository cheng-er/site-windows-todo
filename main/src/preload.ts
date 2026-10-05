/* preload —— contextBridge 的全部暴露面
 *
 * 约束（`docs/architecture/01-架构-进程分工与传输壳.md` §3.2）：
 *   · 必须打包成 **CommonJS**。`sandbox: true` 的 preload 跑在受限上下文里，
 *     只能 require 少数几个内置模块，**不支持 ESM import**。
 *     build/esbuild.mjs 因此把它单独编成 .cjs。
 *   · 暴露面固定为**两个窄函数**，绝不把 `ipcRenderer` 原样递出去。
 *     递出去等于把「向任意 channel 发任意消息」的能力给了页面。
 *
 * 为什么是 request ＋ subscribe 而不是只有一个 rpc()：
 *   §3.3 要求 main 主动广播，只有 rpc() 表达不了订阅的生命周期
 *   （谁在听、什么时候不听了）。
 */

import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'

const RPC_CHANNEL = 'app:rpc'
const CHANGE_CHANNEL = 'app:changed'
const FOCUS_CHANNEL = 'app:focus-item'
/** 全局快捷键触发的「快速添加」。main 在 main.ts 里 send 这个。 */
const QUICK_ADD_CHANNEL = 'app:quick-add'
const SYNC_CHANNEL = 'app:sync-status'
/** 界面偏好/窗口几何写盘失败。main 在 main.ts 里 send 这个。 */
const UI_WARNING_CHANNEL = 'app:ui-warning'
/** 提醒卡片：main 推视图下来（reminder-window.ts）。 */
const REMINDER_CARD_CHANNEL = 'reminder:card'
/** 提醒卡片：主窗主题偏好推下来（r2-D4，跟随偏好变更；system 再随系统实时切）。 */
const REMINDER_THEME_CHANNEL = 'reminder:theme'
/** 提醒卡片：renderer 报内容高度上去（reminder-service.setHeight）。 */
const REMINDER_HEIGHT_CHANNEL = 'reminder:height'
/** 早上汇总卡的「看看我的一天」：main 让主窗切到我的一天页。 */
const OPEN_MYDAY_CHANNEL = 'app:open-myday'
/** 随手记小窗：main 说「你刚被叫出来了」（capture-service.ts）。 */
const CAPTURE_SHOW_CHANNEL = 'capture:show'
/** 随手记小窗：renderer 报内容高度上去（capture-service.setHeight）。 */
const CAPTURE_HEIGHT_CHANNEL = 'capture:height'

/** 桥上传的形状。与 main/src/ipc.ts 的 Envelope 一致。
 *  **必须是可结构化克隆的普通对象**：contextBridge 会丢掉 Error 的自定义属性，
 *  稳定错误码只能这样带过去。 */
type Envelope =
  | { ok: true; value: unknown }
  | { ok: false; code: string; message: string }

contextBridge.exposeInMainWorld('api', {
  ...(process.env['GCJL_SHOT_DEBUG']==='1'?{
    reportCaptureShotFocus:(evidence:{selectionStart:number;selectionEnd:number;valueLength:number;activeElementIsInput:boolean}):void=>{
      ipcRenderer.send('capture-shot:input-focus',evidence)
    },
  }:{}),
  startCaptureShot:(requestId:string):Promise<unknown>=>ipcRenderer.invoke('capture-shot:start',requestId),
  cancelCaptureShot:(requestId:string):void=>{if(typeof requestId==='string'&&requestId.length>0&&requestId.length<=128)ipcRenderer.send('capture-shot:cancel',requestId)},
  onCaptureShotReading:(cb:()=>void):(()=>void)=>{
    const handler=():void=>cb();ipcRenderer.on('capture-shot:reading',handler)
    return ()=>{ipcRenderer.off('capture-shot:reading',handler)}
  },
  onCaptureShotFocus:(cb:()=>void):(()=>void)=>{
    const handler=():void=>cb();ipcRenderer.on('capture-shot:focus',handler)
    return ()=>{ipcRenderer.off('capture-shot:focus',handler)}
  },
  cancelCaptureRecognition(requestId: string): void {
    if (typeof requestId === 'string' && requestId.length <= 128) ipcRenderer.send('capture:cancel-recognition', requestId)
  },
  /**
   * 调一个方法。method 名不校验——**校验在 main**，
   * 这边校验没有意义（页面本来就能改这里的代码）。
   *
   * **返回信封，不抛异常。** 理由见 main/src/ipc.ts 的 Envelope 注释。
   * 还原成异常是 renderer 侧 transport 适配器的事（app/src/lib/ipc-transport.ts）。
   */
  async request(method: string, params: unknown, requestId?: string): Promise<Envelope> {
    try {
      // main 返回的就是信封，原样透传即可 —— 不解析、不改写、不补充
      return await ipcRenderer.invoke(RPC_CHANNEL, { method, params, requestId }) as Envelope
    } catch (e) {
      /* 走到这里说明是 IPC 通道本身出了问题（main 崩了、通道没注册），
       * 不是业务错误。**不把 Electron 的包装文本泄给页面**——
       * 那里面带着 channel 名和栈。 */
      void e
      return { ok: false, code: 'INTERNAL', message: '调用失败' }
    }
  },

  /**
   * 订阅变更广播。返回退订函数。
   *
   * 退订必须真的移除监听器——只是把回调置空的话，
   * 组件反复挂载卸载会让 ipcRenderer 上的监听器无限累积，
   * Electron 到 11 个就开始警告，然后是内存泄漏。
   */
  subscribe(cb: (revision: number) => void): () => void {
    const handler = (_e: IpcRendererEvent, revision: number): void => { cb(revision) }
    ipcRenderer.on(CHANGE_CHANNEL, handler)
    return () => { ipcRenderer.removeListener(CHANGE_CHANNEL, handler) }
  },

  /**
   * 点了提醒通知之后，main 让界面定位到那一条。
   *
   * 单独一个订阅而不是塞进 `subscribe`：那个是「缓存失效」的广播，
   * 这个是「请把光标挪到这儿」的指令，两件事混在一个通道里
   * 会逼订阅方去分辨消息类型，那是没必要的复杂度。
   */
  onFocusItem(cb: (itemId: string) => void): () => void {
    const handler = (_e: IpcRendererEvent, id: string): void => { cb(id) }
    ipcRenderer.on(FOCUS_CHANNEL, handler)
    return () => { ipcRenderer.removeListener(FOCUS_CHANNEL, handler) }
  },

  /**
   * 全局快捷键 `Ctrl+Alt+N` 按下了 —— 界面该把光标放到「添加」框里。
   *
   * 同样单独开一路：它是一条**指令**（把焦点挪过去），
   * 不是「缓存失效」那种广播。混进 `subscribe` 会逼订阅方分辨消息类型。
   */
  onQuickAdd(cb: () => void): () => void {
    const handler = (): void => { cb() }
    ipcRenderer.on(QUICK_ADD_CHANNEL, handler)
    return () => { ipcRenderer.removeListener(QUICK_ADD_CHANNEL, handler) }
  },

  /** 同步状态。与「缓存失效」分开——那是两件事，混在一个通道里
   *  会逼订阅方去分辨消息类型。 */
  onSyncStatus(cb: (status: unknown) => void): () => void {
    const handler = (_e: IpcRendererEvent, s: unknown): void => { cb(s) }
    ipcRenderer.on(SYNC_CHANNEL, handler)
    return () => { ipcRenderer.removeListener(SYNC_CHANNEL, handler) }
  },

  /** 界面偏好（窗口位置大小）写不进磁盘——运行期间的一次性提示。
   *  只收一段提示文字，页面拿它弹 toast，不能借此向 main 发任何东西。 */
  onUiWarning(cb: (message: string) => void): () => void {
    const handler = (_e: IpcRendererEvent, m: unknown): void => { if (typeof m === 'string') cb(m) }
    ipcRenderer.on(UI_WARNING_CHANNEL, handler)
    return () => { ipcRenderer.removeListener(UI_WARNING_CHANNEL, handler) }
  },

  /* ── 提醒卡片（批次 6）────────────────────────────────────────── */

  /** main 推下来的卡片视图。只有提醒卡窗会收到（别的窗监听也没人发）。 */
  onReminderCard(cb: (view: unknown) => void): () => void {
    const handler = (_e: IpcRendererEvent, v: unknown): void => { cb(v) }
    ipcRenderer.on(REMINDER_CARD_CHANNEL, handler)
    return () => { ipcRenderer.removeListener(REMINDER_CARD_CHANNEL, handler) }
  },

  /** main 推下来的主题偏好。只有提醒卡窗会收到。 */
  onReminderTheme(cb: (pref: unknown) => void): () => void {
    const handler = (_e: IpcRendererEvent, v: unknown): void => { cb(v) }
    ipcRenderer.on(REMINDER_THEME_CHANNEL, handler)
    return () => { ipcRenderer.removeListener(REMINDER_THEME_CHANNEL, handler) }
  },

  /** 卡片报自己的内容高度——只发数字，不收任何东西。 */
  reportReminderHeight(px: number): void {
    if (typeof px === 'number' && Number.isFinite(px)) {
      ipcRenderer.send(REMINDER_HEIGHT_CHANNEL, px)
    }
  },

  /** 「看看我的一天」：main 让主窗切过去。 */
  onOpenMyDay(cb: () => void): () => void {
    const handler = (): void => { cb() }
    ipcRenderer.on(OPEN_MYDAY_CHANNEL, handler)
    return () => { ipcRenderer.removeListener(OPEN_MYDAY_CHANNEL, handler) }
  },

  /* ── 随手记小窗（批次 7）────────────────────────────────────────── */

  /** 小窗被快捷键叫出来了：重读主题/归属、把焦点放进输入框。只有小窗会收到。 */
  onCaptureShow(cb: () => void): () => void {
    const handler = (): void => { cb() }
    ipcRenderer.on(CAPTURE_SHOW_CHANNEL, handler)
    return () => { ipcRenderer.removeListener(CAPTURE_SHOW_CHANNEL, handler) }
  },

  /** 小窗报自己的内容高度——只发数字，不收任何东西。 */
  reportCaptureHeight(px: number): void {
    if (typeof px === 'number' && Number.isFinite(px)) {
      ipcRenderer.send(CAPTURE_HEIGHT_CHANNEL, px)
    }
  },

  /** 小窗打开一条事项。只送 id；主进程再校验，并在截图框选中不唤起主窗。 */
  openCaptureItem(id: string): void {
    if (typeof id !== 'string' || id.length < 1 || id.length > 128) return
    for (let i = 0; i < id.length; i++) {
      const ch = id[i] ?? ''
      if (ch.charCodeAt(0) <= 31 || ch.trim() === '') return
    }
    ipcRenderer.send('capture:open-item', id)
  },
})
