/* Electron 主进程 —— 只做壳，不放业务
 *
 * 阶段 1c：接上真数据库 ＋ IPC ＋ 变更广播。
 * 业务逻辑一律在 core/，这里不许出现「怎么算一条事项」之类的东西。
 * （`build/check-boundaries.mjs` 会拦住 main 直接碰 node:sqlite。）
 */

import { scheduleStartupWork } from './startup-work.ts'
import { diagnosticStartup, needsVersionCheck, recordCheckedVersion } from './startup-check-policy.ts'
import { startupTiming } from './startup-timing.ts'
import { closeMainDatabase } from './close-main-db.ts'
import { packagedSelfCheckBenchmark } from './perf-bench-mode.ts'
import { app, Menu, BrowserWindow, clipboard, dialog, globalShortcut, nativeImage, powerMonitor, screen, shell } from 'electron'
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { extname, join } from 'node:path'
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
import { UiStateStore, defaultUiState, planWindow, parsePrefsPatch } from './ui-state.ts'
import { installWindowReveal, persistWindowBounds } from './window-restore.ts'
import { focusItem, startReminders } from './reminder-scheduler.ts'
import type { ReminderService } from './reminder-service.ts'
import { startWidget } from './widget-window.ts'
import type { WidgetService } from './widget-service.ts'
import { bindMainRaise, focusItemWhenReady, handleActivate, handleOpenUnanswered, handleQuickAdd, showMainWindow } from './main-raise.ts'
import { loadReminderSettings, saveReminderSettings, unansweredIds, clearUnanswered, snoozeLabel } from '@core/reminders.ts'
import { SyncScheduler } from './sync-scheduler.ts'
import { createWebdavClient, davFor } from '@core/sync/webdav.ts'
import { cleanProbeTraces } from '@core/sync/probe-cleanup.ts'
import { AppTray, autostart, hookSettingChange, hookTimeChange, startedHidden } from './tray.ts'
import { DayClock, detectSystemZone, resolveBusinessZone, type DayChange } from './day-clock.ts'
import { handleMainClose } from './main-close.ts'
import { RemoteServer } from '@core/remote/server.ts'
import { AgentAccess } from './agent-access.ts'
import { agentThumbnail } from './agent-photo.ts'
import { makeMcpConfig } from './agent-config.ts'
import { canEnable, loadRemote, saveRemote, setRemotePassword } from '@core/remote/settings.ts'
import { installPhotoProtocol, registerPhotoScheme } from './photo-protocol.ts'
import { writeGateLock } from '@core/sync/write-gate.ts'
import { assertProtocolSwitchAllowed, hasPasswordCipher, isConfigured, loadSettings, saveSettings, toView, type SyncSettings } from './sync-settings.ts'
import { clearRetiredAiSettings } from '@core/service/retired-ai.ts'
import { APP_USER_MODEL_ID, configureUserData } from './user-data.ts'
import { describeOpenFailure, type StartupMigrationView } from './startup-failure.ts'
import { canUpgradeDatabase } from './db-upgrade.ts'
import { createBundledDatabaseUpgrade } from './bundled-db-upgrade.ts'
import { readStartupDatabaseUpgradeBlock } from './db-upgrade-block.ts'
import { createUpgradeExitGuard, upgradeAwareRelaunch } from './db-upgrade-exit-guard.ts'
import { installUpgradeCloseGuard, openWithUpgradeBlock, wireDatabaseUpgrade } from './db-upgrade-wiring.ts'
import { createProjectServices } from './project-wiring.ts'
import { createNoteServices } from './note-wiring.ts'
import type { ExtraWiringDeps } from './extra-wiring.ts'
import type { DatabaseUpgradeBlock } from '../../core/src/db-upgrade-result.ts'
// 环境变量触发的冒烟 / 巡览 / 同步诊断（SHOT、SELFTEST、TOUR、SYNCCHECK）；随包保留，供 accept-1e 跑打包产物。
import { syncCheck, uiSmoke, uiTour } from './smoke/index.ts'
// 无窗口打包验证可调用同一入口；IPC 从不接受数据库路径。
export { createBundledDatabaseUpgrade } from './bundled-db-upgrade.ts'
export { readStartupDatabaseUpgradeBlock } from './db-upgrade-block.ts'
export { wireDatabaseUpgrade, installUpgradeCloseGuard } from './db-upgrade-wiring.ts'
export { createUpgradeExitGuard } from './db-upgrade-exit-guard.ts'
// 启动时「拒开 → 能不能备份并升级」这串判断也导出，构建后核对直接取实际 bundle 里的这几个函数（1.5.1）。
export { openAppDb, describeOpenFailure, canUpgradeDatabase }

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

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  startupTiming.setFile(join(app.getPath('userData'), 'startup-timing.json'))
  app.on('second-instance', () => { showMainWindow() })
  main()
}

function main(): void {
  let stopStartupWork: (() => void) | undefined
  let drainIpc: (() => Promise<void>) | undefined
  let startupCheck: Promise<void> | undefined
  let opening: Promise<BootResult> | undefined
  let draining = false, drained = false
  const checkStartup = (win: BrowserWindow, result: BootResult): Promise<void> => {
    if (quitting) return Promise.resolve()
    startupCheck = runStartupCheck(win, result)
    return startupCheck
  }
  bindMainRaise({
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
    if (quitting) return
    startupTiming.mark('main.app-ready')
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
      if (result.ok) { boot = result.boot; await syncCheck(result.boot) }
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
    // 先固定业务时区，再开库和窗口，升级旧偏好也默认北京。
    process.env['TZ'] = uiState.state.prefs.dateTimezone === 'local'
      ? await resolveBusinessZone('local')
      : 'Asia/Shanghai'
    dayClock.start()
    dayClock.onChange(e => { onDayChange(e) })
    startupTiming.mark('main.ui-prefs-read')

    let bootResult: BootResult
    let resolveStartup!: () => void
    const ready = new Promise<void>(resolve => { resolveStartup = resolve })
    let backgroundStarted = false
    let resolveServices!: () => void
    const servicesReady = new Promise<void>(resolve => { resolveServices = resolve })
    const dbPath = join(app.getPath('userData'), 'data.db')
    let sessionBlock: DatabaseUpgradeBlock | undefined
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

    drainIpc = installIpc({
        ready,
        waitForServices: method => !backgroundStarted && /^(widget\.|reminders\.(?!unanswered)|remote\.|sync\.configure)/.test(method)
          ? servicesReady : undefined,
        get rpc() { return boot?.rpc ?? null },
        recordStartupTiming: batch => {
          startupTiming.mergeRenderer(batch)
          if (batch.marks.some(m => /renderer\.(first-content|empty-content|startup-failure)-painted$/.test(m.name))) work.painted()
        },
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
          save: async (patch) => {
            if (!uiState) return { prefs: {}, warning: null }
            const before = uiState.state.prefs.dateTimezone ?? 'beijing'
            const clean = parsePrefsPatch(patch)
            const changed = clean.dateTimezone !== undefined && clean.dateTimezone !== before
            const zone = changed ? await resolveBusinessZone(clean.dateTimezone) : undefined
            const prefs = uiState.savePrefs(clean)
            if (changed) await dayClock.refreshZone('setting', zone)
            return prefs
          },
        },
        devUrl: DEV_URL,
        windows: () => BrowserWindow.getAllWindows(),
        focusItem: (id: string) => {
          focusItemWhenReady(mainWindow(), id, focusItem)
        },
        /* 桌面组件「打开主窗口」复用主窗唤起入口。 */
        showMainWindow: () => { showMainWindow() },
      })

    const startBackground = (): void => {
      if (!boot || quitting || win.isDestroyed()) return
      startupTiming.mark('main.background-start')
      void remote?.sync().then(() => startupTiming.mark('main.remote-started'))
      void agentAccess?.sync()
      /* 换日时钟（1.4.5）：本机零点、系统时区变化（WM_TIMECHANGE，钩在主窗口上）、resume 时发事件，
       * 托盘与提醒调度各自订阅；这里再广播一次 app:changed，让各窗口重拉、重算「今天」。 */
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
      startupTiming.mark('main.reminders-started')

      /* 同步调度（阶段 3d）。配置没齐就只是待命——
       * 不报错也不重试，省得每 2 分钟弹一次「连不上」。 */
      boot.sync.start()
      startAutomaticBackupScheduler(boot.backup)
      startupTiming.mark('main.sync-started')

      /* 托盘（阶段 4）。同步状态一变就刷图标与菜单。 */
      tray = new AppTray({
        db: boot.db,
        getWindow: () => mainWindow(),
        showWindow: () => { showMainWindow() },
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
      startupTiming.mark('main.tray-started')
      boot.sync.onStatus = (st) => tray?.updateSync(st)
      tray.updateRemote(remote?.status ?? null)

      /* 全局快捷键：快速添加。
       * 选 Ctrl+Alt+N 而不是 Ctrl+Shift+N —— 后者是浏览器的无痕窗口，冲突面大。
       * **注册失败不算错**：被别的软件占了是常事，不该让启动失败。 */
      if (!globalShortcut.register('CommandOrControl+Alt+N', () => {
        handleQuickAdd(() => { mainWindow()?.webContents.send('app:quick-add') })
      })) {
        console.warn('  全局快捷键 Ctrl+Alt+N 注册失败（可能被别的软件占用）')
      }

      /* 全局快速添加快捷键注册完成。 */
      startupTiming.mark('main.shortcuts-started')

      /* 桌面组件（P4）：挑/注册快捷键，上次开着就自己回来（showInactive 不抢焦点）。
       * 小窗**不碰主窗口**：打开条目走 ipc.ts 的 widget:open-item → openItem。 */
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
      startupTiming.mark('main.widget-started', { restored: widgetSvc.isOpen() })
      backgroundStarted = true
      resolveServices()
      startupTiming.mark('main.background-end')
      console.log(`  同步：${isConfigured(s) ? `已配置（每 ${s.intervalMinutes} 分钟）` : '未配置，待命'}`)
    }

    const diagnostic = diagnosticStartup(process.env)
    const work = scheduleStartupWork({
      background: startBackground,
      idle: () => !upgradeExitGuard.isRunning() && !boot?.sync.status.running && powerMonitor.getSystemIdleTime() >= 1,
      check: () => {
        if (!quitting && !diagnostic && !win.isDestroyed() && needsVersionCheck(app.getPath('userData'), app.getVersion())) {
          void checkStartup(win, bootResult).catch(error => console.error('延后自检失败', error))
        }
      },
    })
    stopStartupWork = () => { work.dispose(); resolveServices() }
    // IPC handlers are registered before opening/repairing the database yields.
    bootResult = await (opening = openDatabase())
    boot = bootResult.ok ? bootResult.boot : null
    sessionBlock = bootResult.ok ? undefined : bootResult.failure.upgradeBlocked
    if (quitting) { resolveStartup(); return }
    if (boot) installPhotoProtocol(join(app.getPath('userData'), '照片'), boot.photoCache)
    writeStartupSummary(bootResult)
    resolveStartup()
    if (!boot) resolveServices()
    work.ready(bootResult.ok)
    if (diagnostic) {
      await once(win)
      await checkStartup(win, bootResult)
    }
  })

  /* 点关闭默认收进托盘；closeAction=quit 与托盘菜单共用正常 app.quit()。
   * `quitting` 这个标志是必须的——不设的话托盘点「退出」时
   * close 事件又会把窗口藏起来，应用永远退不掉。 */
  app.on('before-quit', event => {
    if (upgradeExitGuard.intercept(event)) { quitting = false; return }
    quitting = true
    if (drained) return
    event.preventDefault()
    if (draining) return
    draining = true
    const ipcDrained = drainIpc?.() // 同步封住新请求，再等待已有请求完成。
    // Stop producers before awaiting I/O, while windows are still alive for an in-flight self-check.
    stopStartupWork?.()
    reminderSvc?.stop()
    boot?.sync.stop()
    dayClock.stop()
    stopAutomaticBackupScheduler?.()
    widgetSvc?.dispose()
    widgetSvc = null
    globalShortcut.unregisterAll()
    tray?.destroy()
    tray = null
    // 立即收窗，I/O 收尾在后台进行；不让退出看起来卡在屏幕上。
    for (const window of BrowserWindow.getAllWindows()) if (!window.isDestroyed()) window.hide()
    // 先取消网络，再等待 IPC/HTTP；它们本身可能正在等待照片或同步。
    const syncDrained = boot?.sync.shutdown()
    const photosDrained = boot?.photoCache.shutdown()
    void (async () => {
      // Opening may still be awaiting the one-time repair backup when quit is requested.
      await opening
      // 开库在 before-quit 之后才完成时，也要停止刚创建的服务。
      const lateSyncDrained = syncDrained ?? boot?.sync.shutdown()
      const latePhotosDrained = photosDrained ?? boot?.photoCache.shutdown()
      try { await startupCheck } catch (error) { console.error('退出时自检收尾失败', error) }
      await ipcDrained
      // 等配置类 IPC 结束后再最终停远程，避免在途 configure 重新启动监听。
      try { await remote?.stop() } catch (error) { console.error('退出时远程服务收尾失败', error) }
      try { await agentAccess?.stop() } catch { console.error('退出时 AI 工具接入收尾失败') }
      await lateSyncDrained
      await boot?.backup.settle()
      await latePhotosDrained
      // 服务已失效、在途写入已落盘，再触发辅助窗 closed；最后才关闭主库。
      // 主窗保留正常 close 路径，最后的位置写入独立 JSON，不依赖数据库。
      const primaryWindow = mainWindow()
      for (const window of BrowserWindow.getAllWindows()) if (window !== primaryWindow && !window.isDestroyed()) window.destroy()
      if (boot) {
        const db = boot.db
        boot = null // 迟到的窗口/托盘回调不能再取得已关闭句柄。
        closeMainDatabase(db)
      }
      if (!await startupTiming.close()) console.warn('退出时启动计时写入失败')
      drained = true
      app.quit()
    })()
  })

  app.on('window-all-closed', () => {
    // 有托盘就不退；托盘没建起来才按常规退出，否则会变成看不见的幽灵进程
    if (!tray) app.quit()
  })

  app.on('will-quit', () => {
    /* 退出路径上 close 不一定都走到（比如 SYNCCHECK 直接 quit）。
     * 这里兜底强写一次——防抖挂着的最后一版不能丢。 */
    uiState?.flush()
  })

  app.on('activate', () => {
    if (quitting) return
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
let agentAccess: AgentAccess | null = null
/** 提醒卡片服务（批次 6）。库开不出来时是 null，门面那时只回兜底值。 */
let reminderSvc: ReminderService | null = null
/** 桌面组件服务（P4）。库开不出来时是 null——组件不出现、托盘项不可用。 */
let widgetSvc: WidgetService | null = null
/** ui-state.json 的唯一写者。建窗口前就存在，所以 createWindow 可以直接读。 */
let uiState: UiStateStore | null = null
/** 真的要退出了吗。不设这个的话托盘的「退出」会被 close 事件拦回去。 */
let quitting = false
/** 换日时钟：先选定业务时区再建窗口，WM_TIMECHANGE 按所选模式重新探测。 */
async function selectedBusinessZone(): Promise<string | null> {
  return uiState?.state.prefs.dateTimezone === 'local' ? detectSystemZone() : 'Asia/Shanghai'
}
const dayClock = new DayClock({ detectZone: selectedBusinessZone })

/** 换日事件收口：先广播选定时区，再让各窗口刷新业务日期。 */
function onDayChange(e: DayChange): void {
  console.log(`  换日：${e.reason} ${e.previousDay} → ${e.today}（${e.previousZone} → ${e.zone}）`)
  // 先更新各 preload 的时区，再通知界面重算；不依赖 Chromium 自动跟随系统。
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) w.webContents.send('app:business-zone', e.zone)
  }
  if (boot) notifyChange(boot.bump())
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
 *  提醒与桌面组件复用主窗口，弹出和点开事项的行为不改。 */
function presentMainWindow(): void {
  if (quitting) return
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
 * 所有写入来源——主窗 / 组件 / 远程浏览器的 RPC 写、同步下行摄取、
 * 提醒账本——都汇进这一个函数，托盘「今天 / 已逾期」计数挂同一处做合并重查，
 * 不在每个 RPC 方法里各补一遍。
 * （远程浏览器的 SSE 广播只在 RPC 写这一路有，保持现状，见 rpc 的 onChange。） */
function notifyChange(revision: number): void {
  agentAccess?.changed()
  broadcastChange(BrowserWindow.getAllWindows(), revision)
  tray?.scheduleCountsRefresh()
}

async function openDatabase(): Promise<BootResult> {
  startupTiming.mark('main.openDatabase-start')
  const dbPath = join(app.getPath('userData'), 'data.db')
  // immutable 探针先排除本版/新库；旧库才核对原文件字节，不能先开 WAL 改变哈希。
  startupTiming.mark('main.upgrade-block-start')
  const upgradeBlocked = readStartupDatabaseUpgradeBlock(dbPath)
  startupTiming.mark('main.upgrade-block-end')
  try {
    startupTiming.mark('main.openAppDb-start')
    const { db, fresh } = openWithUpgradeBlock(upgradeBlocked, () => openAppDb(dbPath))
    clearRetiredAiSettings(db)
    startupTiming.mark('main.openAppDb-end')
    startupTiming.mark('main.services-start')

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
    startupTiming.mark('main.repairSharedStamps-start')
    try {
      const stampRepair = await repairSharedStamps({ db, nowMs: clock.nowMs, backup: () => backup.run('manual') })
      if (stampRepair.outcome === 'backup_failed') console.error('历史共享戳修复未执行：', stampRepair.error)
    } catch (error) {
      // 修复事务自己回滚且不落标记；启动继续，下次启动可以重试。
      console.error('历史共享戳修复失败，下次启动重试：', error)
    }
    startupTiming.mark('main.repairSharedStamps-end')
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

    /* 1.7 工程与笔记：UI RPC 与本机 AI 接口共用同一组服务。 */
    const extraDeps: ExtraWiringDeps = {
      db, clock, userDataDir: app.getPath('userData'),
      newId: prefix => `${prefix}_${Date.now().toString(36)}${(n++).toString(36)}${randomUUID().slice(0, 8)}`,
      openPath: path => openPath(path),
      notifyChanged: () => notifyChange(++svcRevisionBump),
    }
    const projectExtras = createProjectServices(extraDeps), noteExtras = createNoteServices({ ...extraDeps, items: svc })
    const extras = [projectExtras, noteExtras]
    agentAccess = new AgentAccess({ db, items: svc, clock, stateDir: app.getPath('userData'),
      projects: projectExtras.services.projects, notes: noteExtras.services.notes, noteTemplates: noteExtras.services.noteTemplates,
      noteSplit: noteExtras.services.noteSplit, noteLinks: noteExtras.services.noteLinks,
      openFolder: path => openPath(path),
      photoCache, thumbnail: (path, edge) => agentThumbnail(photoDir, path, edge, bytes => nativeImage.createFromBuffer(bytes)),
      connectionConfig: () => makeMcpConfig({ packaged: app.isPackaged, execPath: process.execPath,
        resourcesPath: process.resourcesPath, appPath: app.getAppPath() }),
      uiState: uiState!, onChange: () => notifyChange(extras.reduce((sum, e) => sum + e.revision(), svc.revision)),
      // 接口状态不修改业务数据；独立推送本机窗口，不能触发自身 SSE 或访问日志循环。
      onStatus: () => broadcastChange(BrowserWindow.getAllWindows(), svc.revision),
    })

    const rpc = new Rpc({
      ...Object.assign({}, ...extras.map(e => e.services)),
      changeRevision: () => extras.reduce((sum, e) => sum + e.revision(), svc.revision),
      agentAccess,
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
        check: () => ({ ...checkDataFile(dbPath, { templateRoot: join(app.getPath('userData'), '模板') }), stampDiagnostics: diagnoseSharedStamps(db) }),
        exportPackage: () => saveDataPackage({
          defaultName: `闪记-完整数据包-${clock.today()}.zip`,
          exportPackage: target => exportDataPackage({
            db,
            photoRoot: photoDir,
            /* 数据字典随安装包走 extraResources（electron-builder.yml）；
             * 开发态直接从仓库 docs/ 取。 */
            dictionaryPath: app.isPackaged
              ? join(process.resourcesPath, '数据字典-v6.md')
              : join(__dirname, '..', '..', 'docs', 'data', '数据字典-v6.md'),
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
      /* 远程浏览器走 SSE 拿同一条广播。**同一份 revision**——
       * 本机窗口和远程页面看到的失效信号必须是一个，
       * 否则两边刷新时机不同，用户会看到「另一台机器上还是旧的」。 */
      try { notifyChange(revision) }
      finally { remote?.broadcast(revision) }
    })

    for (const extra of extras) extra.start?.()
    startupTiming.mark('main.services-end')

    startupTiming.mark('main.openDatabase-end', { ok: true })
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
    startupTiming.mark('main.openDatabase-end', { ok: false })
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
const WINDOW_BG = '#ffffff'
/** 标题栏带底色与系统按钮符号色：与 tokens.css 的 --bg / --ink2 对应 */
const TITLEBAR_COLOR = { color: WINDOW_BG, symbolColor: '#52525b' } as const
const TITLEBAR_H = 48   // = tokens.css --tb-h（1.4.4 B3：40 → 48）

function titleBarOverlay(): Electron.TitleBarOverlayOptions {
  /* opt S4：系统按钮区比标题栏带矮 1px，让出带底那条 1px 分隔线。
   * 原因：Electron #52208（PR #52242 未合并）——自定义高度在 150% / 175% 缩放下，系统按钮区会比设定值高 1 个物理像素，
   * 设成 40 就会把右上角那段分隔线盖掉；设成 39 即使多 1 物理像素也还在分隔线上方。 */
  return { ...TITLEBAR_COLOR, height: TITLEBAR_H - 1 }
}

function createWindow(): BrowserWindow {
  startupTiming.mark('main.createWindow-call')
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
      additionalArguments: [`--business-zone=${Intl.DateTimeFormat().resolvedOptions().timeZone}`],
      /* 三条安全设置写死，不许在任何窗口上放宽（`01-架构` §3.2） */
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      v8CacheOptions: 'bypassHeatCheck',
    },
  })

  /* 开机自启拉起来的那次不弹窗口，直接待在托盘里。
   * 最大化要在首次可见之前补——细节与「为什么 ready-to-show 不够」
   * 写在 window-restore.ts（R9），那里把顺序做成了可测的调用链。 */
  win.once('ready-to-show', () => startupTiming.mark('main.ready-to-show'))
  win.once('show', () => startupTiming.mark('main.show'))
  win.webContents.once('did-finish-load', () => startupTiming.mark('main.did-finish-load'))
  const reveal = installWindowReveal(win, { maximized: bounds.maximized, startedHidden: () => quitting || startedHidden() })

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
      // 库已就绪时可以先隐藏，托盘由首屏后调度或1.5秒兜底建立。
      canHideToTray: Boolean(boot), hide: () => win.hide(), quit: requestQuit,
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

  startupTiming.mark('main.loadFile-issued')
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
function writeStartupSummary(result: BootResult): void {
  startupTiming.mark('main.startup-summary-start')
  const report = {
    at: new Date().toISOString(), mode: 'lightweight', ok: result.ok,
    env: { version: app.getVersion(), electron: process.versions['electron'], node: process.versions.node,
      chrome: process.versions['chrome'], v8: process.versions.v8, platform: `${process.platform} ${process.arch}`,
      packaged: String(app.isPackaged), userData: app.getPath('userData'), exec: process.execPath },
    checks: [{ name: '应用库已打开', ok: result.ok, detail: result.ok ? result.boot.dbPath : result.failure.summary }],
    ...(result.ok ? {} : { startupFailure: result.failure }),
  }
  try {
    mkdirSync(app.getPath('userData'), { recursive: true })
    writeFileSync(join(app.getPath('userData'), 'startup-check.json'), JSON.stringify(report, null, 2), 'utf8')
  } catch (error) { console.error('启动摘要写入失败', error) }
  startupTiming.mark('main.startup-summary-end')
}

async function runStartupCheck(win: BrowserWindow, bootResult: BootResult): Promise<void> {
  startupTiming.mark('main.selfcheck-start')
  const bootInfo = bootResult.ok ? bootResult.boot : null
  const userData = app.getPath('userData')
  let selfcheckStep = 0

  const report: SelfCheckReport = runSelfCheck(userData, {
    electron: process.versions['electron'] ?? '?',
    node: process.versions.node,
    chrome: process.versions['chrome'] ?? '?',
    v8: process.versions.v8,
    platform: `${process.platform} ${process.arch}`,
    packaged: String(app.isPackaged),
    ...(packagedSelfCheckBenchmark(userData, process.env) ? { selfcheckScope: 'packaged-equivalent' } : {}),
    userData,
    exec: process.execPath,
  }, process.env['PERF_TRACE'] === '1' ? timing => {
    startupTiming.mark(`main.selfcheck-probe-step-${++selfcheckStep}`, { durationMs: timing.durationMs })
  } : undefined)

  startupTiming.mark('main.selfcheck-probe-end')
  report.checks.push(await runBackupCheck(userData))
  startupTiming.mark('main.selfcheck-backup-end')

  // 真库开没开起来
  report.checks.push(bootInfo
    ? { name: '应用库已打开', ok: true, detail: `${bootInfo.dbPath}${bootInfo.fresh ? '（新建）' : ''}` }
    : {
        name: '应用库已打开',
        ok: false,
        detail: bootResult.ok ? '未知启动状态' : `${bootResult.failure.code}：${bootResult.failure.summary}`,
      })

  report.checks.push(...await checkRenderer(win, !!bootInfo))
  startupTiming.mark('main.selfcheck-renderer-end')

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
    await uiSmoke(win, userData, process.env['SELFTEST'] === '1' || !app.isPackaged, { boot: () => boot, mainWindow })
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
    writeFileSync(join(userData, 'startup-full-check.json'), JSON.stringify(output, null, 2), 'utf8')
    recordCheckedVersion(userData, app.getVersion())
  } catch (error) { console.error('启动自检报告写入失败', error) }

  const line = (c: { ok: boolean; name: string; detail: string }): string =>
    `  ${c.ok ? '✓' : '✗'} ${c.name.padEnd(22)} ${c.detail}`
  console.log(`\n══ 启动自检 ${report.ok ? '全过' : '有失败'} ══`)
  console.log(`  electron ${report.env['electron']} · node ${report.env['node']} · sqlite ${report.sqlite} · packaged=${report.env['packaged']}`)
  report.checks.forEach(c => console.log(line(c)))
  console.log(`  报告：${join(userData, 'startup-check.json')}\n`)
  startupTiming.mark('main.selfcheck-end')
}

/**
 * 在页面上下文里实地验 renderer 侧的三条。
 *
 * 这几条**只能在真跑起来的 Electron 里验**——单元测试碰不到 contextIsolation、
 * 也碰不到 sandbox。因此只在显式诊断或版本变化后的延后完整自检里运行。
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
  if (diagnosticStartup(process.env) && ((!app.isPackaged && !packagedSelfCheckBenchmark(app.getPath('userData'), process.env)) || process.env['SELFTEST'] === '1')) {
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
