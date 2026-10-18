// @vitest-environment node
import { afterEach, expect, test, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import ts from 'typescript'
import { scheduleStartupWork } from '../src/startup-work.ts'
import { closeMainDatabase } from '../src/close-main-db.ts'
import type { IpcOptions } from '../src/ipc.ts'

// Execute the actual whenReady wiring with platform boundaries stubbed; no Electron window or database.
const source = ts.createSourceFile('main.ts', readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest)
const main = source.statements.find(n => ts.isFunctionDeclaration(n) && n.name?.text === 'main')!
const code = ts.transpileModule(`${main.getText(source)}\nmain`, { compilerOptions: { target: ts.ScriptTarget.ES2023 } }).outputText
afterEach(() => vi.useRealTimers())

async function harness() {
  vi.useFakeTimers()
  const events: string[] = []
  let resolveDb!: (result: unknown) => void, ipc!: IpcOptions
  const database = new Promise(resolve => { resolveDb = resolve })
  const win = { isDestroyed: () => false, hide: vi.fn(), destroy: vi.fn(), webContents: { isLoading: () => false, send: vi.fn() } }
  const auxiliary = { isDestroyed: () => false, hide: vi.fn(), destroy: vi.fn() }
  const app = Object.assign(new EventEmitter(), { isPackaged: true, setAppUserModelId: vi.fn(),
    getPath: () => '/isolated', getVersion: () => '1.5.1', quit: vi.fn(), relaunch: vi.fn(),
    whenReady: () => Promise.resolve() })
  const sync = { status: { running: false }, start: () => events.push('sync'), stop: vi.fn(), shutdown: vi.fn(async () => {}), onStatus: undefined }
  const db = { get: vi.fn(() => ({ busy: 0, log: 0, checkpointed: 0 })), close: vi.fn() }
  const backup = { settle: vi.fn(async () => {}) }, drainIpc = vi.fn(async () => {})
  const context = {
    app, process: { env: {} }, join, console: { log: vi.fn(), error: vi.fn(), warn: vi.fn() },
    uiState: null, boot: null, tray: null, reminderSvc: null, widgetSvc: null, quitting: false,
    remote: { sync: async () => { events.push('remote') }, status: null, stop: vi.fn() },
    agentAccess: { sync: vi.fn(async () => {}), stop: vi.fn(async () => {}) },
    bindMainRaise: vi.fn(), presentMainWindow: vi.fn(), showMainWindow: vi.fn(), mainWindow: () => win,
    APP_USER_MODEL_ID: 'test', DEV_URL: undefined, Menu: { setApplicationMenu: vi.fn() }, watchParent: vi.fn(),
    startupTiming: { mark: vi.fn(), mergeRenderer: vi.fn(), close: vi.fn(async () => true) },
    UiStateStore: class { state = { prefs: {} }; onWriteError = vi.fn(); flush = vi.fn() },
    createWindow: () => { events.push('window-load'); return win }, trustWindow: vi.fn(),
    openDatabase: () => { events.push('database-start'); return database },
    readStartupDatabaseUpgradeBlock: vi.fn(), selectUpgradeReport: vi.fn(), createBundledDatabaseUpgrade: vi.fn(),
    wireDatabaseUpgrade: vi.fn(), upgradeExitGuard: { intercept: vi.fn(() => false), isRunning: () => false },
    installIpc: (options: IpcOptions) => { ipc = options; events.push('ipc'); return drainIpc },
    closeMainDatabase, BrowserWindow: { getAllWindows: () => [win, auxiliary] },
    scheduleStartupWork, diagnosticStartup: () => false, needsVersionCheck: () => true,
    writeStartupSummary: vi.fn(), runStartupCheck: vi.fn(async () => {}),
    installPhotoProtocol: vi.fn(), dayClock: { start: vi.fn(), stop: vi.fn(), onChange: vi.fn() },
    powerMonitor: { on: vi.fn(), getSystemIdleTime: () => 5 },
    startReminders: () => { events.push('reminders'); return { stop: vi.fn() } },
    startAutomaticBackupScheduler: () => events.push('backup'),
    AppTray: class { create() { events.push('tray') }; refresh = vi.fn(); updateRemote = vi.fn(); destroy = vi.fn() },
    globalShortcut: { register: () => { events.push('shortcut'); return true }, isRegistered: () => false, unregisterAll: vi.fn() },
    startWidget: () => { events.push('widget-restore'); return { isOpen: () => true, dispose: vi.fn() } },
    loadSettings: () => ({}), isConfigured: () => false, requestQuit: vi.fn(), interceptMainRaise: vi.fn(),
    canUpgradeDatabase: vi.fn(), openPath: vi.fn(), existsSync: vi.fn(), handleActivate: vi.fn(),
    stopAutomaticBackupScheduler: vi.fn(),
  }
  runInNewContext(code, context)()
  await Promise.resolve()
  const success = { ok: true, boot: { rpc: {}, db, dbPath: '/isolated/data.db', sync, backup, photoCache: { shutdown: vi.fn(async () => {}) } } }
  return { events, app, context, db, sync, backup, drainIpc, win, auxiliary, get ipc() { return ipc },
    finish: async (result: unknown = success) => { resolveDb(result); await ipc.ready },
    paint: () => ipc.recordStartupTiming!({ timeOrigin: 1, marks: [{ name: 'renderer.first-content-painted', atMs: 1 }] }),
  }
}

test('真实启动接线：窗口加载与 IPC 早于慢开库，首屏一秒后恢复所有后台服务', async () => {
  const h = await harness()
  expect(h.events).toEqual(['window-load', 'ipc', 'database-start'])
  expect(h.ipc.rpc).toBeNull()
  await h.finish()
  expect(h.ipc.startup.status()).toMatchObject({ ok: true, code: 'READY' })
  h.paint(); await vi.advanceTimersByTimeAsync(999)
  expect(h.events).toHaveLength(3)
  await vi.advanceTimersByTimeAsync(51)
  expect(h.events.slice(3)).toEqual(['remote', 'reminders', 'sync', 'backup', 'tray', 'shortcut', 'widget-restore'])
  expect(h.context.agentAccess.sync).toHaveBeenCalledOnce()
  expect(h.ipc.waitForServices?.('widget.configure')).toBeUndefined()
  expect(h.context.runStartupCheck).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(29_000)
  expect(h.context.runStartupCheck).toHaveBeenCalledOnce()
})

test('退出/升级重启共用收尾：封 IPC、等待在途写入与同步备份，再检查点并关闭一次', async () => {
  const h = await harness(); await h.finish()
  let finishIpc!: () => void, finishSync!: () => void, finishBackup!: () => void
  h.drainIpc.mockImplementation(() => new Promise<void>(resolve => { finishIpc = resolve }))
  h.sync.shutdown.mockImplementation(() => new Promise<void>(resolve => { finishSync = resolve }))
  h.backup.settle.mockImplementation(() => new Promise<void>(resolve => { finishBackup = resolve }))
  h.app.emit('before-quit', { preventDefault: vi.fn() })
  expect(h.drainIpc).toHaveBeenCalledOnce()
  expect(h.win.hide).toHaveBeenCalledOnce()
  expect(h.sync.shutdown).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(0)
  expect(h.db.close).not.toHaveBeenCalled()
  finishIpc(); await vi.advanceTimersByTimeAsync(0)
  expect(h.sync.shutdown).toHaveBeenCalledOnce()
  expect(h.db.close).not.toHaveBeenCalled()
  finishSync(); await vi.advanceTimersByTimeAsync(0)
  expect(h.backup.settle).toHaveBeenCalledOnce()
  expect(h.db.close).not.toHaveBeenCalled()
  finishBackup(); await vi.advanceTimersByTimeAsync(0)
  expect(h.db.get).toHaveBeenCalledWith('PRAGMA wal_checkpoint(TRUNCATE)')
  expect(h.db.close).toHaveBeenCalledOnce()
  expect(h.auxiliary.destroy).toHaveBeenCalledOnce()
  expect(h.auxiliary.destroy.mock.invocationCallOrder[0]).toBeLessThan(h.db.close.mock.invocationCallOrder[0]!)
  expect(h.win.destroy).not.toHaveBeenCalled()
  expect(h.context.boot).toBeNull()
  expect(h.app.quit).toHaveBeenCalledOnce()
  expect(h.context.agentAccess.stop).toHaveBeenCalledOnce()
  h.app.emit('before-quit', { preventDefault: vi.fn() })
  h.app.emit('will-quit')
  expect(h.db.close).toHaveBeenCalledOnce()
})

test.each([false, true])('before-quit 立即清理延后任务，迟到首屏和开库不会重启服务（开库完成=%s）', async ready => {
  const h = await harness()
  if (ready) await h.finish()
  h.paint()
  const event = { preventDefault: vi.fn() }
  h.app.emit('before-quit', event)
  expect(event.preventDefault).toHaveBeenCalledOnce()
  expect(h.context.quitting).toBe(true)
  h.paint()
  if (!ready) await h.finish()
  h.app.emit('activate')
  await vi.advanceTimersByTimeAsync(60_000)
  expect(h.events).toEqual(['window-load', 'ipc', 'database-start'])
  expect(h.context.runStartupCheck).not.toHaveBeenCalled()
  expect(h.context.handleActivate).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
})

test('退出等待计时文件关闭，重复 quit 不重复收尾，写盘完成后才放行', async () => {
  const h = await harness(); await h.finish()
  let finishWrite!: () => void
  h.context.startupTiming.close.mockImplementation(() => new Promise(resolve => { finishWrite = () => resolve(true) }))
  const event = { preventDefault: vi.fn() }
  h.app.emit('before-quit', event)
  await vi.advanceTimersByTimeAsync(0)
  h.app.emit('before-quit', event)
  expect(h.context.startupTiming.close).toHaveBeenCalledOnce()
  expect(h.app.quit).not.toHaveBeenCalled()
  finishWrite()
  await vi.advanceTimersByTimeAsync(0)
  expect(h.app.quit).toHaveBeenCalledOnce()
  const allowed = { preventDefault: vi.fn() }
  h.app.emit('before-quit', allowed)
  expect(allowed.preventDefault).not.toHaveBeenCalled()
})

test('开库修复尚未返回时退出，计时关闭等待开库收尾且不再安装后台', async () => {
  const h = await harness()
  h.app.emit('before-quit', { preventDefault: vi.fn() })
  await vi.advanceTimersByTimeAsync(2000)
  expect(h.context.startupTiming.close).not.toHaveBeenCalled()
  expect(h.app.quit).not.toHaveBeenCalled()
  await h.finish(); await vi.advanceTimersByTimeAsync(0)
  expect(h.context.startupTiming.close).toHaveBeenCalledOnce()
  expect(h.app.quit).toHaveBeenCalledOnce()
  expect(h.events).toEqual(['window-load', 'ipc', 'database-start'])
})

test('升级占位拒绝退出时不取消启动调度、不关闭计时文件', async () => {
  const h = await harness(); await h.finish()
  h.context.upgradeExitGuard.intercept.mockImplementation(() => true)
  h.app.emit('before-quit', { preventDefault: vi.fn() })
  expect(h.context.quitting).toBe(false)
  expect(h.context.startupTiming.close).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1500)
  expect(h.events).toContain('tray')
})

test('完整自检运行中退出：先停止已启动服务，等自检收尾再关闭计时和退出', async () => {
  const h = await harness(); await h.finish()
  let finishCheck!: () => void
  h.context.runStartupCheck.mockImplementation(() => new Promise(resolve => { finishCheck = resolve }))
  h.paint(); await vi.advanceTimersByTimeAsync(30_000)
  const reminder = h.context.reminderSvc as unknown as { stop: ReturnType<typeof vi.fn> }
  h.app.emit('before-quit', { preventDefault: vi.fn() })
  expect(reminder.stop).toHaveBeenCalledOnce()
  expect(h.context.globalShortcut.unregisterAll).toHaveBeenCalledOnce()
  expect(h.context.widgetSvc).toBeNull()
  expect(h.context.startupTiming.close).not.toHaveBeenCalled()
  expect(h.app.quit).not.toHaveBeenCalled()
  finishCheck(); await vi.advanceTimersByTimeAsync(0)
  expect(h.context.startupTiming.close).toHaveBeenCalledOnce()
  expect(h.app.quit).toHaveBeenCalledOnce()
})

test('真实启动接线：开机自启隐藏无首屏埋点仍在1.5秒创建托盘、快捷键、恢复组件', async () => {
  const h = await harness(); await h.finish()
  const pending = h.ipc.waitForServices?.('widget.settings')
  expect(typeof pending?.then).toBe('function')
  await vi.advanceTimersByTimeAsync(1500); await pending
  expect(h.events).toEqual(expect.arrayContaining(['tray', 'shortcut', 'widget-restore', 'reminders']))
})

test.each(['SCHEMA_VERSION', 'DB_UPGRADE_BLOCKED', 'DB_OPEN_FAILED'])('真实启动接线：%s保留拒开状态且不启动后台', async failureCode => {
  const h = await harness()
  await h.finish({ ok: false, failure: { code: failureCode, summary: '拒开', dbPath: '/isolated/data.db', reportPath: '/isolated/startup-check.json' } })
  expect(h.ipc.startup.status()).toMatchObject({ ok: false, code: failureCode })
  expect(h.ipc.rpc).toBeNull()
  await vi.advanceTimersByTimeAsync(1500)
  expect(h.events).toHaveLength(3)
})
