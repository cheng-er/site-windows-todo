/* 随手记服务（P1 批次 7）—— 全局快捷键 ＋ 小窗开合 ＋ 设置/草稿的本机存储
 *
 * 和 reminder-service.ts 同一个套路：**自己不 import electron**，
 * 窗口、快捷键注册、鼠标所在屏幕全走注入的窄接口，测试用桩就能把整套跑起来。
 * 真 Electron 的装配在 capture-window.ts。
 *
 * 三条边界纪律（任务单 §3.1～§3.3）：
 *   · **主窗口一下都不碰**——依赖里根本没有它；小窗没有 parent，不进任务栏；
 *   · 用户主动按快捷键叫出来的，所以**要拿焦点**（show + focus），这点和提醒卡片相反；
 *   · 快捷键、默认记到、没保存的草稿都存 `meta`，本机、不同步。
 */

import type { Db } from '@core/db.ts'
import { pinFloatingWindow } from './capture-topmost.ts'
import {
  CAPTURE_DEFAULT_SHORTCUTS, META_CAPTURE_BATCHES, META_CAPTURE_STATE, captureShortcutProblem,
} from '@core/types.ts'

/** 小窗的窄接口——真窗口在 capture-window.ts，测试里是桩。 */
export interface CaptureWindowLike {
  isDestroyed(): boolean
  isVisible(): boolean
  isFocused(): boolean
  show(): void
  hide(): void
  focus(): void
  /** 交出焦点：Windows 上会把前台还给 Z 序里下一个可见窗口（通常就是叫出小窗之前那个软件） */
  blur(): void
  setAlwaysOnTop(flag: boolean, level?: 'pop-up-menu'): void
  setBounds(b: Rect): void
  webContents: {
    send(channel: string, payload?: unknown): void
    isLoading(): boolean
  }
}

/** 窗口工厂要的回调：失焦收起、报内容高度、被外部销毁。 */
export interface CaptureWinHandlers {
  onBlur(): void
  onHeight(px: number): void
  onClosed(): void
}

export interface Rect { x: number; y: number; width: number; height: number }

/** 截图会话查询。实现必须读 CaptureShotService 已有会话，不能另存一份布尔量。 */
export interface CaptureShotSessionView {
  isSelecting(): boolean
  refocusSelectors(): void
}

export interface CaptureDeps {
  db: Db
  createWin: (h: CaptureWinHandlers) => CaptureWindowLike
  /** 鼠标此刻所在那块屏幕的工作区 */
  cursorWorkArea: () => Rect
  /** 注册一个全局快捷键；返回 false = 被占用（实验 E3 的结论） */
  register: (accel: string, onPress: () => void) => boolean
  unregister: (accel: string) => void
  /** 本软件别的功能已经占着它（快速添加的 Ctrl+Alt+N） */
  ownedElsewhere?: (accel: string) => boolean
  /** 框选进行中的会话视图；托盘/菜单不走 toggle，见交付说明 r7 */
  shotSession?: CaptureShotSessionView
}

/** 小窗内容宽度（任务单 §3.2「宽约 640」），不含出血 */
export const CAPTURE_WIDTH = 640
/** 四周给圆角投影留的透明出血。**与 app/src/capture/capture.css 的 body margin 同步改。** */
export const CAPTURE_BLEED = 24
/** 内容高度回报之前先按这个高度就位 */
const DEFAULT_H = 200

/** 主进程广播给小窗：「你刚被叫出来了」——小窗据此重读主题/归属、把焦点放进输入框 */
export const CAPTURE_SHOW_CHANNEL = 'capture:show'
/** 小窗报内容高度上来 */
export const CAPTURE_HEIGHT_CHANNEL = 'capture:height'

const META_SHORTCUT = 'capture_shortcut'
const META_SETTINGS = 'capture_settings'
/* 暂存的键和 items.createDrafts 清它用的是同一个常量（core/types.ts）——保存成功与清暂存同一个事务 */
const META_STATE = META_CAPTURE_STATE

export type CaptureDefaultSide = 'follow' | 'work' | 'daily'

/** 设置页看到的样子。status：ok 已生效 · all-taken 四个默认都被占 · taken 存的那个这次注册不上 */
export interface CaptureSettingsView {
  accelerator: string | null
  status: 'ok' | 'all-taken' | 'taken'
  defaultSide: CaptureDefaultSide
}

/** 窗口选项。放在这里（不在 capture-window.ts）是为了测得到：
 *  **没有 parent**——有 parent 的话弹小窗会把主窗口一起带到前面。
 *  底色必须全透明：给了不透明底色，四周出血会画成一圈实心方块（实机截图踩过）。 */
export function captureWindowOptions(o: { preload: string }) {
  return {
    width: CAPTURE_WIDTH + CAPTURE_BLEED * 2,
    height: DEFAULT_H,
    frame: false,
    transparent: true,
    resizable: false,
    show: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    focusable: true,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: o.preload,
      additionalArguments: [`--business-zone=${Intl.DateTimeFormat().resolvedOptions().timeZone}`],
      /* 三条安全设置和主窗一样写死（`01-架构` §3.2） */
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  }
}

function metaGet(db: Db, k: string): string | undefined {
  return db.get<{ v: string }>('SELECT v FROM meta WHERE k = ?', k)?.v
}

function metaSet(db: Db, k: string, v: string): void {
  db.run('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v', k, v)
}

export class CaptureService {
  readonly #d: CaptureDeps
  #win: CaptureWindowLike | null = null
  /** 当前真的注册着的那个（注册失败时为 null） */
  #active: string | null = null
  #status: CaptureSettingsView['status'] = 'ok'
  #top = 0
  #height = 0
  #area: Rect | null = null
  #disposed = false

  constructor(deps: CaptureDeps) { this.#d = deps }

  /** 退出前撤快捷键、隐藏小窗；窗口回调仅操作内存和窗口。 */
  dispose(): void {
    if (this.#disposed) return
    this.#disposed = true
    if (this.#active) { this.#d.unregister(this.#active); this.#active = null }
    this.hide()
  }

  /* ── 快捷键 ───────────────────────────────────────────────── */

  /** 启动：存过就只注册存的那个；没存过依次试默认的四个，第一个成功的存下来。 */
  start(): void {
    if (this.#disposed) return
    const stored = metaGet(this.#d.db, META_SHORTCUT)
    if (stored) {
      if (this.#d.register(stored, this.#onPress)) {
        this.#active = stored
        this.#status = 'ok'
      } else {
        /* 不偷换成默认——用户录过的，换掉他会以为自己的键失灵了；设置页标出来让他重录 */
        this.#active = null
        this.#status = 'taken'
        console.warn(`  随手记快捷键 ${stored} 这次没注册上（可能被别的软件占用）`)
      }
      return
    }
    for (const accel of CAPTURE_DEFAULT_SHORTCUTS) {
      if (this.#d.register(accel, this.#onPress)) {
        this.#active = accel
        this.#status = 'ok'
        metaSet(this.#d.db, META_SHORTCUT, accel)
        return
      }
    }
    /* 四个都被占：不注册、不存——下次启动再按「首次」试 */
    this.#active = null
    this.#status = 'all-taken'
    console.warn('  随手记的默认快捷键都被占用了，请在设置里录一个')
  }

  /** 录好一个新组合键：先试注册新的，成功才撤旧的；失败旧的原样留着。 */
  record(input: { accelerator: string }): unknown {
    const accel = input.accelerator
    const why = captureShortcutProblem(accel)
    if (why) return { ok: false, message: why, settings: this.settings() }
    if (accel === this.#active) return { ok: true, settings: this.settings() }
    if (this.#d.ownedElsewhere?.(accel)) {
      return { ok: false, message: `${accel} 已被本软件的「快速添加」占用，换一个`, settings: this.settings() }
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

  settings(): CaptureSettingsView {
    return {
      accelerator: this.#status === 'taken' ? (metaGet(this.#d.db, META_SHORTCUT) ?? null) : this.#active,
      status: this.#status,
      defaultSide: this.#loadSide(),
    }
  }

  configure(patch: { defaultSide?: CaptureDefaultSide }): CaptureSettingsView {
    if (patch.defaultSide) metaSet(this.#d.db, META_SETTINGS, JSON.stringify({ defaultSide: patch.defaultSide }))
    return this.settings()
  }

  #loadSide(): CaptureDefaultSide {
    try {
      const v = (JSON.parse(metaGet(this.#d.db, META_SETTINGS) ?? '{}') as { defaultSide?: unknown }).defaultSide
      return v === 'work' || v === 'daily' ? v : 'follow'
    } catch {
      return 'follow'
    }
  }

  /* ── 没保存的字和草稿（不透明 JSON，形状归小窗管） ──────────── */

  state(): string | null {
    return metaGet(this.#d.db, META_STATE) ?? null
  }

  /** 存暂存。**已经提交过的那一批不写回来**（r2 F1）：保存进行中窗口失焦会补存一次，
   *  那一下带的还是刚提交的草稿，写回去重启就又能再存一份。 */
  saveState(input: { state: string }): { ok: true } {
    if (this.#committed(input.state)) return { ok: true }
    metaSet(this.#d.db, META_STATE, input.state)
    return { ok: true }
  }

  #committed(raw: string): boolean {
    let batchId: unknown
    try { batchId = (JSON.parse(raw) as { batchId?: unknown } | null)?.batchId } catch { return false }
    if (typeof batchId !== 'string' || !batchId) return false
    try {
      const done: unknown = JSON.parse(metaGet(this.#d.db, META_CAPTURE_BATCHES) ?? '[]')
      return Array.isArray(done) && done.includes(batchId)
    } catch {
      return false
    }
  }

  /* ── 小窗开合 ─────────────────────────────────────────────── */

  /** 按快捷键：没显示就弹出，显示着就收起。截图框选进行中什么都不做，只把焦点还给框选窗。 */
  toggle(): void {
    if (this.#disposed) return
    if (this.#d.shotSession?.isSelecting()) {
      this.#d.shotSession.refocusSelectors()
      return
    }
    const w = this.#win
    if (w && !w.isDestroyed() && w.isVisible()) this.hide()
    else this.show()
  }

  show(): void {
    if (this.#disposed) return
    const win = this.#ensureWin()
    /* 每次弹出都重新取鼠标所在的屏幕 */
    const area = this.#d.cursorWorkArea()
    this.#area = area
    this.#top = area.y + Math.round(area.height / 3) - CAPTURE_BLEED
    this.#place(win)
    if (!win.webContents.isLoading()) win.webContents.send(CAPTURE_SHOW_CHANNEL)
    win.show()
    /* 显示后使用共用层级，避免默认 floating 随任务栏失去置顶位（r3 F2）。 */
    pinFloatingWindow(win)
    /* 用户主动叫出来的，要拿焦点——输入框的焦点由小窗收到 capture:show 后自己放 */
    win.focus()
  }

  /** 收起。**不清任何东西**——字和草稿留在小窗里、也在 meta 里。
   *  自己还拿着焦点时（Esc、再按快捷键、保存后）先交出焦点再藏：
   *  光 hide 的话 Windows 不一定把前台还回去，前台会停在一扇看不见的窗上，
   *  用户接着打的字没地方去（实机踩过）。交焦点是把前台给 Z 序里的下一扇窗，
   *  所以先退出置顶层——不然下一扇是任务栏这类置顶窗（也是实机踩过）；
   *  退出置顶后下一扇就是叫出小窗之前在前台的那个软件。下次弹出时 show() 会重新置顶。
   *  失焦收起那条路本来就不在前台，不用交。 */
  hide(): { ok: true } {
    const w = this.#win
    if (w && !w.isDestroyed() && w.isVisible()) {
      if (w.isFocused()) {
        w.setAlwaysOnTop(false)
        w.blur()
      }
      w.hide()
    }
    return { ok: true }
  }

  /** 内容高度回报（含四周出血）。顶边不动；长到放不下就往上让，始终在工作区里。 */
  setHeight(px: number): void {
    const win = this.#win
    if (!win || win.isDestroyed() || !this.#area) return
    const h = Math.max(CAPTURE_BLEED * 2 + 60, Math.min(Math.ceil(px), this.#area.height))
    if (h === this.#height) return
    this.#height = h
    this.#place(win)
  }

  #place(win: CaptureWindowLike): void {
    const area = this.#area
    if (!area) return
    const width = CAPTURE_WIDTH + CAPTURE_BLEED * 2
    const height = this.#height > 0 ? this.#height : DEFAULT_H
    const bottom = area.y + area.height
    const y = Math.max(area.y, Math.min(this.#top, bottom - height))
    win.setBounds({ x: area.x + Math.round((area.width - width) / 2), y, width, height })
  }

  #ensureWin(): CaptureWindowLike {
    if (this.#win && !this.#win.isDestroyed()) return this.#win
    this.#height = 0
    this.#win = this.#d.createWin({
      /* 点到外面 = 收起，字留着（任务单 §3.3） */
      onBlur: () => { this.hide() },
      onHeight: (px) => { this.setHeight(px) },
      onClosed: () => { this.#win = null },
    })
    return this.#win
  }
}
