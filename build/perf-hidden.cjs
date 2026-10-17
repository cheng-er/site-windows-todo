/* Real built main, with a constructor guard installed before its first require. Never packaged. */
const electron = require('electron')
const { app, ipcMain, dialog } = electron
const bootstrapError = error => { process.stderr.write(String(error?.stack || error)); app.exit(1) }
process.on('uncaughtException', bootstrapError)
process.on('unhandledRejection', bootstrapError)
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { performance } = require('node:perf_hooks')
const root = path.resolve(process.env.PERF_BENCH_ROOT || '')
const repo = path.resolve(process.env.PERF_BENCH_REPO || '')
const inside = (parent, child) => { const r = path.relative(parent, child); return r && !r.startsWith('..') && !path.isAbsolute(r) }
if (!inside(os.tmpdir(), root) || !fs.existsSync(path.join(root, '.perf-isolated'))) throw new Error('Refusing non-temporary benchmark root')
const appData = path.join(root, 'appData')
const userData = path.join(appData, '工程记录-dev')
const desktop = require('./perf-desktop.cjs').guardDesktop(electron, userData, process.env)
fs.mkdirSync(appData, { recursive: true })
app.setPath('appData', appData)
app.setPath('userData', userData)
fs.mkdirSync(path.join(root, 'session'), { recursive: true })
app.setPath('sessionData', path.join(root, 'session'))
for (const name of ['showErrorBox', 'showMessageBox', 'showMessageBoxSync', 'showOpenDialog', 'showOpenDialogSync', 'showSaveDialog', 'showSaveDialogSync']) {
  dialog[name] = () => { throw new Error(`Unexpected visible dialog: ${name}`) }
}
let finished = false
let assertDesktopImports = () => {}
const windows = [], calls = []
const resultFile = path.join(root, 'result.json')
const finish = (code, result) => {
  if (finished) return
  finished = true
  try {
    assertHidden()
    assertDesktopImports()
    desktop.assertQuiet()
    fs.writeFileSync(resultFile, JSON.stringify({ ...result, desktop: desktop.stats, isolation: { root, appData: app.getPath('appData'), userData: app.getPath('userData') }, windows, calls }))
  } catch (error) { code = 1; fs.writeFileSync(resultFile, JSON.stringify({ error: String(error), windows, calls })) }
  require('node:module').flushCompileCache?.()
  if (code === 0) app.quit()
  else app.exit(code)
}
process.removeListener('uncaughtException', bootstrapError)
process.removeListener('unhandledRejection', bootstrapError)
process.on('uncaughtException', error => finish(1, { error: error.stack }))
process.on('unhandledRejection', error => finish(1, { error: String(error?.stack || error) }))
const Original = electron.BrowserWindow
const narrowDetail = process.env.PERF_BENCH_DETAIL_NARROW === '1'
const guarded = new Proxy(Original, { construct(Target, args) {
  const opts = args[0] || {}
  const win = new Target({ ...opts, ...(opts.title === '闪记' ? { width: narrowDetail ? 1280 : 1440, height: narrowDetail ? 800 : 900 } : {}), show: false, focusable: false, skipTaskbar: true,
    webPreferences: { ...opts.webPreferences, offscreen: true, backgroundThrottling: false, paintWhenInitiallyHidden: true } })
  const record = { id: win.id, showEvents: 0, focusEvents: 0, everVisible: false, requested: {}, offscreen: true,
    bounds: win.getBounds(),
    v8CacheOptions: opts.webPreferences?.v8CacheOptions,
    reportedV8CacheOptions: win.webContents.getLastWebPreferences().v8CacheOptions }
  windows.push(record)
  for (const method of ['show', 'showInactive', 'focus', 'restore', 'maximize', 'moveTop']) {
    win[method] = () => { record.requested[method] = (record.requested[method] || 0) + 1 }
  }
  win.on('show', () => { record.showEvents++; record.everVisible = true; finish(1, { error: 'Window became visible' }) })
  win.on('focus', () => { record.focusEvents++; finish(1, { error: 'Window acquired OS focus' }) })
  win.webContents.setFrameRate(60)
  win.webContents.on('render-process-gone', (_e, details) => finish(1, { error: `Renderer gone: ${JSON.stringify(details)}` }))
  return win
} })
// Electron's export is non-configurable. Substitute only this process's CJS import namespace.
const guardedElectron = Object.create(desktop.api)
Object.defineProperty(guardedElectron, 'BrowserWindow', { value: guarded })
const Module = require('node:module')
const originalLoad = Reflect.get(Module, '_load')
Reflect.set(Module, '_load', function (id, ...args) {
  return id === 'electron' || id === 'electron/main' ? guardedElectron : originalLoad.call(this, id, ...args)
})
// Zero native calls is an enforced namespace invariant, not an estimate from stub totals.
// Fail if another hook restores native exports while the real application is running.
assertDesktopImports = () => {
  for (const id of ['electron', 'electron/main']) {
    const api = require(id)
    for (const [name, kind] of [['Notification', 'notification'], ['Tray', 'tray'], ['globalShortcut', 'shortcut']]) {
      if (api[name] !== desktop.api[name]) throw new Error(`Native desktop import escaped: ${kind}`)
    }
  }
}
assertDesktopImports()
function assertHidden() {
  for (const win of Original.getAllWindows()) {
    const record = windows.find(r => r.id === win.id)
    if (!record || win.isVisible() || win.isFocused() || record.showEvents || record.focusEvents) throw new Error('Zero-visible-window assertion failed')
    record.everVisible ||= win.isVisible()
  }
}
const visibilityTimer = setInterval(() => { try { assertHidden() } catch (error) { finish(1, { error: String(error) }) } }, 25)
visibilityTimer.unref()
const originalHandle = ipcMain.handle.bind(ipcMain)
ipcMain.handle = (channel, handler) => originalHandle(channel, async (event, ...args) => {
  const call = { channel, method: args[0]?.method || channel, start: performance.now(), end: null }
  calls.push(call)
  try { return await handler(event, ...args) } finally { call.end = performance.now() }
})
require(path.join(repo, 'dist', 'main', 'main.cjs'))

async function waitFor(test, description, timeout = 30_000) {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    const value = await test()
    if (value) return value
    await new Promise(r => setTimeout(r, 25))
  }
  throw new Error(`Timeout: ${description}`)
}
app.whenReady().then(async () => {
  const win = await waitFor(() => Original.getAllWindows().find(w => w.getTitle() === '闪记'), 'main window')
  const timing = await waitFor(() => {
    try {
      const history = JSON.parse(fs.readFileSync(path.join(userData, 'startup-timing.json'), 'utf8'))
      const run = history.runs.at(-1)
      return Math.abs(run.timeOrigin - performance.timeOrigin) < 1 && run.marks.some(m => m.name === 'renderer.first-content-painted') && run.marks.some(m => m.name === 'main.background-end') && (process.env.STARTUP_DIAGNOSTIC !== '1' || run.marks.some(m => m.name === 'main.selfcheck-end')) ? run : null
    } catch { return null }
  }, 'startup marks')
  const startupCheck = JSON.parse(fs.readFileSync(path.join(userData, 'startup-check.json'), 'utf8'))
  if (!startupCheck.ok) throw new Error('Startup self-check failed')
  if (process.env.STARTUP_DIAGNOSTIC !== '1') {
    if (startupCheck.mode !== 'lightweight' || timing.marks.some(m => m.name === 'main.selfcheck-start')) throw new Error('Normal startup ran a full self-check')
    const at = name => timing.marks.find(m => m.name === name)?.atMs
    if (at('main.background-start') - at('renderer.first-content-painted') < 1000) throw new Error('Background work entered the first painted second')
    if (at('main.loadFile-issued') >= at('main.openDatabase-start')) throw new Error('Window loading waited for database')
  }
  const expectedScope = process.env.PERF_BENCH_SELF_CHECK === 'packaged' ? 'packaged-equivalent' : 'normal'
  if ((startupCheck.env.selfcheckScope || 'normal') !== expectedScope) throw new Error('Self-check scope switch was not applied')
  if (expectedScope === 'packaged-equivalent' && startupCheck.checks.some(c => c.name === '写→广播闭环')) throw new Error('Unpackaged write probe ran in packaged-equivalent scope')
  const { summarizeAnimationWindows } = await import(require('node:url').pathToFileURL(path.join(repo, 'build', 'perf-animation.mjs')).href)
  await win.webContents.executeJavaScript(`const summarizeAnimationWindows = ${summarizeAnimationWindows.toString()};\n`
    + fs.readFileSync(path.join(repo, 'build', 'perf-renderer.mjs'), 'utf8'))
  await win.webContents.executeJavaScript('window.perfBenchHarness.settle()')
  const startupTrace = await win.webContents.executeJavaScript('window.perfTraceState || null')
  const rendererTimeOrigin = await win.webContents.executeJavaScript('performance.timeOrigin')
  const viewport = await win.webContents.executeJavaScript('({width:innerWidth,height:innerHeight,devicePixelRatio})')
  let scenarios = []
  if (process.env.PERF_BENCH_INTERACTIONS === '1') {
    // Exercise the real reveal request, intercepted above; only DOM focus is delivered.
    win.hide(); win.show(); win.focus()
    scenarios = await win.webContents.executeJavaScript(`window.perfBenchHarness.scenarios(${Number(process.env.PERF_BENCH_REPETITIONS || 5)}, ${narrowDetail})`)
  }
  assertHidden()
  const traceRetention = await win.webContents.executeJavaScript(`window.perfTraceState ? ({
    sizes: { requests: window.perfTraceState.requests.length, measurements: window.perfTraceState.measurements.length, longtasks: window.perfTraceState.longtasks.length },
    totals: window.perfTraceState.totals, dropped: window.perfTraceState.dropped }) : null`)
  if (path.resolve(app.getPath('userData')) !== userData) throw new Error('userData isolation mismatch')
  finish(0, { verdict: 'pass', timing, rendererTimeOrigin, viewport, startupTrace, scenarios, startupCheckOk: startupCheck.ok,
    selfcheckScope: expectedScope, selfcheckSteps: startupCheck.timings || [], selfcheckChecks: startupCheck.checks.map(c => c.name), traceRetention,
    nodeCompileCache: !!require('node:module').getCompileCacheDir?.(),
    versions: process.versions, processUptimeMs: process.uptime() * 1000 })
}).catch(error => finish(1, { error: error.stack }))
