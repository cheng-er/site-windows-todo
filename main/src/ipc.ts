/* 传输壳 A：Electron IPC
 *
 * `docs/architecture/01-架构-进程分工与传输壳.md` §3.1：壳只搬运字节，**不做任何业务判断**。
 * 业务在 core/service，校验与权限在 core/rpc 的 registry。
 * 阶段 4 的 HTTP 壳会是另一个文件，调同一个 registry。
 *
 * 这个文件里唯一属于「壳」的判断只有一条：**这个 sender 是不是我们自己的窗口。**
 * 那是 IPC 特有的问题，HTTP 壳会有它自己的等价物（Origin / session）。
 */

import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent, type WebFrameMain } from 'electron'
import { Rpc } from '@core/rpc.ts'
import { RpcError } from '@core/errors.ts'
import { CaptureAiRequests } from './capture-ai-requests.ts'
import { openItemGuarded } from './main-raise.ts'
import {
  WIDGET_CALL_CHANNEL, WIDGET_METHODS,
  WIDGET_OPEN_ITEM_CHANNEL, WIDGET_OPEN_MAIN_CHANNEL,
} from './widget-service.ts'
import { canUpgradeDatabase, type DatabaseUpgradeResult } from './db-upgrade.ts'
import type { DatabaseUpgradeBlock } from '../../core/src/db-upgrade-result.ts'
import { parseRendererTiming, type RendererTiming } from './startup-timing.ts'

export const RPC_CHANNEL = 'app:rpc'
export const CHANGE_CHANNEL = 'app:changed'
/** 在途 AI 请求表（按窗口隔离）。导出只为让测试能观察取消是否真的生效。 */
export const captureAiRequests = new CaptureAiRequests()

export interface StartupStatusView {
  ok: boolean
  code: string
  summary: string
  dbPath: string
  reportPath: string
  /** R4 细分：损坏 / 被占用 / 不是闪记数据 / 通用。版本拒开走 migration，没有它。 */
  failureKind?: 'corrupt' | 'busy' | 'notadb' | 'generic'
  /** 底部小字里跟在错误代码后面的原始码（SQLITE_CORRUPT 等）；没有就不写。 */
  failureDetail?: string
  /** 存在的升级报告路径；不存在时不给——界面上「打开升级报告」按钮就不显示。 */
  upgradeReportPath?: string
  /** schema 版本拒开时才有：界面按它渲染迁移说明和命令。其他失败没有。 */
  migration?: { found: number; expected: number; commands: string[] }
  upgradeBlocked?: DatabaseUpgradeBlock
}

export interface StartupIpc {
  status: () => StartupStatusView
  openDataDirectory: () => Promise<unknown> | unknown
  openStartupReport: () => Promise<unknown> | unknown
  /** 「打开备份目录」：main 选 `<userData>\备份`，没有就退回 userData。 */
  openBackupDirectory?: () => Promise<unknown> | unknown
  /** 「打开升级报告」：打开最近一次升级报告；没有可开的回报 opened:false。 */
  openUpgradeReport?: () => Promise<unknown> | unknown
  /** 「重新启动」：升级进行中必须拒绝（与退出拦截同一道闸）。 */
  relaunch?: () => Promise<unknown> | unknown
  quit: () => void
  /** 「复制命令」：页面不传文字，main 写自己手上的迁移命令。
   *  零参数是刻意的——剪贴板内容没有校验的必要，校验面越窄越好。 */
  copyMigrationCommand?: () => Promise<unknown> | unknown
  upgradeDatabase?: () => Promise<DatabaseUpgradeResult>
  forceQuitUpgrade?: () => boolean
  canForceQuitUpgrade?: () => boolean
}

/** ui-state.json 的读写口。与 startup.* 同级：壳层直答，不进业务 registry。
 *  它记的是窗口位置/主题这类本机偏好，永远不该成为远程同步面。 */
export interface UiStateIpc {
  /** 启动读一次；返回偏好 + 一次性诊断（文件损坏等） */
  load: () => unknown
  /** renderer 提交偏好补丁；校验与落盘都在 UiStateStore 里 */
  save: (patch: unknown) => unknown
}

/** 谁算「我们自己的窗口」。main 建窗口时登记，关掉时注销。 */
const trusted = new Set<number>()
export type WindowRole = 'main' | 'capture' | 'reminder' | 'widget'
const windowRoles = new Map<number, { window: BrowserWindow; role: WindowRole }>()
let mainWindow: BrowserWindow | undefined

export function trustWindow(win: BrowserWindow, role: WindowRole = 'main'): void {
  /* **id 在登记时就取下来，不要在 `closed` 回调里再读 `win.webContents`。**
   *
   * `closed` 是窗口**已经销毁之后**才触发的，那时候碰它身上任何东西都会抛
   * `TypeError: Object has been destroyed` —— 表现是退出应用时弹一个
   * 「A JavaScript error occurred in the main process」的红叉框，
   * 而那一刻用户以为自己只是点了「退出」。
   *
   * 顺带：抛异常还会让这一行注销失败，id 永远留在 trusted 里。 */
  const id = win.webContents.id
  trusted.add(id)
  windowRoles.set(id, { window: win, role })
  if (role === 'main') mainWindow = win
  win.webContents.on('render-process-gone', () => captureAiRequests.cancel(id))
  win.webContents.on('will-navigate', () => captureAiRequests.cancel(id))
  win.webContents.on('did-start-navigation', (_event, _url, _inPlace, isMainFrame) => {
    if (isMainFrame) captureAiRequests.cancel(id)
  })
  win.on('closed', () => {
    trusted.delete(id)
    windowRoles.delete(id)
    if (mainWindow === win) mainWindow = undefined
    captureAiRequests.cancel(id)
  })
}

/* ── 桌面组件（P4）──────────────────────────────────────────
 * 组件窗也走 trustWindow，但额外记进 widgetSenders——`widget:call`
 * 只认登记过的组件窗。主窗调 RPC 走 app:rpc（全量注册表），
 * 组件窗走 widget:call（WIDGET_METHODS 白名单），两条路分开。 */
const widgetSenders = new Set<number>()

export function trustWidgetWindow(win: BrowserWindow): void {
  trustWindow(win, 'widget')
  const id = win.webContents.id
  widgetSenders.add(id)
  win.on('closed', () => { widgetSenders.delete(id) })
}

/**
 * sender 校验。三条都要过：
 *
 * 1. **必须是主 frame。** 子 frame（iframe）不许调——
 *    页面里若被塞进一个第三方 iframe，它拿不到 preload 的桥，
 *    但 `ipcRenderer` 的消息路由是按 WebContents 走的，主 frame 之外一律拒。
 * 2. **必须是我们建的窗口。** DevTools、扩展、以及将来任何别处创建的 WebContents 都不算。
 * 3. **URL 必须对得上。** 开发态是 vite dev server，打包态是 file://。
 *    页面若被导航到外部地址（`will-navigate` 已经拦了一层，这里是第二层），
 *    它就不再是可信来源。
 */
function isTrustedSender(event: IpcMainInvokeEvent, devUrl: string | undefined): boolean {
  const frame: WebFrameMain | null = event.senderFrame
  if (!frame) return false
  if (frame !== event.sender.mainFrame) return false
  if (!trusted.has(event.sender.id)) return false

  const url = frame.url
  if (devUrl) return url.startsWith(devUrl)
  return url.startsWith('file://')
}

/** 组件窗的 sender 校验：过 trustWindow 三道 + 必须是登记过的组件窗。 */
function isWidgetSender(event: IpcMainInvokeEvent, devUrl: string | undefined): boolean {
  return isTrustedSender(event, devUrl) && widgetSenders.has(event.sender.id)
}

/** 面向主窗口的通用通道用的校验：可信、且**不是组件窗**。
 *  r2-I1：组件窗原本只是普通 trusted，能走 `app:rpc` 调 `items.create` 等任意方法，
 *  等于把 `widget:call` 的白名单整个绕过去。现在按窗口角色分权——
 *  组件窗只有 `widget:*` 三条通道 + 白名单四个方法，其余一律 FORBIDDEN。 */
function isMainUiSender(event: IpcMainInvokeEvent, devUrl: string | undefined): boolean {
  return isTrustedSender(event, devUrl) && !widgetSenders.has(event.sender.id)
}

/** 三个拒开页出口只认登记的主窗口对象；导航不改变窗口角色。 */
function isMainWindowSender(event: IpcMainInvokeEvent, devUrl: string | undefined): boolean {
  if (!isMainUiSender(event, devUrl)) return false
  const registered = windowRoles.get(event.sender.id)
  return registered?.role === 'main' && registered.window === mainWindow
    && event.sender === mainWindow?.webContents
}

export interface IpcOptions {
  /** Resolve only after opening the database or producing its refusal state. */
  ready?: Promise<void>
  waitForServices?: (method: string) => Promise<void> | undefined
  recordStartupTiming?: (batch: RendererTiming) => void
  rpc: Rpc | null
  startup: StartupIpc
  uiState: UiStateIpc
  /** 开发态的 vite 地址；打包态为 undefined */
  devUrl: string | undefined
  /** 拿到当前所有可信窗口，用于广播 */
  windows: () => BrowserWindow[]
  /** 小窗打开一条事项。只收已经校验过的 id，由调用方发给主窗定位。 */
  focusCapturedItem?: (id: string) => void
  /** 组件窗「打开主窗口」——不定位条目，只是把主窗叫出来（带唤起守卫）。 */
  showMainWindow?: () => void
}

/**
 * 桥上传的形状。
 *
 * **返回信封，不 throw。** 两个理由，第二个是踩出来的：
 *
 *   1. contextBridge 跨边界时 Error **只保留 message，自定义属性全丢**——
 *      实测 `Object.assign(new Error(m), {code})` 到 renderer 后 code 没了。
 *      稳定错误码只能装在普通可序列化对象里。
 *   2. `ipcMain.handle` 的 handler 一 throw，**Electron 就往 stderr 打一整段栈**。
 *      正常的「未知方法被拒」也会打，开发时那些噪声会淹掉真正的错误。
 *
 * 早先的写法是 main 抛 Error、把 JSON 编进 message、preload 再用正则抠出来——
 * 能跑通，但那是三层绕路。直接返回信封之后整套都不需要了。
 */
export type Envelope =
  | { ok: true; value: unknown }
  | { ok: false; code: string; message: string }

/** 「打开某条事项」只收一条 id。空白和控制字符在这里丢掉，不进主窗。
 *  随手记小窗和桌面组件共用这一条。 */
function openItemId(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length < 1 || raw.length > 128) return null
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i] ?? ''
    if (ch.charCodeAt(0) <= 31 || ch.trim() === '') return null
  }
  return raw
}

export function installIpc(opts: IpcOptions): () => Promise<void> {
  let closing = false
  const pending = new Set<Promise<Envelope>>()
  const handle = (channel: string, action: (event: IpcMainInvokeEvent, raw: unknown) => Promise<Envelope>) => {
    ipcMain.handle(channel, (event, raw: unknown): Promise<Envelope> => {
      if (closing) return Promise.resolve({ ok: false, code: 'SHUTTING_DOWN', message: '闪记正在退出。' })
      const task = action(event, raw)
      pending.add(task)
      return task.finally(() => { pending.delete(task) })
    })
  }
  let startupReady = !opts.ready
  void opts.ready?.then(() => { startupReady = true })
  ipcMain.on('capture:cancel-recognition', (event, requestId: unknown) => {
    if (!closing && isMainUiSender(event, opts.devUrl) && typeof requestId === 'string' && requestId.length <= 128) {
      captureAiRequests.cancel(event.sender.id, requestId)
    }
  })
  ipcMain.on('capture:open-item', (event, raw: unknown) => {
    const id = openItemId(raw)
    if (closing || !isMainUiSender(event, opts.devUrl) || !opts.focusCapturedItem || !id) return
    openItemGuarded(id, opts.focusCapturedItem)
  })
  /* ── 桌面组件（P4）──────────────────────────────────────────
   * 打开条目与「叫出主窗」是 send 通道；读数据/勾完成/偏好走 widget:call。 */
  ipcMain.on(WIDGET_OPEN_ITEM_CHANNEL, (event, raw: unknown) => {
    const id = openItemId(raw)
    if (closing || !isWidgetSender(event, opts.devUrl) || !opts.focusCapturedItem || !id) return
    openItemGuarded(id, opts.focusCapturedItem)
  })
  ipcMain.on(WIDGET_OPEN_MAIN_CHANNEL, (event) => {
    if (closing || !isWidgetSender(event, opts.devUrl)) return
    opts.showMainWindow?.()
  })
  /* 组件窗的窄 RPC 口：sender 必须是登记过的组件窗，
   * 方法必须在 WIDGET_METHODS 里——其余一律拒，不解释差哪一条。 */
  handle(WIDGET_CALL_CHANNEL, async (event, raw: unknown): Promise<Envelope> => {
    if (!isWidgetSender(event, opts.devUrl)) {
      return { ok: false, code: 'FORBIDDEN', message: '拒绝' }
    }
    const payload = (raw ?? {}) as { method?: unknown; params?: unknown; requestId?: unknown }
    if (typeof payload.method !== 'string' || !WIDGET_METHODS.has(payload.method)) {
      return { ok: false, code: 'FORBIDDEN', message: '该方法不在桌面组件的白名单里' }
    }
    if (!opts.rpc) {
      return { ok: false, code: 'STARTUP_FAILURE', message: '数据未能打开，请在主窗口查看。' }
    }
    try {
      /* 与 app:rpc 同一个 registry——规则只在 core/rpc 一处。
       * 必须 await（dispatch 可能返回 Promise），同上面的注释。 */
      const value: unknown = await opts.rpc.dispatch(
        payload.method, payload.params, 'local', payload.requestId)
      return { ok: true, value }
    } catch (e) {
      const err = e instanceof RpcError ? e : new RpcError('INTERNAL', '内部错误')
      return { ok: false, code: err.code, message: err.message }
    }
  })
  handle(RPC_CHANNEL, async (event, raw: unknown): Promise<Envelope> => {
    /* 组件窗不许走这条：它的业务面只有 widget:call 白名单那四个方法。
     * ui-state / startup 这几个壳层直答同样不答组件窗。 */
    if (!isMainUiSender(event, opts.devUrl)) {
      // 不解释为什么被拒——那等于告诉攻击方还差哪一条
      return { ok: false, code: 'FORBIDDEN', message: '拒绝' }
    }

    const payload = (raw ?? {}) as { method?: unknown; params?: unknown; requestId?: unknown }
    /* 主窗专属的三个出口（I1）：小窗能走通用 RPC，但碰到这三条一律 FORBIDDEN。 */
    if ((payload.method === 'app.openBackupDirectory'
      || payload.method === 'app.openUpgradeReport'
      || payload.method === 'app.relaunch') && !isMainWindowSender(event, opts.devUrl)) {
      return { ok: false, code: 'FORBIDDEN', message: '拒绝' }
    }
    try {
      if (payload.method === 'app.recordStartupTiming') {
        if (!isMainWindowSender(event, opts.devUrl)) return { ok: false, code: 'FORBIDDEN', message: '拒绝' }
        const batch = parseRendererTiming(payload.params)
        if (!batch) return { ok: false, code: 'BAD_PARAMS', message: '计时格式无效' }
        opts.recordStartupTiming?.(batch)
        return { ok: true, value: null }
      }
      if (payload.method === 'app.getUiState') return { ok: true, value: opts.uiState.load() }
      if (!startupReady) await opts.ready
      if (closing) return { ok: false, code: 'SHUTTING_DOWN', message: '闪记正在退出。' }
      if (!isMainUiSender(event, opts.devUrl)) return { ok: false, code: 'FORBIDDEN', message: '拒绝' }
      if (payload.method === 'app.startupStatus') {
        return { ok: true, value: opts.startup.status() }
      }
      if (payload.method === 'app.openDataDirectory') {
        return { ok: true, value: await opts.startup.openDataDirectory() }
      }
      if (payload.method === 'app.openStartupReport') {
        return { ok: true, value: await opts.startup.openStartupReport() }
      }
      if (payload.method === 'app.openBackupDirectory') {
        return { ok: true, value: await opts.startup.openBackupDirectory?.() }
      }
      if (payload.method === 'app.openUpgradeReport') {
        return { ok: true, value: await opts.startup.openUpgradeReport?.() ?? { opened: false } }
      }
      if (payload.method === 'app.relaunch') {
        const v = await opts.startup.relaunch?.()
        if (v && typeof v === 'object' && (v as { relaunched?: unknown }).relaunched === false) {
          return { ok: false, code: 'UPGRADE_RUNNING', message: '正在升级，请稍候' }
        }
        return { ok: true, value: v ?? { relaunched: true } }
      }
      if (payload.method === 'app.canForceQuitUpgrade') {
        return { ok: true, value: !opts.rpc && (opts.startup.canForceQuitUpgrade?.() ?? false) }
      }
      if (payload.method === 'app.forceQuitUpgrade') {
        if (opts.rpc || !opts.startup.forceQuitUpgrade?.())
          return { ok: false, code: 'UPGRADE_EXIT_UNAVAILABLE', message: '仅在升级持续超过 10 分钟时可强制退出' }
        return { ok: true, value: null }
      }
      if (payload.method === 'app.quit') {
        opts.startup.quit()
        return { ok: true, value: null }
      }
      if (payload.method === 'app.copyMigrationCommand') {
        return { ok: true, value: await opts.startup.copyMigrationCommand?.() ?? { copied: false } }
      }
      if (payload.method === 'app.upgradeDatabase') {
        if (opts.rpc || !canUpgradeDatabase(opts.startup.status()) || !opts.startup.upgradeDatabase)
          return { ok: false, code: 'UPGRADE_UNAVAILABLE', message: '仅在旧库导致启动失败时可备份并升级' }
        return { ok: true, value: await opts.startup.upgradeDatabase() }
      }
      if (payload.method === 'app.setUiState') {
        return { ok: true, value: await opts.uiState.save(payload.params) }
      }
      if (!opts.rpc) {
        return { ok: false, code: 'STARTUP_FAILURE', message: '数据未能打开，请在主窗口查看。' }
      }
      /* caller 写死 'local'：IPC 壳只服务本机窗口。
       * 阶段 4 的 HTTP 壳传 'remote'，那时 registry 的 local-only 元数据才起作用。 */
      /* **必须 await。** dispatch 允许返回 Promise（异步方法，如同步引擎），
       * 不 await 的话结构化克隆一个 Promise 会直接炸：
       * 「An object could not be cloned」。实测踩过。 */
      const services = typeof payload.method === 'string' ? opts.waitForServices?.(payload.method) : undefined
      if (services) {
        await services
        if (closing) return { ok: false, code: 'SHUTTING_DOWN', message: '闪记正在退出。' }
        if (!isMainUiSender(event, opts.devUrl)) return { ok: false, code: 'FORBIDDEN', message: '拒绝' }
      }
      const dispatch = () => opts.rpc!.dispatch(payload.method, payload.params, 'local', payload.requestId)
      const cancellable = payload.method === 'capture.recognize' || payload.method === 'ask.run'
      if (cancellable && (typeof payload.requestId !== 'string' || !payload.requestId || payload.requestId.length > 128)) {
        throw new RpcError('BAD_PARAMS', '操作没有完成，请重试。')
      }
      const value: unknown = await (cancellable && typeof payload.requestId === 'string'
        ? captureAiRequests.run(event.sender.id, payload.requestId, dispatch, payload.method as string) : dispatch())
      return { ok: true, value }
    } catch (e) {
      const err = e instanceof RpcError ? e : new RpcError('INTERNAL', '内部错误')
      /* **内部细节一律不出 main**：stack、数据库路径、SQL 原文，
       * 任何一样漏到 renderer 都可能再漏到远程。RpcError 的 message 是我们自己写死的，
       * 不是 RpcError 的一律换成「内部错误」。 */
      return { ok: false, code: err.code, message: err.message }
    }
  })
  return async () => {
    closing = true
    await Promise.allSettled(pending)
  }
}

/**
 * 广播「缓存已失效」。
 *
 * **必须在事务 commit 之后调**（§3.3）。这里没法强制，但调用点只有一个：
 * `Rpc` 的 onChange，而它是在 service 的 #apply 返回之后才触发的——
 * #apply 返回时事务已经 commit。
 *
 * 广播只是提示，不带数据。订阅方拿到就全量重拉，所以丢一条、乱序、
 * 或者被合并都不会导致状态错，最多是多拉一次。
 */
export function broadcastChange(windows: BrowserWindow[], revision: number): void {
  for (const win of windows) {
    try {
      if (win.isDestroyed()) continue
      win.webContents.send(CHANGE_CHANNEL, revision)
    } catch (error) {
      // A closing window must not interrupt other windows or the caller's SSE broadcast.
      console.warn('窗口变更广播失败', error)
    }
  }
}
