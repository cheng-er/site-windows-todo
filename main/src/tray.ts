/* 托盘 —— 照 `app/src/components/SystemShapes.tsx` 的形态稿实现
 *
 * 形态稿定下的几条，逐条落地：
 *   · 左键单击 = 显示／隐藏。**已显示时点它是收起，不是重复置顶**
 *   · 关闭窗口 ✕ 默认收进托盘不退出
 *   · 状态行不可点，只报数
 *   · 图标三态：常态 / 同步中 / 同步失败
 *   · **同步失败不弹通知**，只在托盘上标
 *
 * 最后一条最容易被「顺手加个通知」破坏，理由写在 `updateSync` 上。
 */

import { app, Menu, nativeImage, Tray, type BrowserWindow, type NativeImage } from 'electron'
import { TRAY_ICON_PNG_BASE64 } from './tray-icons.ts'
import type { Db } from '@core/db.ts'
import type { SyncStatus } from './sync-scheduler.ts'
import type { RemoteStatus } from '@core/remote/server.ts'

export interface TrayDeps {
  db: Db
  getWindow: () => BrowserWindow | undefined
  showWindow: () => void
  syncNow: () => void
  quit: () => void
  /** 一键关远程。**开着的端口必须能立刻关掉**，不用先找到设置页。 */
  stopRemote?: () => void
}

type IconState = 'idle' | 'syncing' | 'failed'

export class AppTray {
  readonly #deps: TrayDeps
  #tray: Tray | null = null
  #sync: SyncStatus | null = null
  #remote: RemoteStatus | null = null

  constructor(deps: TrayDeps) { this.#deps = deps }

  create(): void {
    this.#tray = new Tray(icon('idle'))
    this.#tray.setToolTip('工程记录')

    /* 左键单击：**已显示就收起**。
     * 形态稿专门写了这条——反复点托盘图标却只是「重复置顶」，
     * 那个交互会让人以为没反应。 */
    this.#tray.on('click', () => {
      const w = this.#deps.getWindow()
      if (w && w.isVisible() && !w.isMinimized()) w.hide()
      else this.#deps.showWindow()
    })

    this.refresh()
  }

  destroy(): void {
    this.#tray?.destroy()
    this.#tray = null
  }

  /** 同步状态变了就刷图标与菜单。 */
  /** 远程状态变了刷托盘。**开着的端口必须一眼看得见。** */
  updateRemote(r: RemoteStatus | null): void {
    this.#remote = r
    this.refresh()
  }

  updateSync(s: SyncStatus): void {
    this.#sync = s
    this.refresh()

    /* **同步失败不弹通知。**
     *
     * 形态稿原话：「同步失败是常态噪声（断网、云盘限流），弹窗会让人麻木」。
     * 麻木的后果不是「多看几个弹窗」，是**真正要紧的那次提醒也被无视**——
     * 提醒和同步失败共用同一个通知通道。
     * 所以失败只在托盘图标上标一个红点，菜单里写清楚原因。 */
  }

  refresh(): void {
    if (!this.#tray) return
    const s = this.#sync
    const state: IconState =
      s?.running ? 'syncing' : s?.lastOutcome === 'FAILURE' ? 'failed' : 'idle'
    this.#tray.setImage(icon(state))

    const counts = this.#counts()
    const failed = state === 'failed'
    const remote = this.#remote

    const items: Electron.MenuItemConstructorOptions[] = [
      { label: '工程记录', enabled: false },
      { type: 'separator' },
      /* 状态行不可点，只报数。**逾期为 0 时不显示那半句**——
       * 「今天 3 · 已逾期 0」里的后半句是纯噪声。 */
      {
        label: counts.overdue > 0
          ? `今天 ${counts.today} · 已逾期 ${counts.overdue}`
          : `今天 ${counts.today}`,
        enabled: false,
      },
      { type: 'separator' },
      failed
        ? {
            /* 失败时第一项从「立即同步」换成「重试同步」，并带上次失败的原因。
             * 换文案不是修辞——它告诉用户「点这个是重试，不是发起新的一轮」。 */
            label: `重试同步（连续失败 ${s?.consecutiveFailures ?? 0} 次）`,
            click: () => this.#deps.syncNow(),
          }
        : {
            label: s?.running ? '同步中…' : (s?.dryRunOnly ? '试跑一次（不写云盘）' : '立即同步'),
            enabled: !s?.running,
            click: () => this.#deps.syncNow(),
          },
      { label: s?.lastSummary ? trim(s.lastSummary) : '尚未同步', enabled: false },
      /* **写闸开着的时候必须在托盘上说出来。**
       * 并行期整整 N 天里，同步看起来在正常跑、摘要也是「成功」，
       * 唯独没有往云盘写过一个字节。不显式标一行，
       * 到时候会有人以为手机端早就收到了。 */
      ...(s?.dryRunOnly ? [{ label: '⚠ 只试跑，不写云盘', enabled: false } as const] : []),

      /* **卡住必须在托盘上说出来**（R0-b）。
       * 与写闸那条同理：同步每轮都「部分成功」，PUT 也都成功，
       * 唯独手机一直没确认，后面的改动一条都没发出去。
       * 不显式标一行，就只能靠人去翻日志——而没人会去翻。 */
      ...(s?.stuck
        ? [{
            label: `⚠ 手机端已 ${Math.floor(s.stuck.sinceMs / 3_600_000)} 小时未确认`
              /* 积压数不可信时**不许在这里画出那个 0**。托盘是看得最多的那一面，
               * 设置页改了口而托盘照旧撒谎，比两边都不说更糟。 */
              + (s.stuck.backlogTrusted === false
                ? ' · 积压条数暂时算不准'
                : ` · ${s.stuck.backlog} 条发不出去`),
            enabled: false,
          } as const]
        : []),

      /* **远程开着必须在托盘上说出来**（§10.5.7）。
       * 这条是整张威胁清单里性价比最高的一条，而且它是共享 Wi-Fi 场景
       * （私网校验拦不住同网段的人）**唯一实际的缓解手段**——
       * 你看得见「有陌生会话」，才可能一键关掉。 */
      ...(remote?.running
        ? [
            { type: 'separator' } as const,
            {
              label: remote.sessions.length > 0
                ? `🌐 远程开着 · ${remote.sessions.length} 个会话`
                : '🌐 远程开着 · 无人连接',
              enabled: false,
            } as const,
            ...(remote.failedLogins > 0
              ? [{ label: `⚠ 最近 ${remote.failedLogins} 次登录失败`, enabled: false } as const]
              : []),
            { label: '关闭远程访问', click: () => this.#deps.stopRemote?.() } as const,
          ]
        : []),
      { type: 'separator' },
      { label: '显示主窗口', click: () => this.#deps.showWindow() },
      { type: 'separator' },
      { label: '退出', click: () => this.#deps.quit() },
    ]

    this.#tray.setContextMenu(Menu.buildFromTemplate(items))
    this.#tray.setToolTip(failed ? '工程记录 · 同步失败' : '工程记录')
  }

  #counts(): { today: number; overdue: number } {
    try {
      const t = todayKey()
      const r = this.#deps.db.get<{ today: number; overdue: number }>(
        `SELECT
           SUM(CASE WHEN due_at IS NOT NULL AND due_at <= ? AND canonical_status <> 'DONE' THEN 1 ELSE 0 END) AS today,
           SUM(CASE WHEN due_at IS NOT NULL AND due_at <  ? AND canonical_status <> 'DONE' THEN 1 ELSE 0 END) AS overdue
         FROM items`, t, t)
      return { today: r?.today ?? 0, overdue: r?.overdue ?? 0 }
    } catch {
      // 托盘读不到数不该让托盘消失
      return { today: 0, overdue: 0 }
    }
  }
}

const trim = (s: string): string => (s.length > 48 ? s.slice(0, 47) + '…' : s)

function todayKey(): string {
  const d = new Date()
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/**
 * 图标。
 *
 * 三态的 PNG 由 `node build/make-icons.mjs` 生成、内联在 `tray-icons.ts` 里。
 * 改颜色改那个脚本里的 `STATES`，重跑一次即可。
 *
 * **这里原先用 SVG 现画，而那是无效的**——Electron 的 `nativeImage`
 * 只解 PNG 与 JPEG。SVG 的 data URL 进去，出来是 `isEmpty=true`、尺寸 `0×0`，
 * 托盘于是一片空白。**空白图标在任何机器上都一样**，不是某台电脑的问题；
 * 它安静地坏了整整一个阶段，因为没人会为「图标没显示」去查 API 支持哪些格式。
 *
 * 所以这里加了一条断言：解不出来就当场炸，不要再让它静默变空。
 */
function icon(state: IconState): NativeImage {
  const img = nativeImage.createFromDataURL(
    'data:image/png;base64,' + TRAY_ICON_PNG_BASE64[state])
  if (img.isEmpty()) {
    throw new Error(`托盘图标 ${state} 解不出来 —— tray-icons.ts 坏了或格式不被支持`)
  }
  img.setTemplateImage(false)
  return img
}

/* ── 开机自启 ────────────────────────────────────────────────── */

export function setAutostart(on: boolean): void {
  /* 开发态不设 —— 那会把 `electron.exe` 注册成开机启动项，
   * 而它启动起来没有我们的代码，只是个空壳。踩过一次就知道多难查。 */
  if (!app.isPackaged) return
  app.setLoginItemSettings({
    openAtLogin: on,
    /* 自启时收进托盘，不弹窗口。
     * 开机时一堆窗口同时弹出来是很烦的事，而这个应用常驻托盘本来就够用。 */
    args: on ? ['--hidden'] : [],
  })
}

export function isAutostartOn(): boolean {
  if (!app.isPackaged) return false
  return app.getLoginItemSettings().openAtLogin
}

/** 本次启动是不是开机自启拉起来的（那时不该弹窗口）。 */
export const startedHidden = (): boolean => process.argv.includes('--hidden')
