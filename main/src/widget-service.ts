/* 桌面组件 —— 注入式服务（P4）
 *
 * 照随手记（capture-service.ts）的写法：
 *   · 本文件一个 Electron API 都不碰——窗口、工作区、快捷键全是注入的窄接口，
 *     真装配在 widget-window.ts，测试里换桩；
 *   · 偏好（视图/归属/置顶/开合/位置）存 meta 的 `widget_prefs`，快捷键存
 *     `widget_shortcut`——只在本机、不进业务库、不同步（与随手记同一取舍）；
 *   · 与主窗互不干扰：**没有 parent、不进任务栏**；
 *     启动恢复一律 `showInactive`——小窗是自己回来的，不该抢焦点。
 *
 * 开合语义：`open` 记的是「应该开着」——勾掉托盘项/点组件上的 ✕ = 关，
 * 下次启动不恢复；勾上 = 开，下次启动自己回来。
 */

import type { Db } from '@core/db.ts'
import {
  captureShortcutProblem, WIDGET_DEFAULT_SHORTCUTS,
  type WidgetPrefs, type WidgetPrefsPatch, type WidgetSettingsView,
} from '@core/types.ts'
import { pinFloatingWindow } from './capture-topmost.ts'
import { fitRectToAreas, type Rect } from './ui-state.ts'

/** 与任务单同源——组件最小尺寸；默认尺寸。改这里，widgetWindowOptions 一起跟着走。 */
export const WIDGET_MIN = { width: 300, height: 360 }
export const WIDGET_DEFAULT_SIZE = { width: 420, height: 500 }
/** 没存过位置时摆主工作区右下角，留的边距。 */
const WIDGET_MARGIN = 24
/** 拖动/缩放连发事件，攒多久写一次位置 */
const BOUNDS_SAVE_MS = 350

/* IPC 通道名——组件窗专用的窄口，与主窗的 app:rpc 分开（白名单见 WIDGET_METHODS）。 */
export const WIDGET_CALL_CHANNEL = 'widget:call'
export const WIDGET_OPEN_MAIN_CHANNEL = 'widget:open-main'
export const WIDGET_OPEN_ITEM_CHANNEL = 'widget:open-item'

/** 组件窗底色：与 tokens.css 的 --bg 同值（1.4.4 只有一套浅色主题）。
 *  建窗时就定下，必须和 --bg 一致，否则首帧先闪一下别的底色。 */
export const WIDGET_WINDOW_BG = '#ffffff'

/** 组件窗允许调的 RPC 方法——任务单的白名单：看数据、勾完成/撤销、自身偏好。
 *  打开主窗口/定位条目不走 RPC，走上面两个 send 通道（sender 校验在 ipc.ts）。 */
export const WIDGET_METHODS: ReadonlySet<string> = new Set([
  'items.list', 'items.toggleDone', 'items.undoDone', 'widget.settings', 'widget.configure',
  'widget.hover',
])

const META_PREFS = 'widget_prefs'
const META_SHORTCUT = 'widget_shortcut'

export interface WidgetBounds { x?: number; y?: number; width: number; height: number }

/** 服务问窗口的窄口——BrowserWindow 的子集，测试用桩。 */
export interface WidgetWindowLike {
  isDestroyed(): boolean
  isVisible(): boolean
  show(): void
  /** 启动恢复专用——不抢焦点 */
  showInactive(): void
  hide(): void
  focus(): void
  getBounds(): Rect
  setBounds(b: WidgetBounds): void
  setOpacity(value: number): void
  setAlwaysOnTop(flag: boolean, level?: 'pop-up-menu'): void
  webContents: { send(channel: string, payload?: unknown): void }
}

/** 窗口回报给服务的事——装配层（widget-window.ts）接真事件。 */
export interface WidgetWinHandlers {
  onClosed(): void
  /** Alt+F4 / 系统级关闭请求——对常驻组件那是「隐藏」，不是销毁 */
  onCloseRequested(): void
  /** 移动/缩放连发（moved + resized 都接这里，服务内部防抖） */
  onMovedOrResized(): void
}

export interface WidgetDeps {
  db: Db
  /** 建窗口。bounds/pinned 服务已算好，装配层只负责摆上去 */
  createWin(handlers: WidgetWinHandlers, bounds: Required<WidgetBounds>, pinned: boolean): WidgetWindowLike
  /** 全部显示器的工作区 */
  workAreas(): Rect[]
  primaryArea(): Rect
  /** 显示器增删/分辨率变化时回调（装配层接 screen 事件） */
  watchDisplays?(cb: () => void): void
  register(accel: string, onPress: () => void): boolean
  unregister(accel: string): void
  /** 本软件别的功能占着的全局快捷键（随手记） */
  ownedElsewhere?(accel: string): boolean
  /** 开合态变了——装配层拿去刷托盘勾 */
  onVisibility?(): void
}

/** 窗口选项放这里（不在 widget-window.ts）是为了测得到。
 *  无 parent、skipTaskbar、resizable、不开 transparent（圆角交给系统 roundedCorners，
 *  Win11 无边框窗自带）——全是任务单的硬要求。 */
export function widgetWindowOptions(o: {
  preload: string
  bounds: Required<WidgetBounds>
  pinned: boolean
  /** 窗口底色：与 tokens.css 的 --bg 同值，免得首帧闪一下别的底色 */
  background: string
}) {
  return {
    x: o.bounds.x,
    y: o.bounds.y,
    width: o.bounds.width,
    height: o.bounds.height,
    minWidth: WIDGET_MIN.width,
    minHeight: WIDGET_MIN.height,
    frame: false,
    transparent: false,
    resizable: true,
    show: false,
    skipTaskbar: true,
    alwaysOnTop: o.pinned,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    focusable: true,
    roundedCorners: true,
    backgroundColor: o.background,
    webPreferences: {
      v8CacheOptions: 'bypassHeatCheck' as const,
      preload: o.preload,
      additionalArguments: [`--business-zone=${Intl.DateTimeFormat().resolvedOptions().timeZone}`],
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  }
}

const WIDGET_VIEWS = new Set(['quad', 'month'])
const WIDGET_DOMAINS = new Set(['work', 'daily', 'all'])
const isFiniteNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/** 磁盘上的 prefs → 合法 WidgetPrefs。坏值逐字段丢，不连坐（同 ui-state 的取舍）。 */
function sanitizePrefs(raw: unknown): WidgetPrefs {
  const def: WidgetPrefs = { view: 'quad', domain: 'work', pinned: false, open: false, opacity: 1, hoverOpaque: true }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return def
  const o = raw as Record<string, unknown>
  if (typeof o['view'] === 'string' && WIDGET_VIEWS.has(o['view'])) def.view = o['view'] as WidgetPrefs['view']
  if (typeof o['domain'] === 'string' && WIDGET_DOMAINS.has(o['domain'])) def.domain = o['domain'] as WidgetPrefs['domain']
  if (typeof o['pinned'] === 'boolean') def.pinned = o['pinned']
  if (typeof o['open'] === 'boolean') def.open = o['open']
  if (isFiniteNum(o['opacity'])) def.opacity = Math.max(0.4, Math.min(1, o['opacity']))
  if (typeof o['hoverOpaque'] === 'boolean') def.hoverOpaque = o['hoverOpaque']
  const b = o['bounds']
  if (b !== null && typeof b === 'object' && !Array.isArray(b)) {
    const r = b as Record<string, unknown>
    if (isFiniteNum(r['x']) && isFiniteNum(r['y']) && isFiniteNum(r['width']) && r['width'] > 0 && isFiniteNum(r['height']) && r['height'] > 0) {
      def.bounds = {
        x: Math.round(r['x']), y: Math.round(r['y']),
        width: Math.round(r['width']), height: Math.round(r['height']),
      }
    }
  }
  return def
}

function metaGet(db: Db, k: string): string | undefined {
  return db.get<{ v: string }>('SELECT v FROM meta WHERE k = ?', k)?.v
}

function metaSet(db: Db, k: string, v: string): void {
  db.run('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v', k, v)
}

export class WidgetService {
  readonly #d: WidgetDeps
  #win: WidgetWindowLike | null = null
  #prefs: WidgetPrefs
  /** 当前真的注册着的快捷键 */
  #active: string | null = null
  #status: 'ok' | 'all-taken' | 'taken' = 'ok'
  #boundsTimer: ReturnType<typeof setTimeout> | null = null
  #hoverTimer: ReturnType<typeof setTimeout> | null = null
  #hovered = false
  #disposed = false

  constructor(deps: WidgetDeps) {
    this.#d = deps
    this.#prefs = this.#loadPrefs()
    this.#d.watchDisplays?.(() => this.#refitBounds())
  }

  /* ── 生命周期 ─────────────────────────────────────────────── */

  /** 注册快捷键；上次开着就自己回来（showInactive，不抢焦点）。 */
  start(): void {
    if (this.#disposed) return
    this.#registerShortcut()
    if (this.#prefs.open) this.#restore()
    /* 服务就位也放一炮开合通知——托盘菜单比服务先建（勾选读 isOpen，
     * 不刷一次永远停在「未开」的初值），设置页同理（r2-N2）。 */
    this.#d.onVisibility?.()
  }

  /** 关库前写完位置并收窗；保留 open 偏好供下次恢复。 */
  dispose(): void {
    if (this.#disposed) return
    this.#resetHover()
    if (this.#active) { this.#d.unregister(this.#active); this.#active = null }
    this.#flushBounds()
    this.#disposed = true
    if (this.#win && !this.#win.isDestroyed()) this.#win.hide()
  }

  /* ── 快捷键 ───────────────────────────────────────────────── */

  #registerShortcut(): void {
    const stored = metaGet(this.#d.db, META_SHORTCUT)
    if (stored) {
      if (this.#d.register(stored, this.#onPress)) {
        this.#active = stored
        this.#status = 'ok'
      } else {
        /* 不偷换成默认——用户录过的，换掉他会以为键失灵了；设置页标出来让他重录 */
        this.#active = null
        this.#status = 'taken'
        console.warn(`  桌面组件快捷键 ${stored} 这次没注册上（可能被别的软件占用）`)
      }
      return
    }
    for (const accel of WIDGET_DEFAULT_SHORTCUTS) {
      if (this.#d.ownedElsewhere?.(accel)) continue
      if (this.#d.register(accel, this.#onPress)) {
        this.#active = accel
        this.#status = 'ok'
        metaSet(this.#d.db, META_SHORTCUT, accel)
        return
      }
    }
    this.#active = null
    this.#status = 'all-taken'
    console.warn('  桌面组件的默认快捷键被占用了，请在设置里录一个')
  }

  /** 录新组合键：先试注册新的，成功才撤旧的；失败旧的原样留着。 */
  record(input: { accelerator: string }): unknown {
    const accel = input.accelerator
    const why = captureShortcutProblem(accel)
    if (why) return { ok: false, message: why, settings: this.settings() }
    if (accel === this.#active) return { ok: true, settings: this.settings() }
    if (this.#d.ownedElsewhere?.(accel)) {
      return { ok: false, message: `${accel} 已被本软件的其它功能占用，换一个`, settings: this.settings() }
    }
    if (!this.#d.register(accel, this.#onPress)) {
      return { ok: false, message: `${accel} 已被别的软件占用，换一个`, settings: this.settings() }
    }
    if (this.#active) this.#d.unregister(this.#active)
    this.#active = accel
    this.#status = 'ok'
    metaSet(this.#d.db, META_SHORTCUT, accel)
    return { ok: true, settings: this.settings() }
  }

  readonly #onPress = (): void => { this.toggle() }

  /* ── 设置 ─────────────────────────────────────────────────── */

  settings(): WidgetSettingsView {
    return {
      accelerator: this.#status === 'taken' ? (metaGet(this.#d.db, META_SHORTCUT) ?? null) : this.#active,
      status: this.#status,
      view: this.#prefs.view,
      domain: this.#prefs.domain,
      pinned: this.#prefs.pinned,
      open: this.#prefs.open,
      opacity: this.#prefs.opacity,
      hoverOpaque: this.#prefs.hoverOpaque,
      ...(this.#prefs.bounds ? { bounds: { ...this.#prefs.bounds } } : {}),
    }
  }

  /** 改组件自身偏好（params 已过 rpc 白名单校验，这里只管生效+落盘）。 */
  configure(patch: WidgetPrefsPatch): WidgetSettingsView {
    if (patch.opacity !== undefined) this.#prefs.opacity = Math.max(0.4, Math.min(1, patch.opacity))
    if (patch.hoverOpaque !== undefined) this.#prefs.hoverOpaque = patch.hoverOpaque
    if (patch.opacity !== undefined || patch.hoverOpaque !== undefined) {
      this.#cancelHoverTimer()
      this.#applyOpacity()
    }
    if (patch.view !== undefined) this.#prefs.view = patch.view
    if (patch.domain !== undefined) this.#prefs.domain = patch.domain
    if (patch.pinned !== undefined) {
      this.#prefs.pinned = patch.pinned
      this.#applyPinned()
    }
    if (patch.open !== undefined) {
      if (patch.open) this.#show(true)
      else this.#hide()
    }
    this.#savePrefs()
    return this.settings()
  }

  /* ── 开合 ─────────────────────────────────────────────────── */

  /** Alt+F4 等系统级关闭请求 → 隐藏（装配层把 close 事件拦到这里）。 */
  hide(): void { this.#hide() }

  /** 托盘勾选看到的「开着没」——记的是「应该开着」。 */
  isOpen(): boolean { return this.#prefs.open }

  toggle(): void {
    if (this.#disposed) return
    const w = this.#win
    /* #show/#hide 各自已经会通知 onVisibility，这里不重复 */
    if (w && !w.isDestroyed() && w.isVisible()) this.#hide()
    else this.#show(true)
  }

  /** 打开（快捷键/托盘/设置）。用户主动叫的，拿焦点没毛病。 */
  #show(focus: boolean): void {
    if (this.#disposed) return
    const w = this.#ensureWin()
    /* 藏着的时候显示器可能被拔/变——每次亮出来前重新收进可见区 */
    this.#fitOnto(w)
    w.show()
    if (focus) w.focus()
    if (this.#prefs.pinned) pinFloatingWindow(w)
    if (!this.#prefs.open) { this.#prefs.open = true; this.#savePrefs() }
    this.#d.onVisibility?.()
  }

  /** 启动恢复：只是「回来」，不是「叫我」——showInactive，绝不抢焦点。 */
  #restore(): void {
    const w = this.#ensureWin()
    if (w.isVisible()) return
    w.showInactive()
    if (this.#prefs.pinned) pinFloatingWindow(w)
  }

  /** 隐藏（组件上的 ✕、托盘勾掉、设置关）。窗留着，位置不变。 */
  #hide(): void {
    if (this.#disposed) return
    this.#resetHover()
    this.#flushBounds()
    const w = this.#win
    if (w && !w.isDestroyed() && w.isVisible()) w.hide()
    if (this.#prefs.open) { this.#prefs.open = false; this.#savePrefs() }
    this.#d.onVisibility?.()
  }

  /* ── 窗口与几何 ───────────────────────────────────────────── */

  #ensureWin(): WidgetWindowLike {
    if (this.#win && !this.#win.isDestroyed()) return this.#win
    this.#win = this.#d.createWin(this.#handlers(), this.#planBounds(), this.#prefs.pinned)
    // 同步建窗后立刻应用；早于异步 ready-to-show，首帧使用正确的不透明度。
    this.#applyOpacity()
    return this.#win
  }

  #handlers(): WidgetWinHandlers {
    return {
      onClosed: () => { this.#resetHover(); this.#win = null },
      onCloseRequested: () => { if (!this.#disposed) this.#hide() },
      onMovedOrResized: () => this.#scheduleBoundsSave(),
    }
  }

  /** 矩形纠正 + 落位兜底：fit 丢掉坐标（完全离屏/没存过）时摆主工作区右下角。 */
  #fitAndPlace(b: WidgetBounds): Required<WidgetBounds> {
    const primary = this.#d.primaryArea()
    const fit = fitRectToAreas(b, this.#areas(), WIDGET_MIN, primary)
    /* 回退摆放也要整个落在工作区里：留白取 min(24, 剩余空间)——
     * 工作区比窗矮时还减固定 24，顶边会被推出屏外（r2-I4：800×400 实测 y=-24）。 */
    const spareX = Math.max(0, primary.width - fit.width)
    const spareY = Math.max(0, primary.height - fit.height)
    return {
      x: fit.x ?? primary.x + spareX - Math.min(WIDGET_MARGIN, spareX),
      y: fit.y ?? primary.y + spareY - Math.min(WIDGET_MARGIN, spareY),
      width: fit.width,
      height: fit.height,
    }
  }

  /** 窗口矩形：存过就按存的（收进当前工作区）；没存过摆主工作区右下角。 */
  #planBounds(): Required<WidgetBounds> {
    const saved = this.#prefs.bounds
    if (saved) return this.#fitAndPlace(saved)
    const primary = this.#d.primaryArea()
    return this.#fitAndPlace({
      x: primary.x + primary.width - WIDGET_DEFAULT_SIZE.width - WIDGET_MARGIN,
      y: primary.y + primary.height - WIDGET_DEFAULT_SIZE.height - WIDGET_MARGIN,
      ...WIDGET_DEFAULT_SIZE,
    })
  }

  #areas(): Rect[] {
    const areas = this.#d.workAreas()
    return areas.length > 0 ? areas : [this.#d.primaryArea()]
  }

  /** 显示器变了 → 把窗口收进还看得见的地方（任务单：越界自动挪回）。 */
  #refitBounds(): void {
    if (this.#disposed) return
    const w = this.#win
    if (!w || w.isDestroyed()) return
    const fit = this.#fitAndPlace(w.getBounds())
    w.setBounds(fit)
    this.#prefs.bounds = { x: fit.x, y: fit.y, width: fit.width, height: fit.height }
    this.#savePrefs()
  }

  /** 藏着期间屏可能变了——亮出来前按当前矩形收一遍。 */
  #fitOnto(w: WidgetWindowLike): void {
    const fit = this.#fitAndPlace(w.getBounds())
    const cur = w.getBounds()
    if (fit.x !== cur.x || fit.y !== cur.y || fit.width !== cur.width || fit.height !== cur.height) {
      w.setBounds(fit)
    }
  }

  /** 移动/缩放**即时缓存**最新位置到内存偏好，防抖只推迟「写盘」——
   *  退出路径上窗口销毁常比 350ms 先到，不缓存就把最后一次移动丢了（r2-N4）。 */
  #scheduleBoundsSave(): void {
    if (this.#disposed) return
    const w = this.#win
    if (w && !w.isDestroyed()) {
      const b = w.getBounds()
      this.#prefs.bounds = { x: b.x, y: b.y, width: b.width, height: b.height }
    }
    if (this.#boundsTimer) clearTimeout(this.#boundsTimer)
    this.#boundsTimer = setTimeout(() => { this.#boundsTimer = null; this.#saveBounds() }, BOUNDS_SAVE_MS)
  }

  /** 写位置前顺手把跑出工作区的窗钳回来；窗已不在就跳过钳制，但仍把缓存位置写出去。 */
  #saveBounds(): void {
    const w = this.#win
    if (w && !w.isDestroyed() && w.isVisible()) {
      const b = w.getBounds()
      const fit = this.#fitAndPlace(b)
      if (fit.x !== b.x || fit.y !== b.y || fit.width !== b.width || fit.height !== b.height) {
        w.setBounds(fit)
      }
      this.#prefs.bounds = { x: fit.x, y: fit.y, width: fit.width, height: fit.height }
    }
    this.#savePrefs()
  }

  #flushBounds(): void {
    if (this.#boundsTimer) { clearTimeout(this.#boundsTimer); this.#boundsTimer = null }
    this.#saveBounds()
  }

  #applyPinned(): void {
    const w = this.#win
    if (!w || w.isDestroyed()) return
    if (this.#prefs.pinned) pinFloatingWindow(w)
    else w.setAlwaysOnTop(false)
  }

  hover({ inside }: { inside: boolean }): { ok: true } {
    if (!this.#prefs.open || !this.#win || this.#win.isDestroyed()) return { ok: true }
    // 仅跟踪指针，避免关闭悬停恢复期间错过 leave；无需效果时不建计时器、不调用窗口。
    this.#hovered = inside
    if (this.#prefs.opacity === 1 || !this.#prefs.hoverOpaque) return { ok: true }
    this.#cancelHoverTimer()
    // 保存最新指针状态；配置更新时也立即按它生效。
    this.#hoverTimer = setTimeout(() => {
      this.#hoverTimer = null
      this.#applyOpacity()
    }, 150)
    return { ok: true }
  }

  #applyOpacity(): void {
    const w = this.#win
    if (!w || w.isDestroyed()) return
    w.setOpacity(this.#prefs.hoverOpaque && this.#hovered ? 1 : this.#prefs.opacity)
  }

  #cancelHoverTimer(): void {
    if (this.#hoverTimer !== null) clearTimeout(this.#hoverTimer)
    this.#hoverTimer = null
  }

  #resetHover(): void {
    this.#cancelHoverTimer()
    const wasHovered = this.#hovered
    this.#hovered = false
    if (wasHovered) this.#applyOpacity()
  }

  /* ── 偏好存取 ─────────────────────────────────────────────── */

  #loadPrefs(): WidgetPrefs {
    try {
      return sanitizePrefs(JSON.parse(metaGet(this.#d.db, META_PREFS) ?? '{}'))
    } catch {
      return sanitizePrefs(null)
    }
  }

  #savePrefs(): void {
    if (this.#disposed) return
    metaSet(this.#d.db, META_PREFS, JSON.stringify(this.#prefs))
  }
}
