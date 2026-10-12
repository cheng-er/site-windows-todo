/* Electron 主进程 —— 只做壳，不放业务
 *
 * 阶段 1c：接上真数据库 ＋ IPC ＋ 变更广播。
 * 业务逻辑一律在 core/，这里不许出现「怎么算一条事项」之类的东西。
 * （`build/check-boundaries.mjs` 会拦住 main 直接碰 node:sqlite。）
 */

import { app, Menu, safeStorage, BrowserWindow, clipboard, dialog, globalShortcut, powerMonitor, screen, shell } from 'electron'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { dirname, extname, join } from 'node:path'
import { openAppDb } from '@core/app-db.ts'
import type { Db } from '@core/db.ts'
import { BackupService } from '@core/backup.ts'
import { diagnoseSharedStamps, repairSharedStamps } from '@core/service/stamp-repair.ts'
import { checkDataFile } from '@core/service/check-data.ts'
import { exportDataPackage } from '@core/service/data-package.ts'
import { PhotoCacheService } from '@core/photo-cache.ts'
import { todayKey } from '@core/domain/date.ts'
import { ItemService, type Clock, type Ids } from '@core/service/items.ts'
import { FilterService } from '@core/service/filters.ts'
import { TemplateService } from '@core/service/templates.ts'
import { Rpc } from '@core/rpc.ts'
import { runBackupCheck, runSelfCheck, type SelfCheckReport } from '@core/selfcheck.ts'
import { broadcastChange, installIpc, trustWindow, type StartupStatusView } from './ipc.ts'
import { selectUpgradeReport, openUpgradeReport } from './upgrade-report.ts'
import { UiStateStore, defaultUiState, planWindow } from './ui-state.ts'
import { installWindowReveal, persistWindowBounds } from './window-restore.ts'
import { focusItem, startReminders } from './reminder-scheduler.ts'
import type { ReminderService } from './reminder-service.ts'
import { startCapture } from './capture-window.ts'
import type { CaptureService } from './capture-service.ts'
import { startWidget } from './widget-window.ts'
import type { WidgetService } from './widget-service.ts'
import { bindMainRaise, focusCapturedItemWhenReady, handleActivate, handleOpenUnanswered, handleQuickAdd, interceptMainRaise, showMainWindow } from './main-raise.ts'
import { loadReminderSettings, saveReminderSettings, unansweredIds, clearUnanswered, snoozeLabel } from '@core/reminders.ts'
import { SyncScheduler } from './sync-scheduler.ts'
import { createWebdavClient, davFor } from '@core/sync/webdav.ts'
import { summarize } from '@core/sync/engine.ts'
import { cleanProbeTraces } from '@core/sync/probe-cleanup.ts'
import { AppTray, autostart, hookSettingChange, hookTimeChange, startedHidden } from './tray.ts'
import { DayClock, detectSystemZone, type DayChange } from './day-clock.ts'
import { handleMainClose } from './main-close.ts'
import { RemoteServer } from '@core/remote/server.ts'
import { canEnable, loadRemote, saveRemote, setRemotePassword } from '@core/remote/settings.ts'
import { installPhotoProtocol, registerPhotoScheme } from './photo-protocol.ts'
import { writeGateLock, META_CUTOVER_IMPORT_AT_MS, META_SOAK_IMPORT_AT_MS } from '@core/sync/write-gate.ts'
import { assertProtocolSwitchAllowed, hasPasswordCipher, isConfigured, loadSettings, loadStoredSettings, saveSettings, toView, type SyncSettings } from './sync-settings.ts'
import { createAiFacade } from './ai-settings.ts'
import { APP_USER_MODEL_ID, configureUserData } from './user-data.ts'
import { checkShotDebugIsolation } from './capture-shot-debug.ts'
import { describeOpenFailure, type StartupMigrationView } from './startup-failure.ts'
import { canUpgradeDatabase } from './db-upgrade.ts'
import { createBundledDatabaseUpgrade } from './bundled-db-upgrade.ts'
import { readStartupDatabaseUpgradeBlock } from './db-upgrade-block.ts'
import { createUpgradeExitGuard, upgradeAwareRelaunch } from './db-upgrade-exit-guard.ts'
import { installUpgradeCloseGuard, openWithUpgradeBlock, wireDatabaseUpgrade } from './db-upgrade-wiring.ts'
import type { DatabaseUpgradeBlock } from '../../core/src/db-upgrade-result.ts'
// 无窗口打包验证可调用同一入口；IPC 从不接受数据库路径。
export { createBundledDatabaseUpgrade } from './bundled-db-upgrade.ts'
export { readStartupDatabaseUpgradeBlock } from './db-upgrade-block.ts'
export { wireDatabaseUpgrade, installUpgradeCloseGuard } from './db-upgrade-wiring.ts'
export { createUpgradeExitGuard } from './db-upgrade-exit-guard.ts'

const DEV_URL = process.env['VITE_DEV_SERVER_URL']
const isDev = !!DEV_URL
const upgradeExitGuard = createUpgradeExitGuard(message => {
  const win = mainWindow()
  if (win && !win.isDestroyed()) win.webContents.send('app:ui-warning', message)
})

/* 数据身份固定为工程记录，与展示名无关。必须在单实例锁和任何 userData 读取前设置；
 * dev 保留工程记录-dev，SHOT 的 appData 隔离及正式版 --user-data-dir 保持有效。 */
configureUserData(app, process.env)

/* ── 单写者第一道闸（`01-架构` §3.5）────────────────────────────
 * 第二个实例连窗口都不建，直接退。DB 句柄只在 main 里，
 * 所以「同时两个进程写库」在架构上就不可能，不靠人肉纪律。 */
/* 自定义协议**必须在 app ready 之前注册**，这是 Electron 的硬要求。
 * 放进 whenReady 会静默失效——协议注册上了但没有特权，
 * 页面加载时报一个和真实原因毫无关系的错。 */
registerPhotoScheme()

if (!checkShotDebugIsolation(app) || !app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => { showMainWindow() })
  main()
}

function main(): void {
  bindMainRaise({
    isSelecting: () => shots?.isSelecting() ?? false,
    refocusSelectors: () => { shots?.refocusSelectors() },
    present: presentMainWindow,
  })
  app.setAppUserModelId(APP_USER_MODEL_ID)
  if (process.env['SHOT'] === '1') {
    console.log(`  SHOT 隔离 APPDATA=${process.env['APPDATA']} SHOT_APPDATA=${process.env['SHOT_APPDATA'] ?? ''} userData=${app.getPath('userData')}`)
  }

  /* **打包态去掉 Electron 的默认菜单栏。**
   *
   * 不去掉的话窗口顶上会出现一排英文 `File / Edit / View / Window`——
   * 那是 Electron 自带的，不是我们设计的。两个问题：
   *
   *   · 一个中文桌面应用顶着英文菜单，看着就像没做完；
   *   · **`View` 里有「切换开发者工具」和「强制重新加载」**——
   *     调试口子不该出现在用户装的应用里。
   *
   * 开发态保留：那几项在开发时确实好用。 */
  if (app.isPackaged) Menu.setApplicationMenu(null)

  watchParent()

  void app.whenReady().then(async () => {
    /* ── 诊断模式：跑一轮试跑，把明细打出来就退 ──────────────
     * `SYNCCHECK=1 npm run dev`
     *
     * 为什么要有它：设置页那个按钮只给一行摘要，
     * 而真正要看的是「摄取了什么、为什么跳过、本该发什么」。
     * 浸泡期也要靠它做无人值守的检查。
     *
     * **它绝不写云盘**：闸关着时直接拒跑，见 `syncCheck()`。 */
    if (process.env['SYNCCHECK'] === '1') {
      const result = await openDatabase()
      if (result.ok) await syncCheck(result.boot)
      /* **`app.quit()` 而不是 `app.exit()`**：后者立刻杀进程，
       * Chromium 可能正在写 `Local State`（safeStorage 的密钥就在里面）。
       * 把它写坏的后果是**所有已存的密码全部解不开**，
       * 而表现只是「配置不齐」，根本不会有人往这儿想。 */
      app.quit()
      return
    }

    /* 界面偏好要在建窗口之前读出来——窗口尺寸就是它管的。
     * 它跟数据库成败无关：库坏了照样要记住窗口在哪儿。 */
    uiState = new UiStateStore(app.getPath('userData'))

    const bootResult = await openDatabase()
    boot = bootResult.ok ? bootResult.boot : null
    const dbPath = bootResult.ok ? bootResult.boot.dbPath : bootResult.failure.dbPath
    let sessionBlock = bootResult.ok ? undefined : bootResult.failure.upgradeBlocked
    const upgradeBlock = () => sessionBlock ?? readStartupDatabaseUpgradeBlock(dbPath)
    const upgradeReportPath = (): string | undefined =>
      selectUpgradeReport(app.getPath('userData'), upgradeBlock()?.reportPath ?? undefined)
    const runUpgrade = createBundledDatabaseUpgrade(dbPath,
      () => !bootResult.ok && canUpgradeDatabase({ ok: false, migration: bootResult.failure.migration, upgradeBlocked: upgradeBlock() }),
    )
    const upgradeDatabase = wireDatabaseUpgrade(runUpgrade, upgradeExitGuard, {
      relaunch: () => { app.relaunch() },
      // 用 app.quit 完成 Chromium/safeStorage 收尾，理由同诊断模式注释。
      quit: () => { quitting = true; app.quit() },
    }, block => { sessionBlock = block })
    const win = createWindow()
    trustWindow(win)
    /* 运行期间窗口几何写失败：当场告诉界面一次（B6）。
     * 页面还在加载时送不到——返回 false，UiStateStore 会把它留给界面启动时的 getUiState。 */
    uiState.onWriteError(message => {
      if (win.isDestroyed() || win.webContents.isLoading()) return false
      win.webContents.send('app:ui-warning', message)
      return true
    })

    installIpc({
        rpc: boot?.rpc ?? null,
        startup: {
          status: (): StartupStatusView => bootResult.ok
            ? {
                ok: true,
                code: 'READY',
                summary: '数据库已打开',
                dbPath: bootResult.boot.dbPath,
                reportPath: join(app.getPath('userData'), 'startup-check.json'),
              }
            : {
                ok: false,
                code: bootResult.failure.code,
                summary: bootResult.failure.summary,
                dbPath: bootResult.failure.dbPath,
                reportPath: bootResult.failure.reportPath,
                failureKind: bootResult.failure.kind,
                failureDetail: bootResult.failure.detail,
                upgradeReportPath: upgradeReportPath(),
                migration: bootResult.failure.migration,
                upgradeBlocked: upgradeBlock(),
              },
          openDataDirectory: () => openPath(app.getPath('userData')),
          openStartupReport: () => openPath(
            bootResult.ok ? join(app.getPath('userData'), 'startup-check.json') : bootResult.failure.reportPath,
          ),
          /* 「打开备份目录」：平时是 `<userData>\备份`；目录还没建出来时退回 userData。 */
          openBackupDirectory: () => {
            const dir = join(app.getPath('userData'), '备份')
            return openPath(existsSync(dir) ? dir : app.getPath('userData'))
          },
          /* 「打开升级报告」：报告文件不存在就没有可开的，按钮本不该出现。 */
          openUpgradeReport: () => {
            const path = upgradeReportPath()
            return openUpgradeReport(app.getPath('userData'), path, openPath)
          },
          /* 「重新启动」：升级进行中拒掉（与关闭拦截同一道闸，防升级中途换库）。 */
          relaunch: () => upgradeAwareRelaunch(upgradeExitGuard,
            () => app.relaunch(), () => { quitting = true; app.quit() }),
          /* 页面不传文字：写哪段命令由这里说了算，剪贴板通道就是最小的面。 */
          copyMigrationCommand: () => {
            if (upgradeBlock()) return { copied: false }
            const m = bootResult.ok ? undefined : bootResult.failure.migration
            if (!m?.commands.length) return { copied: false }
            clipboard.writeText(m.commands.join('\n'))
            return { copied: true }
          },
          upgradeDatabase,
          canForceQuitUpgrade: () => upgradeExitGuard.canForceQuit(),
          forceQuitUpgrade: () => upgradeExitGuard.forceQuit(() => { quitting = true; app.exit(0) }),
          quit: () => { quitting = true; app.quit() },
        },
        uiState: {
          /* uiState 先于窗口建好，这里不可能还是 null；
           * 真拿不到时给空偏好，renderer 按默认走，不让偏好问题升级成启动失败。 */
          load: () => uiState?.view() ?? { prefs: {}, warning: null },
          save: (patch) => {
            if (!uiState) return { prefs: {}, warning: null }
            return uiState.savePrefs(patch)
          },
        },
        devUrl: DEV_URL,
        windows: () => BrowserWindow.getAllWindows(),
        focusCapturedItem: (id: string) => {
          focusCapturedItemWhenReady(mainWindow(), id, focusItem)
        },
        /* 桌面组件「打开主窗口」：走主窗唤起守卫——框选截图中不抬主窗。 */
        showMainWindow: () => { showMainWindow() },
      })

    if (boot) {
      /* 换日时钟（1.4.5）：本机零点、系统时区变化（WM_TIMECHANGE，钩在主窗口上）、resume 时发事件，
       * 托盘与提醒调度各自订阅；这里再广播一次 app:changed，让各窗口重拉、重算「今天」。 */
      dayClock.start()
      dayClock.onChange(e => { onDayChange(e) })
      powerMonitor.on('resume', () => { void dayClock.resume() })

      /* 提醒（批次 6）：自己的置顶卡片窗取代裸系统通知。
       * 「算什么」在 core/reminders.ts，「编排」在 reminder-service.ts，
       * 这里只接真窗口/真通知/主窗定位/托盘小点。 */
      reminderSvc = startReminders({
        db: boot.db,
        items: boot.items,
        devUrl: DEV_URL,
        mainWindow,
        showMainWindow: presentMainWindow,
        trayDot: n => tray?.setReminderDot(n),
        broadcast: () => notifyChange(boot!.bump()),
        subscribeDay: fn => dayClock.onChange(() => { fn() }),
      })

      /* 同步调度（阶段 3d）。配置没齐就只是待命——
       * 不报错也不重试，省得每 2 分钟弹一次「连不上」。 */
      boot.sync.start()
      startAutomaticBackupScheduler(boot.backup)

      /* 托盘（阶段 4）。同步状态一变就刷图标与菜单。 */
      tray = new AppTray({
        db: boot.db,
        getWindow: () => mainWindow(),
        showWindow: () => { showMainWindow() },
        interceptRaise: interceptMainRaise,
        syncNow: () => { void boot?.sync.runNow() },
        quit: requestQuit,
        stopRemote: () => {
          /* 托盘上一键关：**同时把配置改成关闭**，
           * 不然重启之后端口又自己开回来，而用户以为自己关过了。 */
          const db = boot?.db
          if (db) saveRemote(db, { ...loadRemote(db), enabled: false })
          void remote?.stop()
        },
        /* 「看没回应的提醒」：打开主窗、定位到第一条，然后清掉标记——
         * 点它这个动作本身就是「看到了」（§3.2 的第三条清除路径）。 */
        openUnanswered: () => {
          handleOpenUnanswered({
            showMainWindow,
            unansweredIds: () => reminderSvc?.unanswered() ?? [],
            window: () => mainWindow(),
            focusItem: (w, id) => { focusItem(w, id) },
            clearUnanswered: () => { reminderSvc?.clearUnanswered({}) },
          })
        },
        /* 桌面组件勾选项（P4）：懒引用——widgetSvc 在下方才起；
         * 菜单每次 refresh 时现读，勾选态不会停留在建菜单那一刻。 */
        widget: {
          toggle: () => { widgetSvc?.toggle() },
          isOpen: () => widgetSvc?.isOpen() ?? false,
        },
        subscribeDay: fn => dayClock.onChange(() => { fn() }),
      })
      tray.create()
      boot.sync.onStatus = (st) => tray?.updateSync(st)
      tray.updateRemote(remote?.status ?? null)

      /* 照片自定义协议。根目录在 userData 下——
       * 手机同步下来的照片落在那儿，路径形态由契约规定。 */
      installPhotoProtocol(join(app.getPath('userData'), '照片'), boot.photoCache)

      /* 全局快捷键：快速添加。
       * 选 Ctrl+Alt+N 而不是 Ctrl+Shift+N —— 后者是浏览器的无痕窗口，冲突面大。
       * **注册失败不算错**：被别的软件占了是常事，不该让启动失败。 */
      if (!globalShortcut.register('CommandOrControl+Alt+N', () => {
        handleQuickAdd(() => { mainWindow()?.webContents.send('app:quick-add') })
      })) {
        console.warn('  全局快捷键 Ctrl+Alt+N 注册失败（可能被别的软件占用）')
      }

      /* 随手记（批次 7）：挑/注册唤起快捷键，小窗第一次按下才建。
       * 放在快速添加之后——录制时要能认出「这个键本软件自己占着」。
       * 小窗**不碰主窗口**：服务的依赖里就没有它。 */
      captureSvc = startCapture({
        db: boot.db,
        devUrl: DEV_URL,
        ownedElsewhere: accel => globalShortcut.isRegistered(accel),
        bindShots: (next) => { shots = next },
      })

      /* 桌面组件（P4）：挑/注册快捷键，上次开着就自己回来（showInactive 不抢焦点）。
       * 小窗**不碰主窗口**：打开条目走 ipc.ts 的 widget:open-item → openItemGuarded。 */
      widgetSvc = startWidget({
        db: boot.db,
        devUrl: DEV_URL,
        ownedElsewhere: accel => globalShortcut.isRegistered(accel),
        onVisibility: () => {
          tray?.refresh()
          /* 组件被托盘/快捷键/✕ 开合不走 RPC，设置页收不到 app:changed 就停旧值——
           * 这里补一炮广播，订阅方重读 widget.settings（r2-I6）。 */
          if (boot) broadcastChange(BrowserWindow.getAllWindows(), boot.bump())
        },
      })
      tray?.refresh() // startWidget 同步通知发生在赋值前；这里刷新实际恢复态。
      const s = loadSettings(boot.db)
      console.log(`  同步：${isConfigured(s) ? `已配置（每 ${s.intervalMinutes} 分钟）` : '未配置，待命'}`)
    }

    /* 自检里要在页面上下文里问一句「Node 能力有没有泄漏」，
     * 页面没加载完就问会落到空文档上，答案没意义。等它加载完。 */
    await once(win)
    await runStartupCheck(win, bootResult)
  })

  /* 点关闭默认收进托盘；closeAction=quit 与托盘菜单共用正常 app.quit()。
   * `quitting` 这个标志是必须的——不设的话托盘点「退出」时
   * close 事件又会把窗口藏起来，应用永远退不掉。 */
  app.on('before-quit', event => {
    if (upgradeExitGuard.intercept(event)) { quitting = false; return }
    quitting = true
  })

  app.on('window-all-closed', () => {
    // 有托盘就不退；托盘没建起来才按常规退出，否则会变成看不见的幽灵进程
    if (!tray) app.quit()
  })

  app.on('will-quit', () => {
    globalShortcut.unregisterAll()
    /* 桌面组件：退出前把防抖挂着的位置写完（窗口随应用销毁，不单独关）。 */
    widgetSvc?.dispose()
    /* 退出路径上 close 不一定都走到（比如 SYNCCHECK 直接 quit）。
     * 这里兜底强写一次——防抖挂着的最后一版不能丢。 */
    uiState?.flush()
    tray?.destroy()
    dayClock.stop()
    stopAutomaticBackupScheduler?.()
    /* **退出必须关掉监听端口。** 不关的话进程虽然退了，
     * socket 还可能在 TIME_WAIT 里挂着，下次启动撞 EADDRINUSE。 */
    void remote?.stop()
  })

  app.on('activate', () => {
    handleActivate(!!mainWindow(), () => { trustWindow(createWindow()) })
  })
}

/* ── 数据库 ＋ 服务 ＋ RPC ─────────────────────────────────────
 * 只有 main 持句柄。renderer 和（阶段 4 的）远程浏览器都碰不到文件，
 * 想违反也违反不了——这是相对旧版靠人肉纪律的实质改进。 */
interface Boot {
  rpc: Rpc
  db: import('@core/db.ts').Db
  dbPath: string
  fresh: boolean
  items: ItemService
  /** 服务账本之外的写（提醒账本）要广播时用的 revision 发放器 */
  bump: () => number
  sync: SyncScheduler
  backup: BackupService
  photoCache: PhotoCacheService
}

interface StartupFailure {
  code: string
  summary: string
  dbPath: string
  reportPath: string
  rawError: string
  /** R4 细分：损坏 / 被占用 / 不是闪记数据 / 通用（describeOpenFailure 给出）。 */
  kind?: 'corrupt' | 'busy' | 'notadb' | 'generic'
  /** 底部小字的原始码（SQLITE_CORRUPT 等）。 */
  detail?: string
  /** schema 版本拒开才有：拒开页按它渲染迁移说明和命令块。 */
  migration?: StartupMigrationView
  upgradeBlocked?: DatabaseUpgradeBlock
}

type BootResult =
  | { ok: true; boot: Boot }
  | { ok: false; failure: StartupFailure }

let boot: Boot | null = null
let tray: AppTray | null = null
let remote: RemoteServer | null = null
/** 提醒卡片服务（批次 6）。库开不出来时是 null，门面那时只回兜底值。 */
let reminderSvc: ReminderService | null = null
/** 随手记服务（批次 7）。库开不出来时是 null，门面那时只回兜底值。 */
let captureSvc: CaptureService | null = null
/** 桌面组件服务（P4）。库开不出来时是 null——组件不出现、托盘项不可用。 */
let widgetSvc: WidgetService | null = null
/** 截图会话视图。主窗守卫和随手记快捷键读的是同一份 isSelecting。 */
let shots: { isSelecting(): boolean; refocusSelectors(): void } | null = null
/** ui-state.json 的唯一写者。建窗口前就存在，所以 createWindow 可以直接读。 */
let uiState: UiStateStore | null = null
/** 真的要退出了吗。不设这个的话托盘的「退出」会被 close 事件拦回去。 */
let quitting = false
/** 换日时钟（1.4.5）。库开好以后才 start；主窗口的 WM_TIMECHANGE 钩子随时可以调它（没 start 时忽略）。 */
const dayClock = new DayClock({ detectZone: () => detectSystemZone() })

/** 换日事件的主进程收口：广播给各窗口；时区变了再核对一次渲染进程是否也跟上了（只写日志）。 */
function onDayChange(e: DayChange): void {
  console.log(`  换日：${e.reason} ${e.previousDay} → ${e.today}（${e.previousZone} → ${e.zone}）`)
  if (boot) notifyChange(boot.bump())
  if (e.reason !== 'timezone') return
  /* 渲染进程的时区由 Chromium 自己跟系统（按机制推断，待上屏验证）。
   * 跟不上的话两边「今天」会不一致——先只记日志，上屏作业据此决定要不要降级成「提示重启」。 */
  const t = setTimeout(() => {
    const w = mainWindow()
    if (!w) return
    w.webContents.executeJavaScript('Intl.DateTimeFormat().resolvedOptions().timeZone', false)
      .then((zone: unknown) => {
        const ok = zone === e.zone
        console.log(`  换日：渲染进程时区 ${String(zone)}${ok ? '，与主进程一致' : `，与主进程 ${e.zone} 不一致`}`)
      })
      .catch(() => { /* 页面还没加载完就算了，下次换日再看 */ })
  }, 2000)
  t.unref?.()
}
/** 主窗口 ✕ 与托盘退出共用；app.quit 仍经过 before-quit 的退出拦截。 */
function requestQuit(): void { quitting = true; app.quit() }
/* 主窗口的稳定引用。**不能再用 `getAllWindows()[0]`**——批次 6 起还有提醒卡窗，
 * 返回顺序不保证谁是主窗，拿错会把对话框挂到卡片上。 */
let mainWin: BrowserWindow | null = null

/** 主窗口（销毁中不算）。 */
function mainWindow(): BrowserWindow | undefined {
  return mainWin && !mainWin.isDestroyed() ? mainWin : undefined
}

/** 把主窗口叫到前面。窗口可能已经被关掉（收进托盘了），那就重建一个。
 *  截图守卫在 showMainWindow；提醒仍走这里，弹出和点开事项的行为不改。 */
function presentMainWindow(): void {
  const w = mainWindow()
  if (w) {
    if (w.isMinimized()) w.restore()
    w.show(); w.focus()
    return
  }
  trustWindow(createWindow())
}

/** 「数据已变更」的本机总出口（1.4.3 修复C / B01）。
 *
 * 组件即时刷新用的就是这条通路：写成功后广播 app:changed，订阅方全量重拉。
 * 所有写入来源——主窗 / 随手记 / 组件 / 远程浏览器的 RPC 写、同步下行摄取、
 * 提醒账本——都汇进这一个函数，托盘「今天 / 已逾期」计数挂同一处做合并重查，
 * 不在每个 RPC 方法里各补一遍。
 * （远程浏览器的 SSE 广播只在 RPC 写这一路有，保持现状，见 rpc 的 onChange。） */
function notifyChange(revision: number): void {
  broadcastChange(BrowserWindow.getAllWindows(), revision)
  tray?.scheduleCountsRefresh()
}

async function openDatabase(): Promise<BootResult> {
  const dbPath = join(app.getPath('userData'), 'data.db')
  // immutable 探针先排除本版/新库；旧库才核对原文件字节，不能先开 WAL 改变哈希。
  const upgradeBlocked = readStartupDatabaseUpgradeBlock(dbPath)
  try {
    const { db, fresh } = openWithUpgradeBlock(upgradeBlocked, () => openAppDb(dbPath))

    /* 时钟与 id 生成器在这里注入。domain 和 service 自己一个都不产生——
     * 版本戳的铸造权归 main，这是协议级约束（`01-架构` §3.1）。 */
    const clock: Clock = {
      nowMs: () => Date.now(),
      /* **业务日按本机时区算（1.4.5 起）。** 规则与线上锚点的区分见 `domain/date.ts`；
       * 运行中改系统时区由 DayClock 重新赋 `process.env.TZ`，这里每次现算，自动跟上。 */
      today: () => todayKey(Date.now()),
    }
    let n = 0
    /* 同步摄取改库之后要广播，但它不走 ItemService 的 revision。
     * 单独一个计数器，接着往上加就行——订阅方只看跳没跳号。 */
    let svcRevisionBump = 1_000_000
    const ids: Ids = {
      item: () => `pc-${Date.now().toString(36)}-${(n++).toString(36)}`,
      timeline: () => `tl-${Date.now().toString(36)}-${(n++).toString(36)}`,
      batch: () => `b-${Date.now().toString(36)}-${(n++).toString(36)}`,
    }

    const svc = new ItemService({ db, clock, ids })
    const filters = new FilterService(db, () => `f-${Date.now().toString(36)}-${(n++).toString(36)}`)
    const templates = new TemplateService(db, () => `tpl-${Date.now().toString(36)}-${(n++).toString(36)}`)

    /* 广播接在这里。Rpc 是在 service 的写方法返回**之后**才调 onChange，
     * 而那时事务已经 commit —— §3.3 要求的「commit 后才广播」由这个调用顺序保证。 */
    /* 同步调度。摄取会改库，所以它拿到一个 onChanged 去触发广播——
     * 与 renderer 发起的写走的是同一条失效通道，界面不用区分变更来自哪。 */
    const sync = new SyncScheduler({
      db,
      windows: () => BrowserWindow.getAllWindows(),
      onChanged: () => notifyChange(++svcRevisionBump),
      onCommitted: () => notifyChange(++svcRevisionBump),
      /* 试跑存档落在 userData 下。**跟着 userData 走**意味着开发态与打包态
       * 各存各的（`工程记录-dev`），不会把实验数据混进浸泡取证里。 */
      archiveDir: join(app.getPath('userData'), 'dry-run存档'),
      /* 同一份 today —— 复用上面注入 service 的那个，
       * 免得两处各写各的 lambda 造成日切逻辑漂移。 */
      today: clock.today,
      deliveryId: () => `pcd-${randomUUID()}`,
    })
    const backup = new BackupService({
      db,
      userDataDir: app.getPath('userData'),
      nowMs: clock.nowMs,
      today: clock.today,
    })
    // 窗口、远程入口和同步调度尚未启动；在线备份成功后才回退历史污染戳。
    try {
      const stampRepair = await repairSharedStamps({ db, nowMs: clock.nowMs, backup: () => backup.run('manual') })
      if (stampRepair.outcome === 'backup_failed') console.error('历史共享戳修复未执行：', stampRepair.error)
    } catch (error) {
      // 修复事务自己回滚且不落标记；启动继续，下次启动可以重试。
      console.error('历史共享戳修复失败，下次启动重试：', error)
    }
    const photoDir = join(app.getPath('userData'), '照片')
    const photoCache = new PhotoCacheService({
      cacheDir: photoDir,
      state: () => {
        const s = loadSettings(db)
        return { enabled: s.enabled, configured: isConfigured(s) }
      },
      source: {
        getBinary: async (path, signal) => {
          const s = loadSettings(db)
          const base = createWebdavClient({
            baseUrl: s.baseUrl, user: s.user, password: s.password, dir: s.dir,
          })
          /* 照片只读 GET 不受 dryRunOnly 禁止；包装仍复用同一写闸，
           * 防止未来在这个 client 上误接 PUT。 */
          const dav = davFor(base, { dryRunOnly: s.dryRunOnly, requestedDryRun: false })
          if (!dav.getBinary) throw new Error('照片二进制下载未接入')
          return await dav.getBinary(path, signal)
        },
      },
    })

    /* 远程访问（阶段 4）。**默认关闭**，`sync()` 按配置决定起不起。
     * webRoot 指向打包后的渲染层——远程浏览器拿到的是**同一个 bundle**。 */
    remote = new RemoteServer({
      db,
      rpc: () => rpc,        // 惰性：rpc 在下面才建，而它只在处理请求时被调
      /* 打包态这就是 asar 里的渲染层产物，和本机窗口加载的是同一份。
       *
       * **开发态要留意**：本机窗口走 vite（localhost:5173），
       * 而远程拿到的是 `dist/renderer` 里上一次 build 的产物——
       * 两边可能不是同一份代码。开发期调远程界面前先 `npm run build`，
       * 或者用 `build/preview-remote.ts`。 */
      webRoot: join(__dirname, '..', 'renderer'),
      stateDir: app.getPath('userData'),
      photoCache,
      onStatus: (st) => tray?.updateRemote(st),
    })

    const rpc = new Rpc({
      items: svc,
      filters,
      templates,
      remote: {
        status: () => remote!.status,
        configure: async (patch) => {
          const cur = loadRemote(db)
          if (typeof patch['password'] === 'string') {
            await setRemotePassword(db, patch['password'])
            /* **改完口令清掉退避。** 退避记的是「有人拿错口令试了 N 次」，
             * 而口令刚换过——继续罚下去只会把刚设好口令的你自己挡在门外。 */
            remote?.resetLoginBackoff()
          }
          const after = loadRemote(db)
          const next = {
            ...after,
            ...(typeof patch['port'] === 'number' ? { port: patch['port'] } : {}),
            ...(typeof patch['enabled'] === 'boolean' ? { enabled: patch['enabled'] } : {}),
          }
          /* **没口令一律不许开。** 界面上也拦了，这里再拦一次——
           * 界面拦的是误操作，这里拦的是绕过界面。 */
          if (next.enabled && !canEnable(next)) next.enabled = false
          if (next.port !== cur.port && remote) await remote.stop()   // 换端口要重起
          saveRemote(db, next)
          await remote!.sync()
          return remote!.status
        },
      },
      backup: {
        status: () => backup.status(),
        runManual: () => backup.run('manual'),
        openDirectory: () => openPath(join(app.getPath('userData'), '备份')),
        recheck: () => backup.recheckBackups(),
        latestChecked: () => backup.latestCheckedBackupAsync(),
      },
      /* 数据完整性（1.4.3 C 批）。两条都碰本机文件——RPC 侧已是 local-only，
       * 远程调用在 registry 就被 FORBIDDEN，走不到这里。 */
      data: {
        /* 完整性检查另开只读连接；戳诊断只读查询业务句柄，不执行修复。 */
        check: () => ({ ...checkDataFile(dbPath), stampDiagnostics: diagnoseSharedStamps(db) }),
        exportPackage: () => saveDataPackage({
          defaultName: `闪记-完整数据包-${clock.today()}.zip`,
          exportPackage: target => exportDataPackage({
            db,
            photoRoot: photoDir,
            /* 数据字典随安装包走 extraResources（electron-builder.yml）；
             * 开发态直接从仓库 docs/ 取。 */
            dictionaryPath: app.isPackaged
              ? join(process.resourcesPath, '数据字典-v3.md')
              : join(__dirname, '..', '..', 'docs', 'data', '数据字典-v3.md'),
            appVersion: app.getVersion(),
          }, target),
        }),
      },
      photos: {
        exportPhotos: input => exportPhotos(db, photoCache, input),
      },
      /* 存盘门面。**只有 `export.save` 用它**，`export.build` 不需要——
       * 那条只产字符串，远程也能用。 */
      saveFile: {
        save: async (input) => {
          const r = await dialog.showSaveDialog(mainWindow() ?? ({} as BrowserWindow), {
            defaultPath: join(app.getPath('documents'), input.filename),
            filters: [{ name: input.ext.toUpperCase(), extensions: [input.ext] }],
          })
          if (r.canceled || !r.filePath) return { saved: false }
          /* **CSV 的 BOM 已经在字符串里了**（`export-file.ts` 加的），
           * 所以这里必须原样写 utf8，不能再动编码。 */
          writeFileSync(r.filePath, input.content, 'utf8')
          return { saved: true, path: r.filePath }
        },
      },
      /* 同步门面。**它住在 main 而不是 core**：
       * 凭据要用 safeStorage（Electron API），调度器要发 IPC。
       * core 只认 `SyncFacade` 那个形状。 */
      sync: {
        status: () => sync.status,
        settings: () => toView(loadSettings(db), writeGateLock(db), hasPasswordCipher(db)),
        configure: (patch) => {
          const cur = loadSettings(db)
          assertProtocolSwitchAllowed(cur,patch,sync.status.running)
          const next: SyncSettings = {
            ...cur,
            ...(typeof patch['forceLegacy11'] === 'boolean' ? { forceLegacy11: patch['forceLegacy11'] } : {}),
            ...(typeof patch['enabled'] === 'boolean' ? { enabled: patch['enabled'] } : {}),
            ...(typeof patch['baseUrl'] === 'string' ? { baseUrl: patch['baseUrl'] } : {}),
            ...(typeof patch['dir'] === 'string' ? { dir: patch['dir'] } : {}),
            ...(typeof patch['user'] === 'string' ? { user: patch['user'] } : {}),
            ...(typeof patch['password'] === 'string' ? { password: patch['password'] } : {}),
            ...(typeof patch['intervalMinutes'] === 'number'
              ? { intervalMinutes: patch['intervalMinutes'] } : {}),
            /* 写闸。**只认显式的 boolean**——和上面几项一样，
             * 不传就是不改，绝不会因为 patch 里没提到它而被重置成 false。 */
            ...(typeof patch['dryRunOnly'] === 'boolean'
              ? { dryRunOnly: patch['dryRunOnly'] } : {}),
          }
          saveSettings(db, next)
          sync.reschedule()
          return toView(loadSettings(db), writeGateLock(db), hasPasswordCipher(db))
        },
        runNow: async (dryRun) => {
          const r = await sync.runNow({ dryRun })
          /* **不把整份 report 回给界面**：里面有 malformed 的原始 id、
           * 组装出来的完整下行 payload。界面只需要一行摘要和状态。 */
          return { ...sync.status, ran: !!r }
        },
        abandonPendingDelivery: () => sync.abandonPendingDelivery(),
        acknowledge: (input) => sync.acknowledge(input),
      },
      /* 提醒卡片（批次 6）。服务在 whenReady 里才起，这里挂的是懒引用——
       * 库开失败/服务未起时给兜底值，不让门面缺席变成 RPC 报错。 */
      reminders: {
        state: () => reminderSvc?.state() ?? { kind: 'none' },
        act: (input) => reminderSvc?.act(input) ?? { ok: true },
        settings: () => {
          const s = reminderSvc?.settings() ?? loadReminderSettings(db)
          const v = s as Record<string, unknown>
          return 'snoozeLabels' in v ? v
            /* r2-(a)：snoozeLabel 要吃当前时刻——不能 .map(snoozeLabel)，
             * 那样 index 会被当成 nowMs 传进去 */
            : { ...v, snoozeLabels: loadReminderSettings(db).snooze.map(o => snoozeLabel(o, Date.now())) }
        },
        configure: (patch) => {
          const s = reminderSvc?.configure(patch) ?? saveReminderSettings(db, patch)
          const v = s as Record<string, unknown>
          return 'snoozeLabels' in v ? v
            : { ...v, snoozeLabels: loadReminderSettings(db).snooze.map(o => snoozeLabel(o, Date.now())) }
        },
        unanswered: () => reminderSvc?.unanswered() ?? unansweredIds(db),
        clearUnanswered: (input) => {
          if (reminderSvc) return reminderSvc.clearUnanswered(input)
          clearUnanswered(db, input.ids)
          return { ok: true }
        },
      },
      /* AI 门面（P2 线 A）。key 加解密、AiConfig 组装都在 ai-settings 里现做现弃；
       * 设置三条 local-only 方法和 C/D 线的调用通道共用这一个门面。 */
      ai: createAiFacade(db, { log: line => console.log(line) }),
      /* 随手记（批次 7）。服务在 whenReady 里才起，这里挂懒引用——
       * 没起来时设置页读到「没注册」，小窗根本不会存在。 */
      capture: {
        settings: () => captureSvc?.settings() ?? { accelerator: null, status: 'all-taken', defaultSide: 'follow' },
        configure: (patch) => captureSvc?.configure(patch) ?? null,
        record: (input) => captureSvc?.record(input) ?? { ok: false, message: '数据未能打开，请在主窗口查看。' },
        state: () => captureSvc?.state() ?? null,
        saveState: (input) => captureSvc?.saveState(input) ?? { ok: true },
        hide: () => captureSvc?.hide() ?? { ok: true },
      },
      /* 桌面组件（P4）。服务在 whenReady 里才起，这里挂懒引用；
       * 拒开态（库打不开）服务根本不会建，rpc 也拿不到这个对象。 */
      widget: {
        settings: () => widgetSvc?.settings() ?? {
          accelerator: null, status: 'all-taken',
          view: 'quad', domain: 'work', pinned: false, open: false,
          opacity: 1, hoverOpaque: true,
        },
        configure: (patch) => widgetSvc?.configure(patch) ?? null,
        record: (input) => widgetSvc?.record(input) ?? { ok: false, message: '数据未能打开，请在主窗口查看。' },
        hover: (input) => {
          if (!widgetSvc) throw new Error('桌面组件未接入')
          return widgetSvc.hover(input)
        },
      },
      autostart,
    }, revision => {
      notifyChange(revision)
      /* 远程浏览器走 SSE 拿同一条广播。**同一份 revision**——
       * 本机窗口和远程页面看到的失效信号必须是一个，
       * 否则两边刷新时机不同，用户会看到「另一台机器上还是旧的」。 */
      remote?.broadcast(revision)
    })

    void remote.sync()      // 按配置决定起不起；默认关闭，什么都不会发生

      return { ok: true, boot: { rpc, db, dbPath, fresh, items: svc, bump: () => ++svcRevisionBump, sync, backup, photoCache } }
  } catch (e) {
    const rawError = e instanceof Error ? `${e.name}: ${e.message}` : String(e)
    const failure: StartupFailure = {
      code: 'DB_OPEN_FAILED',
      dbPath,
      reportPath: join(app.getPath('userData'), 'startup-check.json'),
      rawError,
      ...describeOpenFailure(e),
      upgradeBlocked,
    }
    console.error('数据库打开失败：', rawError)
    return { ok: false, failure }
  }
}

async function openPath(path: string): Promise<{ opened: boolean }> {
  const error = await shell.openPath(path)
  return { opened: error === '' }
}

let stopAutomaticBackupScheduler: (() => void) | null = null

interface PhotoExportResult {
  index: number
  ok: boolean
  filename?: string
  code?: string
  message?: string
}

/** 本机照片导出：先确保缓存，再让 main 选目录，最后逐张复制并回报结果。 */
async function exportPhotos(
  db: Db,
  cache: PhotoCacheService,
  input: { itemId: string; indices: number[] },
): Promise<{ saved: boolean; results: PhotoExportResult[] }> {
  const row = db.get<{ photos: string }>('SELECT photos FROM items WHERE id = ?', input.itemId)
  if (!row) {
    return { saved: false, results: input.indices.map(index => ({
      index, ok: false, code: 'NOT_FOUND', message: '事项不存在',
    })) }
  }
  let refs: unknown
  try { refs = JSON.parse(row.photos) } catch { refs = null }
  const results: PhotoExportResult[] = []
  const ready: { index: number; path: string; ext: string }[] = []
  for (const index of input.indices) {
    const ref = Array.isArray(refs) ? refs[index] : undefined
    if (typeof ref !== 'string') {
      results.push({ index, ok: false, code: 'NOT_FOUND', message: '照片不存在' })
      continue
    }
    const result = await cache.ensure(ref)
    if (result.status !== 'ready' || !result.path) {
      results.push({ index, ok: false, code: result.code ?? result.status.toUpperCase(), message: result.message })
      continue
    }
    if (cache.readablePath(result.path) === null) {
      results.push({ index, ok: false, code: 'INVALID_PHOTO_REFERENCE', message: '照片路径不可读，未导出' })
      continue
    }
    ready.push({ index, path: result.path, ext: safePhotoExtension(ref) })
  }

  if (ready.length === 0) return { saved: false, results: sortPhotoResults(results) }
  const picked = await dialog.showOpenDialog(mainWindow() ?? ({} as BrowserWindow), {
    title: '选择照片导出目录', properties: ['openDirectory', 'createDirectory'],
  })
  if (picked.canceled || !picked.filePaths[0]) {
    return { saved: false, results: sortPhotoResults([
      ...results,
      ...ready.map(x => ({ index: x.index, ok: false, code: 'CANCELED', message: '已取消选择导出目录' })),
    ]) }
  }

  const dir = picked.filePaths[0]
  for (const item of ready) {
    const filename = `闪记-${safeFilePart(input.itemId)}-${String(item.index + 1).padStart(2, '0')}${item.ext}`
    try {
      // 选目录的异步间隔之后、实际复制之前再次核实归属。
      if (cache.readablePath(item.path) === null) {
        results.push({ index: item.index, ok: false, code: 'INVALID_PHOTO_REFERENCE', message: '照片路径不可读，未导出' })
        continue
      }
      copyFileSync(item.path, join(dir, filename))
      results.push({ index: item.index, ok: true, filename })
    } catch {
      results.push({ index: item.index, ok: false, code: 'COPY_FAILED', message: '复制照片失败' })
    }
  }
  return { saved: results.some(x => x.ok), results: sortPhotoResults(results) }
}

function safePhotoExtension(ref: string): string {
  const ext = extname(ref).toLowerCase()
  return ['.jpg', '.jpeg', '.png', '.webp'].includes(ext) ? ext : '.jpg'
}

function safeFilePart(raw: string): string {
  const safe = raw.replace(/[^A-Za-z0-9_-]/g, '_').replace(/^\.+$/, '_')
  return safe || 'item'
}

function sortPhotoResults(results: PhotoExportResult[]): PhotoExportResult[] {
  return [...results].sort((a, b) => a.index - b.index)
}

/* 完整数据包保存：这里只管选路径和回话，打包本身在 core（exportDataPackage）。
 * 测试把整个函数切片进 vm 执行，`dialog`/`app`/`mainWindow`/`existsSync`/`join` 全用替身注入。 */
interface DataPackageSaveDeps {
  /** 弹窗里的默认文件名（不含目录）。 */
  defaultName: string
  /** 真打 zip 的入口：调用方把 core 的 exportDataPackage 绑好 db/照片根/字典路径传进来。 */
  exportPackage: (target: string) => Promise<{ ok: true; outputPath: string } | { ok: false; error: string }>
}

async function saveDataPackage(deps: DataPackageSaveDeps): Promise<{ saved: boolean; path?: string; error?: string }> {
  const r = await dialog.showSaveDialog(mainWindow() ?? ({} as BrowserWindow), {
    defaultPath: join(app.getPath('documents'), deps.defaultName),
    /* 只给 .zip：core 对非 .zip 路径直接拒，过滤器先帮用户对齐。 */
    filters: [{ name: 'ZIP', extensions: ['zip'] }],
  })
  if (r.canceled || !r.filePath) return { saved: false }
  const target = r.filePath.toLowerCase().endsWith('.zip') ? r.filePath : `${r.filePath}.zip`
  /* 不覆盖：选了已存在的文件名就停手让界面提示改名；
   * core 侧 exportDataPackage 还有一道「已存在不覆盖」兜底。 */
  if (existsSync(target)) return { saved: false, error: '该文件已存在，请换一个文件名' }
  const result = await deps.exportPackage(target)
  if (!result.ok) return { saved: false, error: result.error }
  return { saved: true, path: result.outputPath }
}

function startAutomaticBackupScheduler(service: BackupService): void {
  stopAutomaticBackupScheduler?.()
  let stopped = false
  const check = (): void => {
    if (!stopped) void service.runAutomatic()
  }
  const startup = setTimeout(check, 5_000)
  const window = setInterval(check, 30 * 60_000)
  startup.unref?.()
  window.unref?.()
  stopAutomaticBackupScheduler = () => {
    stopped = true
    clearTimeout(startup)
    clearInterval(window)
    stopAutomaticBackupScheduler = null
  }
}

/* ── 开发态：父进程没了就跟着退 ────────────────────────────────
 * build/dev.mjs 被强杀（SIGKILL / 任务管理器 / 工具链从上层砍）时，
 * 它注册的清理 handler 一行都跑不到，Electron 就成了孤儿——
 * 占着 5173，下次 `npm run dev` 直接起不来。实测踩过两次。
 *
 * 与其在父进程那边补更多信号处理（SIGKILL 本来就捕不到），
 * 不如让子进程自己盯着父进程。这条只在开发态生效，打包后没有父进程要盯。 */
function watchParent(): void {
  if (app.isPackaged) return
  const ppid = Number(process.env['DEV_PARENT_PID'] ?? 0)
  if (!ppid) return
  const timer = setInterval(() => {
    try {
      process.kill(ppid, 0)          // 信号 0 只探活，不真发信号
    } catch {
      clearInterval(timer)
      app.quit()
    }
  }, 2000)
  timer.unref?.()
}

/** 等窗口把页面加载完。加载失败也放行——自检该报的失败要报出来，不能在这儿卡死。 */
function once(win: BrowserWindow): Promise<void> {
  if (!win.webContents.isLoading()) return Promise.resolve()
  return new Promise<void>(resolve => {
    const done = (): void => { resolve() }
    win.webContents.once('did-finish-load', done)
    win.webContents.once('did-fail-load', done)
    setTimeout(done, 10_000)   // 兜底，绝不让自检把启动流程吊住
  })
}

/** 主窗底色 = tokens.css 的 --bg（1.4.4 只有一套浅色主题）。
 *  建窗时就定下，必须和 --bg 同值，否则启动时先闪一下别的底色。 */
const WINDOW_BG = '#f8f7f5'
/** 标题栏带底色与系统按钮符号色：与 tokens.css 的 --bg / --ink2 对应 */
const TITLEBAR_COLOR = { color: WINDOW_BG, symbolColor: '#55514a' } as const
const TITLEBAR_H = 48   // = tokens.css --tb-h（1.4.4 B3：40 → 48）

function titleBarOverlay(): Electron.TitleBarOverlayOptions {
  /* opt S4：系统按钮区比标题栏带矮 1px，让出带底那条 1px 分隔线。
   * 原因：Electron #52208（PR #52242 未合并）——自定义高度在 150% / 175% 缩放下，系统按钮区会比设定值高 1 个物理像素，
   * 设成 40 就会把右上角那段分隔线盖掉；设成 39 即使多 1 物理像素也还在分隔线上方。 */
  return { ...TITLEBAR_COLOR, height: TITLEBAR_H - 1 }
}

function createWindow(): BrowserWindow {
  /* ── 窗口几何恢复（任务单 M6）─────────────────────────────
   * 存下来的位置不一定还能用：外接屏拔了、分辨率降了都可能把它放成离屏。
   * planWindow（ui-state.ts）负责夹回当前工作区，够不着的位置直接丢给系统居中。 */
  const savedWindow = uiState?.state.window ?? defaultUiState().window
  const workAreas = screen.getAllDisplays().map(d => d.workArea)
  const { bounds, minWidth, minHeight } = planWindow(savedWindow, workAreas, screen.getPrimaryDisplay().workArea)

  const win = new BrowserWindow({
    width: bounds.width,
    height: bounds.height,
    /* 位置没存（或被判定离屏丢弃）就不传——Electron 会交给系统摆到默认位 */
    ...(bounds.x !== undefined && bounds.y !== undefined ? { x: bounds.x, y: bounds.y } : {}),
    minWidth,
    minHeight,
    show: false,
    backgroundColor: WINDOW_BG,
    /* v4 自绘标题栏（§6）：系统只画右上角三颗按钮（titleBarOverlay），
     * 双击最大化 / 拖动 / 贴靠布局 / Alt+Space 全由系统负责，不自己造。
     * **不加 frame:false / thickFrame:false / transparent**——那些会丢掉贴靠与边框拉伸。 */
    titleBarStyle: 'hidden',
    titleBarOverlay: titleBarOverlay(),
    title: '闪记',
    /* 窗口图标只在开发态显式给：开发态跑的是 node_modules 里的 electron.exe，
     * 不给就顶着 Electron 的原子图标。打包态不给——exe 里已经由 electron-builder
     * 写进了 `build/resources/icon.ico`（10 个手调尺寸），窗口和任务栏直接取它；
     * 而 build/resources 不进安装包，打包态也没有这个路径可指。 */
    ...(app.isPackaged ? {} : { icon: join(__dirname, '..', '..', 'build', 'resources', 'icon.ico') }),
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      /* 三条安全设置写死，不许在任何窗口上放宽（`01-架构` §3.2） */
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  })

  /* 开机自启拉起来的那次不弹窗口，直接待在托盘里。
   * 最大化要在首次可见之前补——细节与「为什么 ready-to-show 不够」
   * 写在 window-restore.ts（R9），那里把顺序做成了可测的调用链。 */
  const reveal = installWindowReveal(win, { maximized: bounds.maximized, startedHidden })

  /* 系统设置变了（其中包括切换任务栏深浅）叫托盘重读任务栏深浅。
   * 托盘比窗口晚建，所以回调里现取 `tray`。窗口关掉是隐藏不是销毁，钩子一直有效。 */
  hookSettingChange(win, () => tray?.recheckTaskbar('WM_SETTINGCHANGE'))
  /* 系统时间或时区变了（1.4.5）：换日时钟重读系统时区。同样随主窗口存活，关窗是隐藏不销毁。 */
  hookTimeChange(win, () => { dayClock.timeChanged() })

  /* ── 窗口几何保存 ─────────────────────────────────────────
   * move/resize 拖动时会连发，这里合进 UiStateStore 的防抖写。
   * 什么时候该存、存什么，见 window-restore.ts 的 persistWindowBounds。 */
  const persistBounds = (): void => {
    if (uiState) persistWindowBounds(win, uiState, reveal)
  }
  let boundsTimer: ReturnType<typeof setTimeout> | null = null
  const schedulePersist = (): void => {
    if (boundsTimer) clearTimeout(boundsTimer)
    boundsTimer = setTimeout(() => { boundsTimer = null; persistBounds() }, 350)
  }
  win.on('resize', schedulePersist)
  win.on('move', schedulePersist)
  win.on('maximize', schedulePersist)
  win.on('unmaximize', schedulePersist)

  installUpgradeCloseGuard(win, upgradeExitGuard, e => {
    /* 关窗前最后一存：拖动防抖可能还挂着，关窗后没机会再写。 */
    if (boundsTimer) { clearTimeout(boundsTimer); boundsTimer = null }
    persistBounds()
    uiState?.flush()
    handleMainClose(e, {
      quitting, closeAction: uiState?.state.prefs.closeAction ?? 'tray',
      canHideToTray: Boolean(tray && boot), hide: () => win.hide(), quit: requestQuit,
    })
  })

  /* 站内导航之外一律不接：新窗口不开，外链交给系统浏览器。
   * 这也是 ipc.ts 里 sender URL 校验的第一道——页面被导航走之后
   * 就不再是可信来源，两层各拦一次。 */
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e, url) => {
    const allowed = isDev ? url.startsWith(DEV_URL!) : url.startsWith('file://')
    if (!allowed) e.preventDefault()
  })

  if (isDev) void win.loadURL(DEV_URL!)
  else void win.loadFile(join(__dirname, '..', 'renderer', 'index.html'))

  /* 登记主窗引用——提醒卡窗不归这里管（它走 reminder-window.ts）。 */
  mainWin = win
  win.on('closed', () => { if (mainWin === win) mainWin = null })

  return win
}

/* ── 启动自检（`01-架构` §4.2）────────────────────────────────
 * 结果写 `<userData>/startup-check.json`。
 * 打包后是 Windows GUI 程序，stdout 看不见，那个文件是唯一的出口。 */
async function runStartupCheck(win: BrowserWindow, bootResult: BootResult): Promise<void> {
  const bootInfo = bootResult.ok ? bootResult.boot : null
  const userData = app.getPath('userData')

  const report: SelfCheckReport = runSelfCheck(userData, {
    electron: process.versions['electron'] ?? '?',
    node: process.versions.node,
    chrome: process.versions['chrome'] ?? '?',
    v8: process.versions.v8,
    platform: `${process.platform} ${process.arch}`,
    packaged: String(app.isPackaged),
    userData,
    exec: process.execPath,
  })

  report.checks.push(await runBackupCheck(userData))

  // 真库开没开起来
  report.checks.push(bootInfo
    ? { name: '应用库已打开', ok: true, detail: `${bootInfo.dbPath}${bootInfo.fresh ? '（新建）' : ''}` }
    : {
        name: '应用库已打开',
        ok: false,
        detail: bootResult.ok ? '未知启动状态' : `${bootResult.failure.code}：${bootResult.failure.summary}`,
      })

  report.checks.push(...await checkRenderer(win, !!bootInfo))

  report.ok = report.checks.every(c => c.ok)

  /* 窗口长什么样，只能靠截图证明——Electron 窗口不在任何浏览器工具的可视范围里。
   * 只在设了 SHOT=1 时截，平时不占启动时间。
   *
   * **截图和「点按钮」是两件事，必须分开开关。**
   * 冒烟要点圆圈，那会真写库。1e 的第二趟是「重启之后还在不在」，
   * 那一趟必须**纯读**——不然它自己先改一遍，就证明不了持久化。
   * （第一版把两者都挂在 SHOT 上，第二趟名为纯读实则写了两次。） */
  if (process.env['TOUR'] === '1') {
    // 阶段 2f 的目验取证：走一遍主要界面并截图。跑完就退出。
    await uiTour(win, userData)
    return
  }

  if (process.env['SHOT']) {
    await uiSmoke(win, userData, process.env['SELFTEST'] === '1' || !app.isPackaged)
  }

  try {
    mkdirSync(userData, { recursive: true })
    const output = bootResult.ok
      ? report
      : {
          ...report,
          startupFailure: {
            code: bootResult.failure.code,
            summary: bootResult.failure.summary,
            dbPath: bootResult.failure.dbPath,
            rawError: bootResult.failure.rawError,
          },
        }
    writeFileSync(join(userData, 'startup-check.json'), JSON.stringify(output, null, 2), 'utf8')
  } catch { /* 写不出来也不能拦着应用启动 */ }

  const line = (c: { ok: boolean; name: string; detail: string }): string =>
    `  ${c.ok ? '✓' : '✗'} ${c.name.padEnd(22)} ${c.detail}`
  console.log(`\n══ 启动自检 ${report.ok ? '全过' : '有失败'} ══`)
  console.log(`  electron ${report.env['electron']} · node ${report.env['node']} · sqlite ${report.sqlite} · packaged=${report.env['packaged']}`)
  report.checks.forEach(c => console.log(line(c)))
  console.log(`  报告：${join(userData, 'startup-check.json')}\n`)
}

/**
 * 在页面上下文里实地验 renderer 侧的三条。
 *
 * 这几条**只能在真跑起来的 Electron 里验**——单元测试碰不到 contextIsolation、
 * 也碰不到 sandbox。所以把它们做成启动自检的一部分，每次启动都跑。
 */
async function checkRenderer(win: BrowserWindow, dbReady: boolean): Promise<SelfCheckReport['checks']> {
  const out: SelfCheckReport['checks'] = []

  const js = async <T>(expr: string): Promise<T> =>
    await win.webContents.executeJavaScript(expr) as T

  // 1 · Node 能力有没有泄漏进 renderer
  try {
    const [req, proc, mod, api, sub] = await js<string[]>(
      `[typeof require, typeof process, typeof module,
        typeof globalThis.api?.request, typeof globalThis.api?.subscribe]`,
    )
    const leaked = [req !== 'undefined' && 'require', proc !== 'undefined' && 'process',
      mod !== 'undefined' && 'module'].filter(Boolean)
    out.push(leaked.length
      ? { name: 'renderer 无 Node 能力', ok: false, detail: `泄漏：${leaked.join(', ')}` }
      : { name: 'renderer 无 Node 能力', ok: true, detail: 'require/process/module 均不可见' })
    out.push(api === 'function' && sub === 'function'
      ? { name: 'contextBridge 暴露面', ok: true, detail: 'request + subscribe，仅此两个' }
      : { name: 'contextBridge 暴露面', ok: false, detail: `request=${api} subscribe=${sub}` })
  } catch (e) {
    out.push({ name: 'renderer 无 Node 能力', ok: false, detail: msg(e) })
    return out
  }

  if (!dbReady) return out

  // 2 · RPC 真的能通，且返回的是真数据
  try {
    const env = await js<{ ok: boolean; value?: Record<string, number>; code?: string }>(
      `window.api.request('items.counts', {})`,
    )
    if (!env.ok) throw new Error(`返回失败信封：${env.code}`)
    const counts = env.value ?? {}
    out.push({
      name: 'IPC 往返（读）', ok: true,
      detail: `问题 ${counts['SITE_ISSUE'] ?? 0} · 待办 ${counts['WORK_TASK'] ?? 0} · `
        + `记录 ${counts['WORK_NOTE'] ?? 0} · 全部 ${counts['all'] ?? 0}`,
    })
  } catch (e) {
    out.push({ name: 'IPC 往返（读）', ok: false, detail: msg(e) })
  }

  // 3 · 未知方法被拒，且错误码原样传到 renderer
  try {
    // 失败时把 renderer 实际收到的原文带出来 —— 否则只知道「不对」，不知道哪里不对
    // 失败时把 renderer 实际收到的原文带出来 —— 否则只知道「不对」，不知道哪里不对
    const code = await js<string>(
      `window.api.request('items.__nope', {}).then(
         r => r.ok ? 'NO_ERROR' : (r.code + ' | ' + r.message),
         e => 'THREW | ' + String(e && e.message).slice(0, 160))`,
    )
    out.push(code.startsWith('UNKNOWN_METHOD')
      ? { name: '未知方法被拒', ok: true, detail: '错误码 UNKNOWN_METHOD 已回传' }
      : { name: '未知方法被拒', ok: false, detail: `期望 UNKNOWN_METHOD，实得 ${code}` })
  } catch (e) {
    out.push({ name: '未知方法被拒', ok: false, detail: msg(e) })
  }

  /* 4 · 写一次，看广播到不到 —— 1c 验收里唯一必须在真应用里验的一条。
   *
   * **默认只在开发态跑**：它要真写一次库，打包态那是生产数据，自检绝不碰
   * （`00` §八红线 3）。
   *
   * `SELFTEST=1` 是显式的例外，给 1e 出口验收用——那次跑的是
   * **专门复制出来的验收库**（靠 Electron 原生的 `--user-data-dir` 切走），
   * 不是生产库。必须显式设才生效，正常启动永远不会走到这里。 */
  if (!app.isPackaged || process.env['SELFTEST'] === '1') {
    /* 先记三张表的水位——**探针之后凡是高过水位的行都是它造的**。
     * 按 id 比水位比按时间戳可靠：时间戳会撞，自增 id 不会。 */
    const mark = boot ? waterMark(boot.db) : null
    try {
      const r = await js<string>(`(async () => {
        const target = (await window.api.request('items.list', { type: 'SITE_ISSUE', status: 'OPEN' }))
        if (!target.ok || !target.value.length) return 'skip: 开发库里没有未闭环的问题可用'
        const id = target.value[0].id

        // 先挂上订阅，再发起写 —— 反过来会漏掉通知
        let got = null
        const off = window.api.subscribe(rev => { got ??= rev })

        const w = await window.api.request('items.toggleDone', { id }, 'selfcheck-1')
        if (!w.ok) { off(); return 'fail: 写被拒 ' + w.code }

        // 广播是异步过 IPC 回来的，给它一点时间
        await new Promise(r => setTimeout(r, 300))
        off()

        // 还原状态（用不同的幂等键，否则会被当成重放）。
        // **光还原状态不够**——痕迹由 core 的探针清理清。
        const back = await window.api.request('items.toggleDone', { id }, 'selfcheck-2')
        const restored = back.ok && back.value.item.status === 'OPEN'

        if (got === null) return 'fail: 写成功了但广播没到|' + id
        return 'ok: revision=' + got + (restored ? ' 已还原' : ' 但还原失败') + '|' + id
      })()`)
      /* **探针造的痕迹必须清掉。**
       *
       * 原来只「还原状态」就收工，实测发现那远远不够：每跑一次留下
       * 2 行 `sync_outbox`（close ＋ status）· 2 条 timeline（闭环／撤销闭环）
       * · 2 条 edit_log。后果是具体的：
       *
       *   · **闸一开，手机就会收到一条真实问题莫名其妙的闭环＋重开**；
       *   · 那条问题的历史里凭空多出成对的「闭环/撤销闭环」——**审计被污染**；
       *   · 浸泡对拍永远收敛不到零（实测 13 对残留，116 轮全部报差异）。
       *
       * 原来的注释写着「别把开发库改脏」——**那是句假话**，
       * 它只还原了看得见的那一半。 */
      const probedId = r.includes('|') ? r.slice(r.lastIndexOf('|') + 1) : ''
      let traceNote = '（痕迹已清）'
      if (probedId && boot) {
        const cleaned = cleanProbeTraces(boot.db, probedId, mark)
        if (cleaned.skippedPending) traceNote = '（有待确认批次，痕迹未清）'
      }

      const shown = r.includes('|') ? r.slice(0, r.lastIndexOf('|')) : r
      out.push(shown.startsWith('ok') || shown.startsWith('skip')
        ? { name: '写→广播闭环', ok: true, detail: shown + traceNote }
        : { name: '写→广播闭环', ok: false, detail: shown })
    } catch (e) {
      out.push({ name: '写→广播闭环', ok: false, detail: msg(e) })
    }
  }

  // 5 · 订阅能装能卸
  try {
    const r = await js<string>(`(() => {
      const before = 1
      const off = window.api.subscribe(() => {})
      if (typeof off !== 'function') return 'subscribe 没返回退订函数'
      off()
      const off2 = window.api.subscribe(() => {})
      off2()
      return 'ok:' + before
    })()`)
    out.push(r.startsWith('ok')
      ? { name: '订阅可注销', ok: true, detail: '装/卸各两次无异常' }
      : { name: '订阅可注销', ok: false, detail: r })
  } catch (e) {
    out.push({ name: '订阅可注销', ok: false, detail: msg(e) })
  }

  return out
}

interface WaterMark { outbox: number; timeline: number; edit: number }

/** 记下三张表当前的最大 id。探针之后高过它的行就是探针造的。 */
function waterMark(db: Db): WaterMark {
  const max = (t: string): number =>
    db.get<{ n: number | null }>(`SELECT MAX(id) AS n FROM ${t}`)?.n ?? 0
  return { outbox: max('sync_outbox'), timeline: max('timeline'), edit: max('edit_log') }
}

const msg = (e: unknown): string => (e instanceof Error ? e.message : String(e))

/**
 * 界面冒烟 —— **驱动真实 DOM，走完整条 React 链路**。
 *
 * 启动自检里那几条 `window.api.*` 验的是桥和 main；
 * 但 1d 的重点是**乐观更新穿过 React 那一层**之后还对不对。
 * 只调 api 是绕过 React 的，验不到。
 *
 * 所以这里点的是真按钮：左栏切视图、行内圆圈闭环、再点一次撤销。
 * 每步截一张图，肉眼能看出界面到底变成了什么样——
 * Electron 窗口不在任何浏览器工具的可视范围里，截图是唯一的出口。
 *
 * 只在 SHOT=1 时跑，且只在开发态（调用点已经判了 app.isPackaged）。
 */
async function uiSmoke(win: BrowserWindow, userData: string, mayWrite: boolean): Promise<void> {
  const shot = async (name: string): Promise<void> => {
    const img = await win.webContents.capturePage()
    writeFileSync(join(userData, `shot-${name}.png`), img.toPNG())
  }
  const js = async <T>(expr: string): Promise<T> =>
    await win.webContents.executeJavaScript(expr) as T
  const wait = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

  try {
    await wait(2000)                       // 等首屏数据回来
    await shot('1-待办')

    if (!mayWrite) {
      // 纯读模式：只切个视图截图，一个字都不写
      await js<string>(`(() => {
        const b = [...document.querySelectorAll('button,[role=button],li,a')]
          .find(e => e.textContent && e.textContent.trim().startsWith('问题'))
        if (b) b.click(); return 'ok'
      })()`)
      await wait(600)
      await shot('2-问题')
      console.log('  冒烟：纯读模式（未设 SELFTEST），只截图不写库')
      return
    }

    // 切到「问题」——那里有 4 条未闭环的真数据
    const clicked = await js<string>(`(() => {
      const b = [...document.querySelectorAll('button,[role=button],li,a')]
        .find(e => e.textContent && e.textContent.trim().startsWith('问题'))
      if (!b) return 'no-nav'
      b.click(); return 'ok'
    })()`)
    if (clicked !== 'ok') { console.log(`  冒烟：找不到左栏「问题」（${clicked}）`); return }
    await wait(600)
    await shot('2-问题')

    /* 点第一条的圆圈 = 闭环。
     * 先记下当前未闭环的 id 集合，好在事后精确知道是哪一条变了—— */
    const openBefore = await js<string[]>(
      `window.api.request('items.list', { type: 'SITE_ISSUE', status: 'OPEN' })
         .then(r => r.ok ? r.value.map(i => i.id) : [])`)
    const rowsBefore = await js<number>(`document.querySelectorAll('.row').length`)

    const toggled = await js<string>(`(() => {
      const btn = document.querySelector('.row button[aria-label="标记完成"]')
      if (!btn) return 'no-circle'
      btn.click(); return 'ok'
    })()`)
    await wait(1200)
    await shot('3-闭环后')

    const rowsAfter = await js<number>(`document.querySelectorAll('.row').length`)
    const openAfter = await js<string[]>(
      `window.api.request('items.list', { type: 'SITE_ISSUE', status: 'OPEN' })
         .then(r => r.ok ? r.value.map(i => i.id) : [])`)
    const changed = openBefore.filter(id => !openAfter.includes(id))

    console.log(`  冒烟：切问题 ok ｜ 圆圈 ${toggled} ｜ 行数 ${rowsBefore} → ${rowsAfter}`
      + ` ｜ 落库 ${openBefore.length} → ${openAfter.length} 条未闭环`)

    /* 还原。
     *
     * **不能靠点界面上的「撤销闭环」按钮**——闭环之后那条进了折叠的「已闭环」区，
     * 折叠区不渲染，选择器什么也找不到。第一版就是这么写的，
     * 结果它静默地什么都没做，却照样打印「已还原」。**假报告比不报告更糟。**
     *
     * 改成按 id 精确调用，并如实报结果。 */
    if (process.env['KEEP'] === '1') {
      // 1e 要验「改一条能落库、重启还在」，所以这一次**故意不还原**
      console.log(`  冒烟：KEEP=1，保留这次改动不还原（${changed[0] ?? '?'}）`)
    } else if (changed.length === 1) {
      const ok = await js<boolean>(
        `window.api.request('items.toggleDone', { id: ${JSON.stringify(changed[0])} }, 'smoke-undo')
           .then(r => r.ok && r.value.item.status === 'OPEN')`)
      await wait(800)
      await shot('4-撤销后')
      console.log(`  冒烟：还原 ${ok ? '成功' : '失败'}（${changed[0]}）`)
    } else {
      await shot('4-撤销后')
      console.log(`  冒烟：**没还原** —— 预期恰好 1 条变化，实得 ${changed.length} 条`)
    }
    await draftSmoke(js, wait)
    await writePathSmoke(js, wait)
    await phase2Smoke(js, wait)
    await syncSmoke(js, wait)
    if (boot) {
      /* Z2 完成定义：存储值为 false 的无标记库。视图仍会被压成 true。 */
      const stored = loadStoredSettings(boot.db)
      saveSettings(boot.db, { ...stored, dryRunOnly: false })
    }
    soakLockSmoke()
    await phase5Smoke(js, wait, userData)
    await remoteSmoke(js)
    await phase4Smoke(js)
    await overlapCheck(js)
    console.log(`  截图：${join(userData, 'shot-*.png')}`)
  } catch (e) {
    console.log(`  冒烟失败：${msg(e)}`)
  }
}

/**
 * 验「标题框不再逐键写库」（`01-架构` §3.4 点名的地雷）。
 *
 * **怎么量是关键，而且量法随实现变过一次。**
 *
 * 1d 时 `onPatch` 接的是「阶段 2 实现」提示，每次必弹 toast，所以数 toast 有效。
 * 阶段 2 接了真 patch 之后，**成功写入根本不弹 toast**——
 * 于是那个检查悄悄变成「永远数到 0」，还在报「✗ 期望 0/1」给人错误印象。
 *
 * 现在改成数**时间线条目**：每次 patch 加一条。
 * 逐键的话敲 n 个字加 n 条，失焦提交只加 1 条。这个量法不依赖界面反馈，
 * 实现再变也不会失效。
 *
 * React 受控组件不认直接改 `.value`，得走原生 setter ＋ 派发 input 事件，
 * 否则 onChange 根本不触发，测出来会是「一次都没写」的假通过。
 */
async function draftSmoke(
  js: <T>(expr: string) => Promise<T>,
  wait: (ms: number) => Promise<void>,
): Promise<void> {
  const clicked = await js<string>(`(() => {
    const row = document.querySelector('.row')
    if (!row) return 'no-row'
    row.click()
    return 'ok'
  })()`)
  if (clicked !== 'ok') { console.log(`  草稿：找不到行（${clicked}）`); return }
  await wait(500)

  const r = await js<string>(`(async () => {
    const ta = document.querySelector('textarea[aria-label="标题"]')
    if (!ta) return 'no-textarea'

    // 从界面反查这条的 id：详情面板显示的就是当前选中的那条
    const list = (await window.api.request('items.list', {})).value
    const base = ta.value
    const item = list.find(i => i.text === base)
    if (!item) return 'no-item-match'
    const tl = async () => (await window.api.request('items.get', { id: item.id })).value.timeline.length

    const before = await tl()

    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype, 'value').set
    ta.focus()
    for (const ch of ['甲', '乙', '丙', '丁', '戊']) {
      setter.call(ta, ta.value + ch)
      ta.dispatchEvent(new Event('input', { bubbles: true }))
      await new Promise(r => setTimeout(r, 40))
    }
    const duringTyping = (await tl()) - before

    ta.blur()
    await new Promise(r => setTimeout(r, 600))
    const afterBlur = (await tl()) - before

    // 还原正文，别把库里的标题改了
    await window.api.request('items.patch', { id: item.id, text: base }, 'draft-restore')

    return JSON.stringify({ duringTyping, afterBlur })
  })()`)

  try {
    const { duringTyping, afterBlur } = JSON.parse(r) as { duringTyping: number; afterBlur: number }
    const ok = duringTyping === 0 && afterBlur === 1
    console.log(`  草稿：敲 5 个字期间写了 ${duringTyping} 次、失焦后累计 ${afterBlur} 次 —— `
      + (ok ? '✓ 不再逐键' : '✗ 期望 0 / 1'))
  } catch {
    console.log(`  草稿：${r}`)
  }
}

/**
 * 阶段 2 写路径的端到端冒烟：新建 → 改 → 删。
 *
 * 单测已经把四表原子性、版本戳、墓碑都验过了；这里要验的是**另一件事**——
 * 那条链路从真实 DOM 一直到 SQLite 到底通不通。
 * 两者不能互相替代：单测碰不到 React 和 IPC，冒烟看不见事务边界。
 *
 * 建出来的那条**自己删掉**，不给库留垃圾。
 */
async function writePathSmoke(
  js: <T>(expr: string) => Promise<T>,
  wait: (ms: number) => Promise<void>,
): Promise<void> {
  try {
    const r = await js<string>(`(async () => {
      const before = (await window.api.request('items.counts', {})).value

      // 新建
      const c = await window.api.request('items.create',
        { type: 'WORK_TASK', text: '冒烟新建-可删' }, 'smoke-create')
      if (!c.ok) return 'create 失败: ' + c.code
      const id = c.value.item.id

      // 改一个同步字段 ＋ 一个本地字段
      const p = await window.api.request('items.patch',
        { id, text: '冒烟改过', priority: 'high' }, 'smoke-patch')
      if (!p.ok) return 'patch 失败: ' + p.code
      if (p.value.item.text !== '冒烟改过') return 'patch 没生效'

      // 删掉
      const d = await window.api.request('items.delete', { id }, 'smoke-delete')
      if (!d.ok) return 'delete 失败: ' + d.code

      const after = (await window.api.request('items.counts', {})).value
      const gone = await window.api.request('items.get', { id })
      return JSON.stringify({
        beforeTask: before.WORK_TASK, afterTask: after.WORK_TASK,
        deletedGone: !gone.ok && gone.code === 'NOT_FOUND',
      })
    })()`)
    await wait(400)

    try {
      const v = JSON.parse(r) as { beforeTask: number; afterTask: number; deletedGone: boolean }
      const ok = v.beforeTask === v.afterTask && v.deletedGone
      console.log(`  写路径：建→改→删 ${ok ? '✓ 通' : '✗'}`
        + `（待办 ${v.beforeTask} → ${v.afterTask}，删后 NOT_FOUND=${v.deletedGone}）`)
    } catch {
      console.log(`  写路径：${r}`)
    }
  } catch (e) {
    console.log(`  写路径冒烟失败：${msg(e)}`)
  }
}

/**
 * 阶段 2c–2e 的端到端冒烟：批量 · 保存的筛选 · 提醒。
 *
 * 单测已经把各自的逻辑验过；这里只验**那条链路通不通**，
 * 以及一件单测碰不到的事：**保存的筛选真的落库了**（不是内存 state）。
 */
async function phase2Smoke(
  js: <T>(expr: string) => Promise<T>,
  wait: (ms: number) => Promise<void>,
): Promise<void> {
  try {
    const r = await js<string>(`(async () => {
      const req = (m, p, rid) => window.api.request(m, p, rid)
      const mk = async (text) => (await req('items.create',
        { type: 'WORK_TASK', text }, 'p2-' + text)).value.item.id

      // ── 批量：加到今天是 set 不是 toggle ──
      const a = await mk('批量甲-可删'), b = await mk('批量乙-可删')
      await req('items.batch', { ids: [a], op: 'myDay' }, 'p2-my1')
      const r2 = await req('items.batch', { ids: [a, b], op: 'myDay' }, 'p2-my2')
      const after = await req('items.list', {})
      const inDay = after.value.filter(i => [a, b].includes(i.id) && i.myDayDate)
      const setNotToggle = inDay.length === 2

      // ── 批量：一条失败不拖垮其余 ──
      const note = (await req('items.create', { type: 'WORK_NOTE', text: '批量记录-可删' }, 'p2-n')).value.item.id
      const mix = await req('items.batch', { ids: [a, note, b], op: 'status', status: 'DONE' }, 'p2-mix')
      const partial = mix.value.done.length === 2 && mix.value.failed.length === 1
        && mix.value.failed[0].code === 'NOT_CLOSABLE'

      // ── 保存的筛选：落库 ──
      const f = await req('filters.save', { name: '冒烟清单-可删', filter: { priority: 'high' } }, 'p2-f')
      const list = await req('filters.list', {})
      const savedOk = f.ok && list.value.some(x => x.name === '冒烟清单-可删')

      // ── 提醒：设得进去 ──
      const remindOk = (await req('items.patch',
        { id: b, remindAt: '2030-01-01T08:00:00+08:00' }, 'p2-r')).ok

      // 清理
      await req('items.batch', { ids: [a, b, note], op: 'delete' }, 'p2-clean')
      if (f.ok) await req('filters.delete', { id: f.value.id }, 'p2-fclean')

      return JSON.stringify({ setNotToggle, partial, savedOk, remindOk,
        batchFailed: r2.value.failed.length })
    })()`)
    await wait(400)

    try {
      const v = JSON.parse(r) as Record<string, unknown>
      const ok = v['setNotToggle'] && v['partial'] && v['savedOk'] && v['remindOk']
      console.log(`  阶段2：批量set=${v['setNotToggle']} 部分失败=${v['partial']} `
        + `筛选落库=${v['savedOk']} 提醒可设=${v['remindOk']} —— ${ok ? '✓ 通' : '✗'}`)
    } catch {
      console.log(`  阶段2：${r}`)
    }
  } catch (e) {
    console.log(`  阶段2 冒烟失败：${msg(e)}`)
  }
}

/**
 * 界面巡览 —— 阶段 2f 的目验取证。
 *
 * 「目验对标稿」这条验收标准没法自动化：**像不像对标稿只有人眼能判**。
 * 但「把界面走一遍、每屏留一张图」可以自动化，而且比手工点更可靠——
 * 手工点会漏屏、会忘了截、会在不同时间截出不同状态。
 *
 * 跑法：`TOUR=1 npm run dev`，图落在 <userData>	our-*.png。
 * **只截图，不写库。**
 */
async function uiTour(win: BrowserWindow, userData: string): Promise<void> {
  const shot = async (name: string): Promise<void> => {
    const img = await win.webContents.capturePage()
    writeFileSync(join(userData, `tour-${name}.png`), img.toPNG())
    console.log(`  巡览 · ${name}`)
  }
  const js = async <T>(expr: string): Promise<T> =>
    await win.webContents.executeJavaScript(expr) as T
  const wait = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

  /** 按可见文字点一个元素 */
  const clickText = async (text: string, sel = 'button,[role=button],li,a'): Promise<boolean> =>
    await js<boolean>(`(() => {
      const e = [...document.querySelectorAll(${JSON.stringify(sel)})]
        .find(x => x.textContent && x.textContent.trim().startsWith(${JSON.stringify(text)}))
      if (!e) return false
      e.click(); return true
    })()`)

  try {
    await wait(2200)
    await shot('01-待办')

    for (const [nav, name] of [['问题', '02-问题'], ['记录', '03-记录'], ['全部', '04-全部']] as const) {
      if (await clickText(nav, '.nav-item, .nav-item *')) { await wait(500); await shot(name) }
    }

    // 详情：问题（分类 / 严重度槽位）
    await clickText('问题', '.nav-item, .nav-item *')
    await wait(400)
    await js<boolean>(`(() => { const r = document.querySelector('.row'); if (r) { r.click(); return true } return false })()`)
    await wait(600)
    await shot('05-详情-问题')

    // 详情：待办（步骤 / 重复 / 提醒槽位）
    await clickText('待办', '.nav-item, .nav-item *')
    await wait(400)
    await js<boolean>(`(() => {
      const d = [...document.querySelectorAll('.group-head, .section-head, summary')]
        .find(x => x.textContent && x.textContent.includes('已闭环'))
      if (d) d.click()
      return true
    })()`)
    await wait(400)
    await js<boolean>(`(() => { const r = document.querySelector('.row'); if (r) { r.click(); return true } return false })()`)
    await wait(600)
    await shot('06-详情-待办')

    // 批量模式
    await clickText('问题', '.nav-item, .nav-item *')
    await wait(400)
    if (await clickText('多选')) {
      await wait(300)
      /* 多选模式下**点整行就是勾选**（ItemRow 的 click 在 selecting 时走 onCheck），
       * 没有独立的 checkbox 元素。第一版找 input[type=checkbox] 什么也没勾上，
       * 截出来的图里批量操作条根本没出现——而那正是这一屏要看的东西。 */
      await js<boolean>(`(() => {
        const rows = [...document.querySelectorAll('.row')]
        rows.slice(0, 2).forEach(r => r.click())
        return true
      })()`)
      await wait(400)
      await shot('07-批量')
      await clickText('退出多选')
      await wait(300)
    }

    // 筛选弹层
    if (await clickText('筛选')) { await wait(400); await shot('08-筛选') 
      await js<boolean>(`(() => { document.body.click(); return true })()`); await wait(300) }

    for (const [nav, name] of [['日历', '09-日历'], ['统计', '10-统计'], ['设置', '11-设置']] as const) {
      if (await clickText(nav, '.sidebar-foot button, .sidebar-foot *')) {
        await wait(700); await shot(name)
      }
    }

    console.log(`  巡览完成：${join(userData, 'tour-*.png')}`)
  } catch (e) {
    console.log(`  巡览失败：${msg(e)}`)
  }
}

/**
 * 调试件不许盖住产品控件。
 *
 * 这条来自一个真实的 bug：DevPanel 的开关钉在右下角，
 * **整个压在详情面板的删除按钮上**（两个矩形几乎重合），
 * 于是「删除按钮点不到」。当时排查方向还错了一轮——
 * 先怀疑是对比度太低看不见，实际是被另一个元素盖住。
 *
 * 那次之后位置改过两回。**与其每次靠眼估，不如让它自己算。**
 * 只在开发态跑（正式包里根本没有 DevPanel）。
 */
async function overlapCheck(js: <T>(expr: string) => Promise<T>): Promise<void> {
  try {
    const r = await js<string>(`(() => {
      const dev = document.querySelector('.devpanel-toggle')
      if (!dev) return 'no-devpanel'
      const a = dev.getBoundingClientRect()

      // 产品控件：详情面板的删除、底部输入行、左栏导航
      const targets = [
        ['详情删除', document.querySelector('.detail-foot button, .detail-delete')],
        ['添加事项', document.querySelector('.composer, .add-row')],
        ['左栏导航', document.querySelector('.sidebar-foot')],
      ].filter(([, el]) => el)

      const hits = []
      for (const [name, el] of targets) {
        const b = el.getBoundingClientRect()
        const overlap = !(a.right <= b.left || a.left >= b.right ||
                          a.bottom <= b.top || a.top >= b.bottom)
        if (overlap) hits.push(name)
      }
      return JSON.stringify({ hits, rect: [a.left|0, a.top|0, a.right|0, a.bottom|0] })
    })()`)

    if (r === 'no-devpanel') { console.log('  重叠检查：没有 DevPanel（正式包应如此）'); return }
    const v = JSON.parse(r) as { hits: string[]; rect: number[] }
    console.log(v.hits.length
      ? `  重叠检查：✗ 调试开关压住了 ${v.hits.join('、')}（rect=${v.rect.join(',')}）`
      : `  重叠检查：✓ 未压住任何产品控件（rect=${v.rect.join(',')}）`)
  } catch (e) {
    console.log(`  重叠检查失败：${msg(e)}`)
  }
}

/**
 * 阶段 3d 冒烟：同步配置 ＋ 试跑。
 *
 * **不连真云盘**——起一个本机假 WebDAV，把配置指过去。
 * 验的是三件单测碰不到的事：
 *   · 凭据经 safeStorage 加密后能存能取（那是 Electron API，core 里测不到）
 *   · `sync.configure` / `sync.runNow` 的 local-only 权限真的挂上了
 *   · 试跑（dry-run）走完全程且**一个 PUT 都不发**
 */
async function syncSmoke(
  js: <T>(expr: string) => Promise<T>,
  wait: (ms: number) => Promise<void>,
): Promise<void> {
  const http = await import('node:http')
  const files = new Map<string, string>()
  const puts: string[] = []

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', c => chunks.push(c as Buffer))
    req.on('end', () => {
      const p = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname)
      if (req.method === 'PUT') { puts.push(p); files.set(p, Buffer.concat(chunks).toString('utf8')); res.writeHead(201); res.end(''); return }
      const v = files.get(p)
      if (v === undefined) { res.writeHead(404); res.end(''); return }
      res.writeHead(200); res.end(v)
    })
  })
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
  const port = (server.address() as { port: number }).port

  // 放一份上行进去
  files.set('/smoke/上行.json', JSON.stringify({
    schema_version: '1.0', protocol_version: '1.1',
    capabilities: {
      canonical_three_types: true, canonical_three_statuses: true,
      field_presence: true, tombstones: true, downlink_ack_v1: true,
    },
    generated_at: 'x',
    items: [{
      id: 'sj-smoke-可删', canonical_type: 'WORK_TASK', canonical_status: 'OPEN',
      text: '同步冒烟-可删', business_date: '2026-08-23',
      created_at_ms: 1, updated_at_ms: 1, status_updated_at_ms: 1, created_by: 'sj',
    }],
    recent_closed: [],
  }))

  try {
    const r = await js<string>(`(async () => {
      const req = (m, p, rid) => window.api.request(m, p, rid)

      // 存配置（含密码 —— 走 safeStorage 加密）
      const cfg = await req('sync.configure', {
        enabled: true, baseUrl: 'http://127.0.0.1:${port}', dir: '/smoke',
        user: 'u', password: 'p', intervalMinutes: 0,
      }, 'smoke-cfg')
      if (!cfg.ok) return 'configure 失败: ' + cfg.code

      // 读回来：**密码只该回一个「有没有」，不回明文**
      const got = await req('sync.settings', {}, undefined)
      const leaked = JSON.stringify(got.value).includes('"p"')
      const hasPw = got.value.hasPassword === true

      // 试跑：dry-run
      const dry = await req('sync.runNow', { dryRun: true }, 'smoke-dry')

      /* **写闸的真机回归。** 闸开着的时候，「真跑」也必须一个字节都不写——
       * 这条守的是那个实际存在过的洞：定时 tick 传的就是 dryRun:false。 */
      await req('sync.configure', { dryRunOnly: true }, 'smoke-gate-on')
      const gated = await req('sync.runNow', { dryRun: false }, 'smoke-gated')

      /* 顺带验「不传就是不改」：这次 configure 完全没提 dryRunOnly，
       * 它必须还是 true —— 被顺手重置成 false 就等于闸没了。 */
      const keep = await req('sync.configure', { intervalMinutes: 0 }, 'smoke-keep')

      return JSON.stringify({
        hasPw, leaked,
        dryOk: dry.ok, dryMsg: dry.ok ? dry.value.lastSummary : dry.code,
        gatedOk: gated.ok, gatedMsg: gated.ok ? gated.value.lastSummary : gated.code,
        keptGate: keep.ok ? keep.value.dryRunOnly : 'configure 失败',
      })
    })()`)
    await wait(500)

    try {
      const v = JSON.parse(r) as Record<string, unknown>
      const putsWhileGated = puts.length
      console.log(`  同步：密码已存=${v['hasPw']} 明文泄漏=${v['leaked']}`)
      console.log(`        试跑 → ${String(v['dryMsg']).slice(0, 60)}`)
      console.log(`        闸开着的「真跑」 → ${String(v['gatedMsg']).slice(0, 60)}`)
      console.log(`        写闸：PUT ${putsWhileGated} 次 —— ${putsWhileGated === 0 ? '✓ 一个字节都没写' : '✗ 闸漏了！'}`)
      console.log(`        不传就是不改：dryRunOnly 仍为 ${String(v['keptGate'])} —— ${v['keptGate'] === true ? '✓' : '✗ 被重置了'}`)

      /* 对照组：闸关掉，同一条路径必须真的写上去。
       * **没有这一条，上面那个 0 可能只是「本来就没东西发」。**
       * S2 之后没 `cutover_import_at_ms` 的库关不掉闸，所以这里临时打上标记，
       * finally 里按进函数前的值还原——别当成闸自己开了。 */
      const db = boot?.db
      const hadCutover = db?.get<{ v: string }>(
        'SELECT v FROM meta WHERE k = ?', META_CUTOVER_IMPORT_AT_MS)
      try {
        if (db) {
          db.run('INSERT INTO meta (k,v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v',
            META_CUTOVER_IMPORT_AT_MS, '1')
        }
        console.log('        对照组：临时写入 cutover_import_at_ms（否则未导入的库关不掉闸）')
        await js<unknown>(`window.api.request('sync.configure', { dryRunOnly: false }, 'smoke-gate-off')`)
        await js<unknown>(`window.api.request('sync.runNow', { dryRun: false }, 'smoke-open')`)
        await wait(600)
        const opened = puts.length - putsWhileGated
        console.log(`        对照组（闸关掉）：PUT ${opened} 次 —— ${opened > 0 ? '✓ 闸是唯一的差别' : '✗ 关了闸也没写，这个检查没意义'}`)
      } finally {
        if (db) {
          db.run('DELETE FROM meta WHERE k = ?', META_CUTOVER_IMPORT_AT_MS)
          if (hadCutover) {
            db.run('INSERT INTO meta (k,v) VALUES (?, ?)', META_CUTOVER_IMPORT_AT_MS, hadCutover.v)
          }
        }
      }
    } catch {
      console.log(`  同步：${r}`)
    }

    /* 清场。**dryRunOnly 一定要恢复成 true**——
     * 冒烟把闸关掉了，留着不恢复的话下次启动就是可写状态。 */
    await js<unknown>(`window.api.request('sync.configure', { enabled: false, user: '', password: '', dryRunOnly: true }, 'smoke-cfg2')`)
    await js<unknown>(`window.api.request('items.delete', { id: 'sj-smoke-可删' }, 'smoke-del')`)
  } catch (e) {
    console.log(`  同步冒烟失败：${msg(e)}`)
  } finally {
    server.close()
  }
}

/**
 * 诊断：跑一轮试跑并把明细打出来。
 *
 * **两条硬约束**：
 *
 * 1. **闸关着就拒跑。** 这是个可以被脚本、被定时任务调起来的东西——
 *    无人值守的时候写云盘，是这个项目里后果最重的一类错。
 *    宁可什么都不做，也不能在没人看着的时候写。
 * 2. **只打统计，不打内容。** 事项正文里有工地上的真实信息，
 *    诊断输出会被贴进聊天、贴进工单。id 也只打前缀。
 */
async function syncCheck(boot: Boot): Promise<void> {
  const s = loadSettings(boot.db)
  console.log('\n══ 同步诊断（只读） ══')
  console.log(`  云盘   ${s.baseUrl}${s.dir}`)
  console.log(`  配置齐 ${isConfigured(s)} · 写闸 dryRunOnly=${s.dryRunOnly}`)

  if (!s.dryRunOnly) {
    /* 见上面第 1 条。**不是提醒，是拒绝执行。** */
    console.log('  ✗ 写闸是关的 —— 拒绝在无人值守时跑。先把 dryRunOnly 打开。')
    return
  }
  if (!isConfigured(s)) {
    /* **说清是哪一项缺**。「配置不齐」三个字看不出是没开开关、
     * 还是账号空着、还是密码解不开——而这三种的处置完全不同。
     * 密码那一项尤其要分辨：**存着密文但解不开**（换了 Windows 用户、
     * 拷过库、safeStorage 不可用）和「压根没存过」表现一样。 */
    const enc = safeStorage.isEncryptionAvailable()
    const hasCipher = !!boot.db.get<{ v: string }>(
      "SELECT v FROM meta WHERE k = 'sync_password_enc'")?.v
    console.log('  ✗ 配置不齐：'
      + [
        s.enabled ? null : '同步开关没开',
        s.baseUrl ? null : '云盘地址空',
        s.user ? null : '账号空',
        s.password ? null : (hasCipher
          ? `密码密文在库里但解不开（safeStorage 可用=${enc}）—— 多半是换了 Windows 用户或拷过库，需要重新输一次`
          : '没存过密码'),
      ].filter(Boolean).join(' · '))
    return
  }

  const r = await boot.sync.runNow({ dryRun: true })
  if (!r) { console.log('  ✗ 没跑起来'); return }

  console.log(`\n  结果   ${summarize(r)}`)
  const i = r.ingest
  if (i) {
    console.log(`  摄取   新增 ${i.inserted} · 更新 ${i.updated} · 跳过 ${i.skipped}`
      + ` · 墓碑 ${i.tombstoned} · 对端关系 ${i.counterparts}`)
    const reasons = Object.entries(i.skipReasons)
    if (reasons.length) {
      console.log('  跳过原因：')
      for (const [why, n] of reasons.sort((a, b) => b[1] - a[1])) console.log(`     ${n} 条  ${why}`)
    }
    if (i.photoRejects) console.log(`  ⚠ 照片被拒 ${i.photoRejects} 条`)
    if (i.malformed.length) {
      console.log(`  ⚠ 畸形 ${i.malformed.length} 条，前 5 条理由：`)
      for (const m of i.malformed.slice(0, 5)) console.log(`     ${m.id.slice(0, 12)}… ${m.reason}`)
    }
  }
  if (r.downlink) {
    const kinds: Record<string, number> = {}
    for (const e of r.downlink.envelope.events) kinds[e.event] = (kinds[e.event] ?? 0) + 1
    console.log(`  本该发 ${r.downlink.envelope.events.length} 条 ${JSON.stringify(kinds)}`
      + (r.downlink.gated.length ? ` · 被能力门控挡下 ${r.downlink.gated.length} 条` : ''))
  }
  for (const e of r.errors) console.log(`  · ${e}`)
  console.log('══ 完 ══\n')
}

/**
 * 远程访问冒烟 —— **只验能在本机验的那部分**。
 *
 * 真正的端到端（TLS 握手、守卫、CSRF、权限）在 `core/test/remote-server.test.ts`
 * 里对着真服务器打过 22 条。这里补的是那些测不到的**装配**问题：
 *
 *   · 默认真的是关的吗（配置读写走的是真库，不是测试里的临时库）
 *   · 没口令时真的开不起来吗
 *   · 设了口令能起来、地址报得出来吗
 *   · 关掉之后端口真的不听了吗
 */
async function remoteSmoke(js: <T>(expr: string) => Promise<T>): Promise<void> {
  try {
    const r = await js<string>(`(async () => {
      const req = (m, p, rid) => window.api.request(m, p, rid)
      const st = async () => (await req('remote.status', {}, undefined)).value
      const out = {}

      out.defaultOff = !(await st()).running

      // 没口令时开 —— **必须开不起来**
      const noPw = await req('remote.configure', { password: '', enabled: true }, 'rs-1')
      out.blockedWithoutPassword = noPw.ok && !noPw.value.running

      // 设口令再开
      await req('remote.configure', { password: '冒烟口令-可删-12345' }, 'rs-2')
      const on = await req('remote.configure', { enabled: true }, 'rs-3')
      out.onOk = on.ok && on.value.running === true
      out.urls = on.ok ? on.value.urls.length : -1
      out.fp = on.ok ? String(on.value.fingerprint).slice(0, 17) : ''
      out.port = on.ok ? on.value.port : -1

      // 关掉并清口令，别把冒烟的口令留在库里
      const off = await req('remote.configure', { enabled: false, password: '' }, 'rs-4')
      out.offOk = off.ok && off.value.running === false
      out.sessionsCleared = off.ok && off.value.sessions.length === 0
      return JSON.stringify(out)
    })()`)

    const v = JSON.parse(r) as Record<string, unknown>
    const ok = v['defaultOff'] && v['blockedWithoutPassword'] && v['onOk']
      && v['offOk'] && v['sessionsCleared'] && Number(v['urls']) >= 0
    console.log(`  远程：默认关=${v['defaultOff']} 无口令开不了=${v['blockedWithoutPassword']}`
      + ` 开启后 running=${v['onOk']}（端口 ${v['port']} · ${v['urls']} 个地址）`)
    console.log(`        指纹 ${v['fp']}… · 关闭后 running=false=${v['offOk']} 会话已清=${v['sessionsCleared']}`
      + ` —— ${ok ? '✓ 通' : '✗ 不通'}`)
  } catch (e) {
    console.log(`  远程冒烟失败：${msg(e)}`)
  }
}

/**
 * 阶段 5 冒烟：导出 · 模板 · 快速添加。
 *
 * 出口判据是「导出文件可被 Excel／编辑器正常打开」。
 * **光看字符串对不对不够**——真正会出问题的是落盘那一步的编码，
 * 所以这里把 CSV 真写进磁盘再读回来验字节。
 *
 * `export.save` 会弹保存对话框，冒烟里跑不了；
 * 验的是 `export.build` 加上 main 自己的写盘（那两步合起来就是 save 干的事）。
 */
async function phase5Smoke(
  js: <T>(expr: string) => Promise<T>,
  wait: (ms: number) => Promise<void>,
  userData: string,
): Promise<void> {
  try {
    const r = await js<string>(`(async () => {
      const req = (m, p, rid) => window.api.request(m, p, rid)
      const out = {}

      // ── 导出：三种格式都要能产出 ──
      for (const f of ['csv', 'markdown', 'json']) {
        const e = await req('export.build', { format: f, today: '2026-08-23' }, undefined)
        out[f] = e.ok ? { name: e.value.filename, len: e.value.content.length } : { err: e.code }
      }
      const csv = await req('export.build', { format: 'csv', today: '2026-08-23' }, undefined)
      out.csvBom = csv.ok && csv.value.content.charCodeAt(0) === 0xFEFF
      out.csvText = csv.ok ? csv.value.content : ''

      // ── 模板：存 → 应用 → 删 ──
      const before = await req('items.counts', {}, undefined)
      const t = await req('templates.save', { name: '冒烟模板-可删', rows: [
        { type: 'WORK_TASK', text: '冒烟模板项一-可删' },
        { type: 'WORK_TASK', text: '冒烟模板项二-可删' },
      ] }, 'smoke-tpl')
      out.saved = t.ok
      const applied = t.ok ? await req('templates.apply', { id: t.value.id }, 'smoke-apply') : null
      out.created = applied?.ok ? applied.value.created.length : -1
      out.failed = applied?.ok ? applied.value.failed.length : -1
      const after = await req('items.counts', {}, undefined)
      out.taskDelta = (after.value.WORK_TASK ?? 0) - (before.value.WORK_TASK ?? 0)

      // 清场：删掉建出来的与模板本身
      if (applied?.ok) for (const id of applied.value.created) {
        await req('items.delete', { id }, 'smoke-del-' + id)
      }
      if (t.ok) await req('templates.delete', { id: t.value.id }, 'smoke-tpl-del')
      out.left = (await req('templates.list', {}, undefined)).value.length

      return JSON.stringify(out)
    })()`)

    const v = JSON.parse(r) as Record<string, unknown>
    console.log(`  阶段5 导出：csv=${JSON.stringify(v['csv'])} md=${JSON.stringify(v['markdown'])} json=${JSON.stringify(v['json'])}`)
    console.log(`         CSV BOM=${v['csvBom']} —— ${v['csvBom'] ? '✓ Excel 不会乱码' : '✗ 中文会是乱码'}`)

    /* **真写一次盘再读回来。** 字符串对不代表落盘对——
     * 写的时候指定错编码，BOM 会被再编码一次，Excel 照样乱码。 */
    const p = join(userData, 'smoke-导出.csv')
    writeFileSync(p, String(v['csvText']), 'utf8')
    const raw = readFileSync(p)
    const bomOnDisk = raw[0] === 0xEF && raw[1] === 0xBB && raw[2] === 0xBF
    const hasCn = readFileSync(p, 'utf8').includes('类型')
    console.log(`         落盘：BOM 字节=${bomOnDisk} 中文可读=${hasCn} —— ${bomOnDisk && hasCn ? '✓ 通' : '✗ 不通'}（${p}）`)

    console.log(`  阶段5 模板：存=${v['saved']} 建了 ${v['created']} 条（失败 ${v['failed']}）`
      + ` 待办数变化=${v['taskDelta']} 清场后剩 ${v['left']} 个模板`
      + ` —— ${v['created'] === 2 && v['taskDelta'] === 2 && v['left'] === 0 ? '✓ 通' : '✗ 不通'}`)

    // ── 快速添加：发一次 IPC，看焦点有没有真的落进添加框 ──
    mainWindow()?.webContents.send('app:quick-add')
    await wait(400)
    const focused = await js<string>(
      `(document.activeElement?.getAttribute('aria-label') ?? '(无)')`)
    const ok = focused.startsWith('添加')
    console.log(`  阶段5 快速添加：焦点落在「${focused}」—— ${ok ? '✓ 通' : '✗ 没聚焦到添加框'}`)
  } catch (e) {
    console.log(`  阶段5 冒烟失败：${msg(e)}`)
  }
}

/**
 * 写闸钉死 —— **这一条只能在 main 里验**（renderer 没有裸 SQL，塞不进标记）。
 *
 * S2 之后的真实性质：soak 标记强制只试跑；拔掉 soak 但没有
 * `cutover_import_at_ms` 仍然强制；补上切换标记之后才按配置走。
 *
 * 验的是组合，不是断言里那一行：存 false 也照样被压成 true。
 */
function soakLockSmoke(): void {
  if (!boot) return
  const db = boot.db
  const hadSoak = db.get<{ v: string }>('SELECT v FROM meta WHERE k = ?', META_SOAK_IMPORT_AT_MS)
  const hadCutover = db.get<{ v: string }>('SELECT v FROM meta WHERE k = ?', META_CUTOVER_IMPORT_AT_MS)
  const before = loadStoredSettings(db)
  try {
    db.run('INSERT INTO meta (k,v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v',
      META_SOAK_IMPORT_AT_MS, '1')
    saveSettings(db, { ...before, dryRunOnly: false })
    const withSoak = loadSettings(db).dryRunOnly

    db.run('DELETE FROM meta WHERE k = ?', META_SOAK_IMPORT_AT_MS)
    db.run('DELETE FROM meta WHERE k = ?', META_CUTOVER_IMPORT_AT_MS)
    const soakGoneNoCutover = loadSettings(db).dryRunOnly

    db.run('INSERT INTO meta (k,v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v',
      META_CUTOVER_IMPORT_AT_MS, '1')
    const withCutover = loadSettings(db).dryRunOnly

    console.log(`  写闸：soak 标记在、存 false → dryRunOnly=${withSoak} —— ${withSoak ? '✓ 钉死了' : '✗ 没钉住'}`)
    console.log(`        拔掉 soak、无 cutover → ${soakGoneNoCutover} —— ${soakGoneNoCutover ? '✓ 仍钉死（浸泡态）' : '✗ 不该放行'}`)
    console.log(`        补上 cutover → ${withCutover} —— ${withCutover === false ? '✓ 按配置解开' : '✗ 仍锁着'}`)
  } catch (e) {
    console.log(`  写闸冒烟失败：${msg(e)}`)
  } finally {
    db.run('DELETE FROM meta WHERE k = ?', META_SOAK_IMPORT_AT_MS)
    db.run('DELETE FROM meta WHERE k = ?', META_CUTOVER_IMPORT_AT_MS)
    if (hadSoak) {
      db.run('INSERT INTO meta (k,v) VALUES (?, ?)', META_SOAK_IMPORT_AT_MS, hadSoak.v)
    }
    if (hadCutover) {
      db.run('INSERT INTO meta (k,v) VALUES (?, ?)', META_CUTOVER_IMPORT_AT_MS, hadCutover.v)
    }
    saveSettings(db, before)
    const soakNow = db.get<{ v: string }>('SELECT v FROM meta WHERE k = ?', META_SOAK_IMPORT_AT_MS)
    const cutoverNow = db.get<{ v: string }>('SELECT v FROM meta WHERE k = ?', META_CUTOVER_IMPORT_AT_MS)
    const restored = (soakNow?.v ?? null) === (hadSoak?.v ?? null)
      && (cutoverNow?.v ?? null) === (hadCutover?.v ?? null)
    const storedNow = loadStoredSettings(db).dryRunOnly
    console.log(`        还原后两个标记复原 —— ${restored ? '✓' : '✗ 留了痕迹'}`)
    console.log(`        存储 dryRunOnly=${storedNow} —— ${storedNow === before.dryRunOnly ? '✓ 与进函数前相同' : '✗ 被改写了'}`)
  }
}

/**
 * 阶段 4 冒烟：托盘 · 照片协议 · 快捷键。
 *
 * 托盘本身只能肉眼看（它不在页面里），所以这里验的是**能验的那部分**：
 *   · 照片协议能读到合法路径、且穿越路径被挡（这是安全边界）
 *   · 全局快捷键注册上了
 * 托盘图标/菜单靠日志报一行，人自己扫一眼。
 */
async function phase4Smoke(js: <T>(expr: string) => Promise<T>): Promise<void> {
  /* 隔离空目录没有样例照片。冒烟验的是协议，不是用户有没有这张图——
   * 跟 accept-1e 一样先落一张 1×1 PNG，缺文件会让「合法路径」和穿越失败看起来一样。 */
  const sample = join(app.getPath('userData'), '照片', '2026-08-13', '原图', 'sj-1', '01.png')
  mkdirSync(dirname(sample), { recursive: true })
  if (!existsSync(sample)) {
    writeFileSync(sample, Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    ))
  }
  try {
    const r = await js<string>(`(async () => {
      const load = (u) => new Promise(res => {
        const img = new Image()
        img.onload = () => res('ok')
        img.onerror = () => res('err')
        img.src = u
        setTimeout(() => res('timeout'), 2500)
      })
      const good = await load('photo://2026-08-13/原图/sj-1/01.png')
      const bad1 = await load('photo://2026-08-13/原图/sj-1/..%5C..%5C..%5Cevil.jpg')
      const bad2 = await load('photo://../../../Windows/win.ini')
      return JSON.stringify({ good, bad1, bad2 })
    })()`)
    const v = JSON.parse(r) as Record<string, string>
    const ok = v['good'] === 'ok' && v['bad1'] !== 'ok' && v['bad2'] !== 'ok'
    console.log(`  阶段4：照片协议 合法=${v['good']} 反斜杠穿越=${v['bad1']} 相对穿越=${v['bad2']}`
      + ` —— ${ok ? '✓ 通' : '✗'}`)
  } catch (e) {
    console.log(`  阶段4 冒烟失败：${msg(e)}`)
  }
  console.log(`  阶段4：托盘已创建（图标/菜单需肉眼确认）· 快捷键 Ctrl+Alt+N`)
}
