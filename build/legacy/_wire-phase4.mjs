/* 一次性：把托盘 / 自启 / 全局快捷键 / 照片协议接进 main。跑完即删。 */
import { readFileSync, writeFileSync } from 'node:fs'

const p = 'main/src/main.ts'
let s = readFileSync(p, 'utf8')
const need = (a) => { if (!s.includes(a)) { console.error('没匹配上：' + a.slice(0, 60)); process.exit(1) } }

// ── imports ──
need("import { SyncScheduler } from './sync-scheduler.ts'")
s = s.replace("import { SyncScheduler } from './sync-scheduler.ts'",
  `import { SyncScheduler } from './sync-scheduler.ts'
import { AppTray, isAutostartOn, setAutostart, startedHidden } from './tray.ts'
import { installPhotoProtocol, registerPhotoScheme } from './photo-protocol.ts'`)

s = s.replace("import { app, BrowserWindow, shell } from 'electron'",
  "import { app, BrowserWindow, globalShortcut, shell } from 'electron'")

// ── 协议必须在 ready 之前注册 ──
need("if (!app.requestSingleInstanceLock()) {")
s = s.replace("if (!app.requestSingleInstanceLock()) {",
  `/* 自定义协议**必须在 app ready 之前注册**，这是 Electron 的硬要求。
 * 放到 whenReady 里会静默失效——协议注册上了但没有特权，
 * 页面加载时报一个和原因毫无关系的错。 */
registerPhotoScheme()

if (!app.requestSingleInstanceLock()) {`)

// ── 托盘与窗口生命周期 ──
need(`  app.on('window-all-closed', () => {
    // 阶段 4 会改成缩到托盘。现在就正常退出。
    if (process.platform !== 'darwin') app.quit()
  })`)
s = s.replace(`  app.on('window-all-closed', () => {
    // 阶段 4 会改成缩到托盘。现在就正常退出。
    if (process.platform !== 'darwin') app.quit()
  })`,
  `  /* **关窗口不退出，收进托盘**（形态稿定的）。
   * 真退出只有两条路：托盘菜单的「退出」，或 app.quit()。
   * \`quitting\` 这个标志是必须的——不设的话托盘点「退出」时
   * close 事件又会把窗口藏起来，应用永远退不掉。 */
  app.on('before-quit', () => { quitting = true })

  app.on('window-all-closed', () => {
    // 有托盘就不退；没托盘（建失败）才按常规退出，否则应用会变成幽灵进程
    if (!tray) app.quit()
  })`)

// ── whenReady 里接托盘/快捷键/协议 ──
need(`      boot.sync.start()`)
s = s.replace(`      boot.sync.start()`,
  `      boot.sync.start()

      /* 托盘（阶段 4）。同步状态变了要刷图标，所以在这里挂上回调。 */
      tray = new AppTray({
        db: boot.db,
        getWindow: () => BrowserWindow.getAllWindows()[0],
        showWindow: () => showMainWindow(),
        syncNow: () => { void boot!.sync.runNow() },
        quit: () => { quitting = true; app.quit() },
      })
      tray.create()
      boot.sync.onStatus = (st) => tray?.updateSync(st)

      /* 照片自定义协议。根目录就在 userData 下——
       * 手机同步下来的照片会落在那儿，路径形态由契约规定。 */
      installPhotoProtocol(join(app.getPath('userData'), '照片'))

      /* 全局快捷键：快速添加。
       * Ctrl+Alt+N 而不是 Ctrl+Shift+N（后者是浏览器的无痕窗口，冲突面大）。
       * **注册失败不算错**——被别的软件占了是常事，不该让启动失败。 */
      const ok = globalShortcut.register('CommandOrControl+Alt+N', () => {
        showMainWindow()
        BrowserWindow.getAllWindows()[0]?.webContents.send('app:quick-add')
      })
      if (!ok) console.warn('  全局快捷键 Ctrl+Alt+N 注册失败（可能被别的软件占用）')`)

// ── 顶层变量与 showMainWindow ──
need("let boot: Boot | null = null")
s = s.replace("let boot: Boot | null = null",
  `let boot: Boot | null = null
let tray: AppTray | null = null
/** 真的要退出了吗。不设这个的话托盘的「退出」会被 close 事件拦回去。 */
let quitting = false

/** 把主窗口叫到前面；没有窗口就新建一个（托盘常驻时窗口可能已经关了）。 */
function showMainWindow(): void {
  const w = BrowserWindow.getAllWindows()[0]
  if (w && !w.isDestroyed()) {
    if (w.isMinimized()) w.restore()
    w.show(); w.focus()
    return
  }
  const nw = createWindow()
  trustWindow(nw)
}`)

// ── 窗口 close 改成隐藏 ──
need("  win.once('ready-to-show', () => win.show())")
s = s.replace("  win.once('ready-to-show', () => win.show())",
  `  /* 开机自启拉起来的那次不弹窗口，直接待在托盘里。
   * 开机时一堆窗口同时弹出来很烦，而这个应用常驻托盘本来就够用。 */
  win.once('ready-to-show', () => { if (!startedHidden()) win.show() })

  win.on('close', (e) => {
    if (quitting) return
    e.preventDefault()
    win.hide()
  })`)

// ── 退出时收拾 ──
need("  app.on('activate', () => {")
s = s.replace("  app.on('activate', () => {",
  `  app.on('will-quit', () => {
    globalShortcut.unregisterAll()
    tray?.destroy()
  })

  app.on('activate', () => {`)

writeFileSync(p, s, 'utf8')
console.log('main 已接：托盘 / 自启 / 快捷键 / 照片协议')
