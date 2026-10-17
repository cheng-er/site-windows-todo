/* Exit-race probe only: real bundles, the benchmark's desktop stubs, hidden windows. */
const electron = require('electron')
const { app, dialog, ipcMain } = electron
const fs = require('node:fs')
const promises = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const Module = require('node:module')
const { performance } = require('node:perf_hooks')
const root = path.resolve(process.env.PERF_BENCH_ROOT || '')
const repo = path.resolve(process.env.PERF_BENCH_REPO || '')
const relative = path.relative(os.tmpdir(), root)
if (!relative || relative.startsWith('..') || path.isAbsolute(relative)
  || fs.readFileSync(path.join(root, '.perf-isolated'), 'utf8') !== 'perf benchmark only') throw new Error('Unisolated exit probe')
const userData = path.join(root, 'appData', '工程记录-dev')
for (const [name, dir] of [['appData', path.join(root, 'appData')], ['userData', userData], ['sessionData', path.join(root, 'session')]]) {
  fs.mkdirSync(dir, { recursive: true }); app.setPath(name, dir)
}
const desktop = require('./perf-desktop.cjs').guardDesktop(electron, userData, process.env)
const resultFile = path.join(root, 'exit-result.json')
const state = { mode: process.env.PERF_EXIT_MODE || 'startup', delayMs: Number(process.env.PERF_EXIT_DELAY_MS || 0),
  phases: [], windows: [], lateResources: [], pending: [], operations: [], timing: null,
  firstPaint: false, fullCheck: false, quitting: false, error: null, timerOverrides: [], desktop: desktop.stats }
const save = phase => {
  if (phase) state.phases.push({ phase, atMs: performance.now(), pending: [...state.pending] })
  fs.writeFileSync(resultFile, JSON.stringify(state))
}
const fail = error => { state.error = String(error?.stack || error); save('error'); app.exit(1) }
process.on('uncaughtException', fail)
process.on('unhandledRejection', fail)
for (const name of ['showErrorBox', 'showMessageBox', 'showMessageBoxSync', 'showOpenDialog', 'showOpenDialogSync', 'showSaveDialog', 'showSaveDialogSync']) {
  dialog[name] = () => { throw new Error(`Visible dialog blocked: ${name}`) }
}
const originalTimeout = global.setTimeout
const schedule = (fn, ms) => originalTimeout(fn, ms)
const disableTiming = process.env.PERF_EXIT_DISABLE_TIMING === '1'
const disableDelayed = process.env.PERF_EXIT_DISABLE_DELAYED === '1'
const versionDelay = process.env.PERF_EXIT_VERSION_DELAY_MS
if (disableDelayed || versionDelay) global.setTimeout = function (fn, ms, ...args) {
  const stack = new Error().stack || ''
  if (stack.includes('main-runtime.cjs') && ((disableDelayed && [1050, 1500].includes(ms)) || (versionDelay && ms === 30000))) {
    // Disabling deferral means starting at readiness, as the baseline does.
    // Dropping the callback would strand service-dependent RPCs indefinitely.
    const delay = ms === 30000 ? Number(versionDelay) : 0
    state.timerOverrides.push({ requested: ms, used: delay, disabled: ms !== 30000 })
    return originalTimeout(fn, delay, ...args)
  }
  return originalTimeout(fn, ms, ...args)
}
if (process.env.PERF_EXIT_DISABLE_VERSION_CHECK === '1') {
  fs.writeFileSync(path.join(userData, 'startup-check-version.json'), JSON.stringify({ version: app.getVersion() }))
}
let quitScheduled = false
const finishQuit = () => {
  if (process.env.PERF_EXIT_FLUSH_CACHE === '1') { Module.flushCompileCache?.(); save('cache-flushed') }
  save('request-quit')
  if (process.env.PERF_EXIT_USE_APP_EXIT === '1') { save('forced-exit'); app.exit(0) }
  else app.quit()
}
const quit = () => {
  if (quitScheduled) return
  quitScheduled = true
  schedule(() => {
    if (process.env.PERF_EXIT_FROM_RENDERER === '1') {
      const win = electron.BrowserWindow.getAllWindows()[0]
      void win.webContents.executeJavaScript('({ alive: true })').then(finishQuit, fail)
    } else finishQuit()
  }, state.delayMs)
}
const timingPath = file => String(file).startsWith(path.join(userData, 'startup-timing.json'))
const asyncApi = Object.create(promises)
let nextOperation = 0
for (const method of ['stat', 'readFile', 'mkdir', 'writeFile', 'rename']) {
  asyncApi[method] = (...args) => {
    const file = String(args[0]), timing = timingPath(file) || (method === 'mkdir' && file === userData)
    const op = { id: ++nextOperation, method, file, atMs: performance.now(), timing }
    state.pending.push(op)
    if (method === 'writeFile' && timingPath(file)) {
      state.timing = JSON.parse(String(args[1])).runs.at(-1)
      if (state.mode === 'timing-write' && state.fullCheck) quit()
    }
    let action
    if (disableTiming && timing) {
      if (method === 'stat') action = Promise.reject(Object.assign(new Error('probe: timing disabled'), { code: 'ENOENT' }))
      else if (method === 'readFile') action = Promise.resolve('{"version":1,"runs":[]}')
      else action = Promise.resolve()
    } else action = promises[method](...args)
    return action.finally(() => {
      state.pending = state.pending.filter(p => p.id !== op.id)
      state.operations.push({ ...op, endMs: performance.now() })
      if (state.operations.length > 300) state.operations.shift()
    })
  }
}
const syncApi = Object.create(fs)
syncApi.writeFileSync = (file, data, ...args) => {
  const result = fs.writeFileSync(file, data, ...args)
  if (String(file) === path.join(userData, 'startup-check.json')) {
    const report = JSON.parse(String(data))
    if (!report.ok) throw new Error('Application startup/self-check failed')
    state.fullCheck = report.mode !== 'lightweight'
  }
  return result
}
const OriginalWindow = electron.BrowserWindow
const guardedWindow = new Proxy(OriginalWindow, { construct(Target, args) {
  if (state.quitting) { state.lateResources.push('window'); throw new Error('Window created after before-quit') }
  const opts = args[0] || {}
  const win = new Target({ ...opts, ...(state.mode === 'interactions' && opts.title === '闪记' ? { width: 1440, height: 900 } : {}), show: false, focusable: false, skipTaskbar: true,
    webPreferences: { ...opts.webPreferences, offscreen: true, backgroundThrottling: false, paintWhenInitiallyHidden: true } })
  const row = { id: win.id, show: 0, focus: 0, offscreen: true }
  state.windows.push(row)
  for (const method of ['show', 'showInactive', 'focus', 'restore', 'maximize', 'moveTop']) win[method] = () => {}
  win.on('show', () => { row.show++; fail('Window became visible') })
  win.on('focus', () => { row.focus++; fail('Window acquired OS focus') })
  return win
} })
const api = Object.create(desktop.api)
Object.defineProperty(api, 'BrowserWindow', { value: guardedWindow })
Object.defineProperty(api, 'Tray', { value: new Proxy(desktop.api.Tray, { construct(Target, args) {
  if (state.quitting) { state.lateResources.push('tray'); throw new Error('Tray created after before-quit') }
  return new Target(...args)
} }) })
Object.defineProperty(api, 'globalShortcut', { value: { ...desktop.api.globalShortcut, register(...args) {
  if (state.quitting) { state.lateResources.push('shortcut'); throw new Error('Shortcut registered after before-quit') }
  return desktop.api.globalShortcut.register(...args)
} } })
const originalLoad = Reflect.get(Module, '_load')
Reflect.set(Module, '_load', function (id, ...args) {
  if (id === 'electron' || id === 'electron/main') return api
  if (id === 'node:fs/promises') return asyncApi
  if (id === 'node:fs') return syncApi
  return originalLoad.call(this, id, ...args)
})
const handle = ipcMain.handle.bind(ipcMain)
ipcMain.handle = (channel, handler) => handle(channel, (event, ...args) => {
  if (args[0]?.method === 'app.recordStartupTiming') {
    const marks = args[0].params?.marks || []
    state.firstPaint ||= marks.some(m => /renderer\.(first-content|empty-content)-painted$/.test(m.name))
  }
  return handler(event, ...args)
})
app.on('before-quit', () => { state.quitting = true; save('before-quit') })
app.on('will-quit', () => { desktop.assertQuiet(); save('will-quit') })
app.on('quit', (_event, code) => { state.quitCode = code; save('quit') })
require(path.join(repo, 'dist/main/main.cjs'))
state.compileCache = !!Module.getCompileCacheDir?.()
const exercise = async () => {
  const win = OriginalWindow.getAllWindows().find(w => w.getTitle() === '闪记')
  const scriptRoot = __dirname
  const { summarizeAnimationWindows } = await import(require('node:url').pathToFileURL(path.join(scriptRoot, 'perf-animation.mjs')).href)
  await win.webContents.executeJavaScript(`const summarizeAnimationWindows = ${summarizeAnimationWindows.toString()};\n`
    + fs.readFileSync(path.join(scriptRoot, 'perf-renderer.mjs'), 'utf8'))
  await win.webContents.executeJavaScript('window.perfBenchHarness.settle()')
  save('scenes-start')
  const scenes = await win.webContents.executeJavaScript('window.perfBenchHarness.scenarios(5, false)')
  state.scenes = scenes.map(s => ({ name: s.name, durationMs: s.durationMs }))
  if (scenes.length !== 55) throw new Error(`Incomplete interaction probe: ${scenes.length}`)
  save('scenes-complete')
  quit()
}
// The regression workload from nodejs/node#61999, restricted to loopback.
// This is an opt-in native-runtime diagnostic, not a normal startup workload.
const platformProbe = async () => {
  const server = require('node:http').createServer((_req, res) => {
    res.writeHead(302, { Location: '/' }); res.end()
  })
  await new Promise((accept, reject) => {
    server.once('error', reject); server.listen(0, '127.0.0.1', accept)
  })
  try {
    await fetch(`http://127.0.0.1:${server.address().port}/`)
    throw new Error('Native regression probe did not hit the redirect limit')
  } catch (error) {
    if (!String(error?.cause?.message).includes('redirect count exceeded')) throw error
    state.platformProbe = { redirectLimit: true }
  } finally {
    server.closeAllConnections()
    await new Promise((accept, reject) => server.close(error => error ? reject(error) : accept()))
  }
  save('platform-probe-complete'); quit()
}
app.whenReady().then(() => {
  const timer = setInterval(() => {
    if (['startup', 'version'].includes(state.mode) && state.firstPaint && state.fullCheck) { clearInterval(timer); quit() }
    if (state.mode === 'background' && state.timing?.marks.some(m => m.name === 'main.background-end')) { clearInterval(timer); quit() }
    if (state.mode === 'paint' && state.firstPaint) { clearInterval(timer); quit() }
    if (state.mode === 'interactions' && state.firstPaint && desktop.stats.stub['tray.create']) {
      clearInterval(timer); void exercise().catch(fail)
    }
    if (state.mode === 'platform' && state.firstPaint && state.fullCheck) {
      clearInterval(timer); void platformProbe().catch(fail)
    }
  }, 5)
  timer.unref()
})
schedule(() => fail('Exit probe timed out'), state.mode === 'interactions' ? 150000 : 45000).unref()
