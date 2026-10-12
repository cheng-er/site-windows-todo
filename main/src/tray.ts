import { syncStatusText } from '@core/sync/status-text.ts'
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
 *
 * 图标另有两套：浅色任务栏一套、深色任务栏一套，**跟着 Windows 任务栏的深浅换**，
 * 不跟应用自己的主题。怎么判断任务栏深浅、为什么不用 nativeTheme，写在
 * 「任务栏深浅」那一节（`readTaskbarToneSync` 上方）。
 */

import { execFile, execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { app, Menu, nativeImage, nativeTheme, Tray, type BrowserWindow, type NativeImage } from 'electron'
import { TRAY_ICON_PNG_BASE64, type TrayIconState, type TrayTaskbar } from './tray-icons.ts'
import type { Db } from '@core/db.ts'
import { todayKey } from '@core/domain/date.ts'
import type { SyncStatus } from './sync-scheduler.ts'
import type { RemoteStatus } from '@core/remote/server.ts'
import { AutostartService } from './autostart-service.ts'
import { readRegisteredAutostartPath } from './autostart-windows.ts'
import { APP_USER_MODEL_ID } from './user-data.ts'

export const autostart = new AutostartService({
  app, platform: process.platform, execPath: process.execPath, env: process.env,
  name: APP_USER_MODEL_ID, readRegisteredPath: readRegisteredAutostartPath,
})

export interface TrayDeps {
  db: Db
  getWindow: () => BrowserWindow | undefined
  showWindow: () => void
  /** 截图框选中为真：单击/双击不再显示或收起主窗。判断只在主进程一处。 */
  interceptRaise?: () => boolean
  syncNow: () => void
  quit: () => void
  /** 一键关远程。**开着的端口必须能立刻关掉**，不用先找到设置页。 */
  stopRemote?: () => void
  /** 「看没回应的提醒」：打开主窗并清掉全部「没回应」标记（任务单 §3.2）。 */
  openUnanswered?: () => void
  /** 桌面组件勾选项（P4）。没接（拒开态）时菜单项灰着。 */
  widget?: { toggle(): void; isOpen(): boolean }
  autostart?: Pick<AutostartService, 'get' | 'set' | 'getCached'>
  /** 任务栏深浅从哪读。不给就读注册表（`REGISTRY_TASKBAR_TONE`）；测试注入假的。 */
  taskbarTone?: TaskbarToneSource
  /** 换日事件（1.4.5，main 的 DayClock.onChange）：本机零点、时区变化、resume 时重算「今天 / 已逾期」。
   *  返回退订函数，destroy 时调用。 */
  subscribeDay?: (onDay: () => void) => () => void
}

type IconState = TrayIconState

/** 数据变更 → 托盘计数重查的合并窗口（B01）：连续写攒到 300ms 一起查，上限仍远小于 1s。 */
const COUNTS_REFRESH_MS = 300
const AUTOSTART_MENU_WAIT_MS = 300

export class AppTray {
  readonly #deps: TrayDeps
  readonly #tone: TaskbarToneSource
  #tray: Tray | null = null
  #menu: Menu | null = null
  #sync: SyncStatus | null = null
  #remote: RemoteStatus | null = null
  /** 「没回应」标记数。>0 时图标用红点态、菜单多一条「看没回应的提醒」。 */
  #unanswered = 0
  /** 当前用的是哪一套。只在「重读结果和它不一样」时才改、才换图。 */
  #taskbar: TrayTaskbar = 'dark'
  #recheckTimer: ReturnType<typeof setTimeout> | null = null
  /** 数据变更后重查「今天 / 已逾期」的合并定时器（1.4.3 修复C / B01）。 */
  #countsTimer: ReturnType<typeof setTimeout> | null = null
  #autostartReadFailed = false
  #unsubscribeDay: (() => void) | null = null
  /** 防抖窗口里攒下的触发原因，只用来打日志。 */
  readonly #recheckReasons = new Set<string>()
  /** 异步读的序号：先发后到的旧结果不许盖掉新结果。 */
  #recheckSeq = 0
  readonly #onThemeUpdated = (): void => { this.recheckTaskbar("nativeTheme 'updated'") }

  constructor(deps: TrayDeps) {
    this.#deps = deps
    this.#tone = deps.taskbarTone ?? REGISTRY_TASKBAR_TONE
  }

  create(): void {
    /* 建托盘之前同步读一次（带超时），第一眼就是对的那套，不先闪一下别的。 */
    this.#taskbar = this.#tone.readSync()
    console.log(`  托盘：任务栏深浅（启动时读注册表）→ ${this.#taskbar}`)
    this.#tray = new Tray(icon(this.#taskbar, 'idle'))
    this.#tray.setToolTip('闪记')
    /* 触发重读的两个来源之一；另一个是主窗口的 WM_SETTINGCHANGE，见 hookSettingChange。 */
    nativeTheme.on('updated', this.#onThemeUpdated)

    /* 左键单击：**已显示就收起**。
     * 形态稿专门写了这条——反复点托盘图标却只是「重复置顶」，
     * 那个交互会让人以为没反应。 */
    this.#tray.on('click', () => {
      if (this.#deps.interceptRaise?.()) return
      const w = this.#deps.getWindow()
      if (w && w.isVisible() && !w.isMinimized()) w.hide()
      else this.#deps.showWindow()
    })
    /* 产品原来没有单独的双击开合。截图中如果系统发出 double-click，同样只还焦点，避免和 click 叠成两次开关。 */
    this.#tray.on('double-click', () => {
      if (this.#deps.interceptRaise?.()) return
    })

    // 右键菜单打开时重建，系统设置或设置页改动后立即显示真实状态。
    this.#tray.on('right-click', () => { void this.#openContextMenu() })
    /* 换日：托盘自己没有零点定时器，跨零点、换时区以后靠这条立刻重算（1.4.5）。 */
    this.#unsubscribeDay?.()
    this.#unsubscribeDay = this.#deps.subscribeDay?.(() => { this.refresh() }) ?? null
    this.refresh()
  }

  destroy(): void {
    nativeTheme.off('updated', this.#onThemeUpdated)
    this.#unsubscribeDay?.()
    this.#unsubscribeDay = null
    if (this.#recheckTimer) clearTimeout(this.#recheckTimer)
    this.#recheckTimer = null
    if (this.#countsTimer) clearTimeout(this.#countsTimer)
    this.#countsTimer = null
    this.#recheckSeq++          // 还在路上的读取结果作废
    this.#tray?.destroy()
    this.#tray = null
    this.#menu = null
  }

  /**
   * 重读任务栏深浅。`nativeTheme` 'updated' 与主窗口 WM_SETTINGCHANGE 都调这里。
   *
   * 挨得很近的几次触发合并成一次（切一次深浅，系统往往连发好几条通知）；
   * 读是异步的，不卡主线程；**结果和当前一样就不换图**。
   */
  recheckTaskbar(reason: string): void {
    if (!this.#tray) return
    this.#recheckReasons.add(reason)
    if (this.#recheckTimer) clearTimeout(this.#recheckTimer)
    this.#recheckTimer = setTimeout(() => {
      this.#recheckTimer = null
      const reasons = [...this.#recheckReasons].join(' + ')
      this.#recheckReasons.clear()
      const seq = ++this.#recheckSeq
      void this.#tone.read().then((tone) => {
        if (seq !== this.#recheckSeq || !this.#tray) return
        const changed = tone !== this.#taskbar
        console.log(`  托盘：任务栏深浅重读（${reasons}）→ ${tone}，${changed ? '换图' : '没变，不换图'}`)
        if (!changed) return
        this.#taskbar = tone
        this.#applyIcon()
      })
    }, this.#tone.debounceMs)
  }

  /** 「没回应」小点（批次 6）：>0 就标，0 就撤，菜单同步。
   *
   *  **图标复用 `failed` 红点态**——素材清单不许新增点状图标（任务单 §5
   *  禁改「托盘和图标素材」），`failed` 是现有三态里唯一带红点的。
   *  语义上的歧义用菜单行和 tooltip 化解：那里写明了是「没回应的提醒」。 */
  setReminderDot(count: number): void {
    const n = Math.max(0, Math.floor(count))
    if (n === this.#unanswered) return
    this.#unanswered = n
    this.refresh()
  }

  /** 同步状态变了就刷图标与菜单。 */
  /** 远程状态变了刷托盘。**开着的端口必须一眼看得见。** */
  updateRemote(r: RemoteStatus | null): void {
    this.#remote = r
    this.refresh()
  }

  /**
   * 数据变了 → 「今天 / 已逾期」合并重查（1.4.3 修复C / B01）。
   *
   * 挂在「数据已变更」总出口（main.ts 的 notifyChange）上——RPC 写、同步下行摄取、
   * 提醒账本……任何写入来源成功后都路过那里，不用在每个写方法里各补一遍。
   * 连续写不逐次查库：窗口内已挂着定时器就不再挂——到点 refresh 现查库，
   * 落在同一窗口里的写由这一次重查收走。延迟上限 COUNTS_REFRESH_MS，在 ≤1s 的要求内。
   */
  scheduleCountsRefresh(): void {
    if (!this.#tray || this.#countsTimer) return
    this.#countsTimer = setTimeout(() => {
      this.#countsTimer = null
      this.refresh()
    }, COUNTS_REFRESH_MS)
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

  async #openContextMenu(): Promise<void> {
    const currentTray = this.#tray
    const service = this.#deps.autostart ?? autostart
    let timer: ReturnType<typeof setTimeout> | undefined
    const read = service.get().then(() => {
      this.#autostartReadFailed = false
    }, error => {
      this.#autostartReadFailed = true
      console.error('开机自启状态读取失败', error)
    })
    try {
      await Promise.race([read, new Promise<void>(resolve => {
        timer = setTimeout(resolve, AUTOSTART_MENU_WAIT_MS)
      })])
    } finally { clearTimeout(timer) }
    // 超时使用缓存，迟到的成功结果仍由服务更新缓存；销毁后不再弹菜单。
    if (!currentTray || this.#tray !== currentTray) return
    this.refresh()
    if (this.#menu) currentTray.popUpContextMenu(this.#menu)
  }

  refresh(): void {
    if (!this.#tray) return
    const s = this.#sync
    this.#applyIcon()

    const counts = this.#counts()
    /* r2-D7：同步失败与「没回应」是两套独立状态——图标像素可以复用红点
     * （素材清单不许新增点状图标），但业务判断互不借用：
     * 这里只看真实同步结果，不看图标当前是什么态。 */
    const failed = s?.lastOutcome === 'FAILURE'
    const remote = this.#remote
    const autostartService = this.#deps.autostart ?? autostart
    const autostartState = autostartService.getCached()

    const items: Electron.MenuItemConstructorOptions[] = [
      { label: '闪记', enabled: false },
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
            label: s?.running ? '正在同步…' : (s?.dryRunOnly ? '检查连接' : '立即同步'),
            enabled: !s?.running,
            click: () => this.#deps.syncNow(),
          },
      { label: syncStatusText(s) ? trim(syncStatusText(s)) : '尚未同步', enabled: false },
      ...(s?.protocol ? [
        /* 协议状态只在异常时显示一行（A58）：等手机端升级、或是有改动被暂停。
         * 正常（新版协议在跑）不写——托盘菜单只放可操作或需要注意的信息。
         * 与设置页同一个开关字段（SyncStatus.syncConfigured），两处口径一致。 */
        ...(s.syncConfigured && (s.protocol.pausedCount > 0 || s.protocol.protocolState === 'INACTIVE')
          ? [{ label: s.protocol.pausedCount ? `已暂停发送 ${s.protocol.pausedCount} 批` : '等待手机端升级', enabled: false }]
          : []),
        ...(s.protocol.rejections.length ? [{ label: `${s.protocol.rejections.length} 条没采用，请在设置查看原因`, enabled: false }] : []),
      ] : []),
      ...(s?.gatedCount ? [{label:`${s.gatedCount} 条改动暂缓发送`,enabled:false}] : []),
      /* **写闸开着的时候必须在托盘上说出来。**
       * 并行期整整 N 天里，同步看起来在正常跑、摘要也是「成功」，
       * 唯独没有往云盘写过一个字节。不显式标一行，
       * 到时候会有人以为手机端早就收到了。 */
      ...(s?.dryRunOnly ? [{ label: '暂不向手机发送改动', enabled: false } as const] : []),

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
                ? ' · 等待发送的条数暂时算不准'
                : ` · ${s.stuck.backlog} 条等待发送`),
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
                ? `远程开着 · ${remote.sessions.length} 个会话`
                : '远程开着 · 无人连接',
              enabled: false,
            } as const,
            ...(remote.failedLogins > 0
              ? [{ label: `⚠ 最近 ${remote.failedLogins} 次登录失败`, enabled: false } as const]
              : []),
            { label: '关闭远程访问', click: () => this.#deps.stopRemote?.() } as const,
          ]
        : []),
      /* 「没回应的提醒」行：点它 = 看到了 → 打开主窗并清标记（§3.2 第三条清除路径）。 */
      ...(this.#unanswered > 0
        ? [
            { type: 'separator' } as const,
            {
              label: `看没回应的提醒（${this.#unanswered}）`,
              click: () => this.#deps.openUnanswered?.(),
            } as const,
          ]
        : []),
      { type: 'separator' },
      { label: '显示主窗口', click: () => this.#deps.showWindow() },
      /* 桌面组件（P4）：勾选 = 开着；勾掉 = 隐藏（组件上的 ✕ 同义）。
       * 没接服务时（拒开态）灰着——点了也没地方去。 */
      {
        label: '桌面组件',
        type: 'checkbox',
        checked: this.#deps.widget?.isOpen() ?? false,
        enabled: !!this.#deps.widget,
        click: () => { this.#deps.widget?.toggle(); this.refresh() },
      },
      {
        label: '开机自动启动', type: 'checkbox',
        enabled: !this.#autostartReadFailed && (autostartState?.supported ?? false), checked: autostartState?.on ?? false,
        click: async () => {
          try {
            await autostartService.set({ on: !(autostartService.getCached()?.on ?? false) })
            this.#autostartReadFailed = false
          } catch (error) {
            console.error('开机自启设置失败', error)
          }
          this.refresh()
        },
      },
      ...(this.#autostartReadFailed ? [{ label: '开机自启状态读取失败', enabled: false }]
        : autostartState ? [] : [{ label: '开机自启状态尚未读取', enabled: false }]),
      { type: 'separator' },
      { label: '退出', click: () => this.#deps.quit() },
    ]

    // Windows 已挂 setContextMenu 时不发 right-click；保留菜单引用并手动弹出，才能每次现查。
    this.#menu = Menu.buildFromTemplate(items)
    /* tooltip 两态都写：同步失败与没回应互不覆盖（r2-D7「两者都要显示」） */
    const tip = [
      '闪记',
      ...(failed ? ['同步失败'] : []),
      ...(this.#unanswered > 0 ? [`${this.#unanswered} 条提醒没回应`] : []),
    ].join(' · ')
    this.#tray.setToolTip(tip)
  }

  #iconState(): IconState {
    const s = this.#sync
    if (s?.running) return 'syncing'
    /* 同步失败或挂着「没回应」都画红点——图标像素是复用同一套素材，
     * 但这里的条件与 refresh() 里的业务文案是两条独立的判断。 */
    if (s?.lastOutcome === 'FAILURE' || this.#unanswered > 0) return 'failed'
    return 'idle'
  }

  /** 按「当前任务栏深浅 × 当前同步状态」换图。同步状态变了、任务栏深浅变了都走这里。 */
  #applyIcon(): void {
    this.#tray?.setImage(icon(this.#taskbar, this.#iconState()))
  }

  #counts(): { today: number; overdue: number } {
    try {
      return dayPoolCounts(this.#deps.db, todayKey(Date.now()))
    } catch {
      // 托盘读不到数不该让托盘消失
      return { today: 0, overdue: 0 }
    }
  }
}

const trim = (s: string): string => (s.length > 48 ? s.slice(0, 47) + '…' : s)

/**
 * 托盘状态行的两个数：「今天」与「已逾期」。
 *
 * 口径与 `inDayTodo(item, t, t)` 逐条一致（core/src/domain/day-pools.ts，我的一天 / 托盘 / 早上汇总共用）：
 *   · 不是记录（WORK_NOTE），不是已完成（DONE）；
 *   · 安排日是今天，或截止不晚于今天；
 *   · 不按归属筛选；
 *   · 逾期 = 上面的事项里截止早于今天的。
 * 空串截止与 NULL 截止一样不算（JS 里 `!!''` 为假），所以写成 `due_at <> ''`。
 * 整表不再读进 JS 对象，只回两个数。等价性由 main/test/tray-counts-sql.test.ts 钉住。
 */
export function dayPoolCounts(db: Db, t: string): { today: number; overdue: number } {
  const row = db.get<{ today: number; overdue: number }>(
    `SELECT COUNT(*) AS today,
            COUNT(CASE WHEN due_at <> '' AND due_at < ?1 THEN 1 END) AS overdue
       FROM items
      WHERE canonical_type <> 'WORK_NOTE' AND canonical_status <> 'DONE'
        AND (my_day_date = ?1 OR (due_at <> '' AND due_at <= ?1))`, t)
  return { today: Number(row?.today ?? 0), overdue: Number(row?.overdue ?? 0) }
}

/* ── 任务栏深浅 ──────────────────────────────────────────────────
 *
 * **看 Windows 任务栏（设置里的「Windows 模式」），不看应用主题。**
 * 事实源是注册表 `HKCU\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize`
 * 的 `SystemUsesLightTheme`：1 = 浅色任务栏，0 = 深色任务栏。用系统自带的 reg.exe 读，不装依赖。
 *
 * 什么时候读：
 *   · 建托盘之前同步读一次，超时 1 秒；
 *   · `nativeTheme` 'updated'，以及主窗口收到 WM_SETTINGCHANGE（见 `hookSettingChange`）时，
 *     防抖后异步重读；结果和当前一样就不换图。
 * 读不到（reg.exe 失败、超时、没有这个值、输出解析不了）一律按**深色任务栏**：
 * 旧版 Windows 没有这个值，它的任务栏本来就是深色。
 *
 * **为什么不用 `nativeTheme.shouldUseDarkColorsForSystemIntegratedUI`**（查证过，别改回去）：
 *   · Electron 43.4.1 源码里它是 `should_use_dark_colors_for_system_integrated_ui_.value_or(ShouldUseDarkColors())`，
 *     收到第一次 'updated' 之前返回的是**应用**深浅，不是任务栏；本机用 themeSource 实测也是如此；
 *   · Chromium 只在应用深浅 / 透明度变化时才发通知，只改任务栏深浅可能根本收不到 'updated'；
 *   · 上游还有未关闭的 bug：https://github.com/electron/electron/issues/52308
 *     （41–43 上 'updated' 之后值反了）。需求出处：https://github.com/electron/electron/issues/46429
 * 详细证据见 `docs/history/p0/icons/图标替换-日食光环-交付说明.md` 第 2 节。
 */

export interface TaskbarToneSource {
  /** 启动时用。同步，自带超时；读不到返回 'dark'。 */
  readSync: () => TrayTaskbar
  /** 重读时用。异步；读不到给 'dark'，不 reject。 */
  read: () => Promise<TrayTaskbar>
  /** 多次触发合并成一次的等待时间。 */
  debounceMs: number
}

const REG_EXE = join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'reg.exe')
const REG_ARGS = [
  'query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize',
  '/v', 'SystemUsesLightTheme',
]
const REG_TIMEOUT_MS = 1000

/**
 * 解析 `reg.exe query ... /v SystemUsesLightTheme` 的输出。
 * 0 → 'dark'，1 → 'light'；没有这一行、别的值、乱码、空输出 → null（调用方按深色）。
 */
export function parseSystemUsesLightTheme(out: string): TrayTaskbar | null {
  const m = /^\s*SystemUsesLightTheme\s+REG_DWORD\s+0x([0-9a-f]+)\s*$/im.exec(out)
  if (!m) return null
  const v = parseInt(m[1]!, 16)
  return v === 0 ? 'dark' : v === 1 ? 'light' : null
}

/* reg.exe 的输出用控制台代码页（中文系统是 GBK）；我们要的那一行全是 ASCII，按 latin1 读就够，
 * 出错时的本地化提示不看内容，只认退出码。 */
export function readTaskbarToneSync(): TrayTaskbar {
  try {
    const out = execFileSync(REG_EXE, REG_ARGS, {
      encoding: 'latin1', timeout: REG_TIMEOUT_MS, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
    })
    return parseSystemUsesLightTheme(out) ?? 'dark'
  } catch {
    return 'dark'
  }
}

export function readTaskbarTone(): Promise<TrayTaskbar> {
  return new Promise((resolve) => {
    execFile(REG_EXE, REG_ARGS, { encoding: 'latin1', timeout: REG_TIMEOUT_MS, windowsHide: true },
      (err, stdout) => { resolve(err ? 'dark' : parseSystemUsesLightTheme(stdout) ?? 'dark') })
  })
}

export const REGISTRY_TASKBAR_TONE: TaskbarToneSource = {
  readSync: readTaskbarToneSync,
  read: readTaskbarTone,
  debounceMs: 300,
}

export const WM_SETTINGCHANGE = 0x001a
/** 系统时间或时区变了（1.4.5）。改时区、手动改时钟、自动对时都会发。 */
export const WM_TIMECHANGE = 0x001e

/**
 * 主窗口收到 WM_SETTINGCHANGE 时叫托盘重读——**不管参数是什么，所有设置变化都重读**。
 *
 * 切换深浅时系统广播的是 `WM_SETTINGCHANGE(lParam="ImmersiveColorSet")`，
 * 但 **JS 读不到 lParam 指向的字符串**：`hookWindowMessage` 给的 lParam 只是一个指针的数值
 * （8 字节 Buffer），要解引用得有原生代码，而这里不装依赖。
 * wParam 也不拿来过滤：真实切换深浅时它是不是 0 没有实测，过滤错了就漏换图。
 *
 * 所以一律重读（设计方定的，返工 r1 补充）。代价只是偶尔多跑一次 reg.exe（约 20 ms）：
 * 前面有 300 ms 防抖，值没变不换图，用户感觉不到；漏换图却是看得见的错。
 *
 * 主窗口关掉时是隐藏不是销毁（main.ts 的 close 处理，有托盘就 `preventDefault + hide`），
 * 所以钩子在托盘存活期间一直有效。
 */
export function hookSettingChange(
  win: Pick<BrowserWindow, 'hookWindowMessage'>,
  onChange: () => void,
): void {
  if (process.platform !== 'win32') return
  win.hookWindowMessage(WM_SETTINGCHANGE, () => { onChange() })
}

/**
 * 主窗口收到 WM_TIMECHANGE 时通知换日时钟重读系统时区（1.4.5）。写法同 `hookSettingChange`：
 * 不看参数（这条消息本来就没有参数），合并连发由 DayClock 做。
 * 主窗口关掉是隐藏不是销毁，钩子在托盘存活期间一直有效。
 */
export function hookTimeChange(
  win: Pick<BrowserWindow, 'hookWindowMessage'>,
  onChange: () => void,
): void {
  if (process.platform !== 'win32') return
  win.hookWindowMessage(WM_TIMECHANGE, () => { onChange() })
}

/**
 * 图标：某一套任务栏 × 某一态，16 与 32 拼成一个多倍率图。
 *
 * PNG 由 `node build/make-icons.mjs` 从定稿原样内联进 `tray-icons.ts`，这里不缩放。
 * 16 登记为 1x、32 登记为 2x，按显示缩放取；150% 这类中间倍率由 Chromium
 * 从这两张里挑一张再缩放（挑哪张没有实测过）。
 *
 * **这里原先用 SVG 现画，而那是无效的**——Electron 的 `nativeImage`
 * 只解 PNG 与 JPEG。SVG 的 data URL 进去，出来是 `isEmpty=true`、尺寸 `0×0`，
 * 托盘于是一片空白。**空白图标在任何机器上都一样**，不是某台电脑的问题；
 * 它安静地坏了整整一个阶段，因为没人会为「图标没显示」去查 API 支持哪些格式。
 *
 * 所以这里加了一条断言：解不出来（或少了一个倍率）就当场炸，不要再让它静默变空。
 */
export function icon(taskbar: TrayTaskbar, state: IconState): NativeImage {
  const png = TRAY_ICON_PNG_BASE64[taskbar][state]
  const img = nativeImage.createEmpty()
  img.addRepresentation({ scaleFactor: 1, dataURL: 'data:image/png;base64,' + png[16] })
  img.addRepresentation({ scaleFactor: 2, dataURL: 'data:image/png;base64,' + png[32] })
  if (img.isEmpty() || img.getScaleFactors().length !== 2) {
    throw new Error(`托盘图标 ${taskbar}/${state} 解不出来 —— tray-icons.ts 坏了或格式不被支持`)
  }
  img.setTemplateImage(false)
  return img
}

/* ── 开机自启 ────────────────────────────────────────────────── */

export function setAutostart(on: boolean) { return autostart.set({ on }) }

export function isAutostartOn(): boolean {
  return autostart.getCached()?.on ?? false
}

/** 本次启动是不是开机自启拉起来的（那时不该弹窗口）。 */
export const startedHidden = (): boolean => process.argv.includes('--hidden')
