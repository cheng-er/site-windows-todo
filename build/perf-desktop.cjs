/* Only loaded by the isolated benchmark bootstrap, never by product code. */
const { EventEmitter } = require('node:events')
const { readFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { resolve, relative, isAbsolute, join } = require('node:path')

exports.guardDesktop = (electron, userData, env) => {
  const root = resolve(env.PERF_BENCH_ROOT || '')
  const rel = relative(resolve(tmpdir()), root)
  let marked = false
  try { marked = readFileSync(join(root, '.perf-isolated'), 'utf8') === 'perf benchmark only' } catch {}
  if (!env.PERF_BENCH_ROOT || !rel || rel.startsWith('..') || isAbsolute(rel)
    || resolve(userData) !== join(root, 'appData', '工程记录-dev') || !marked) {
    throw new Error('Refusing desktop stubs outside an isolated benchmark')
  }
  const stats = { real: { notification: 0, tray: 0, shortcut: 0 }, realSemantics: 'blocked-native-api-attempts', stub: {} }
  const count = name => { stats.stub[name] = (stats.stub[name] || 0) + 1 }
  // Do not leave the raw desktop APIs on the stub namespace's prototype. A bypass
  // is counted at that boundary and fails before an OS call can create any UI.
  const blocked = kind => {
    function nativeAttempt() {
      stats.real[kind]++
      throw new Error(`Native desktop API blocked: ${kind}`)
    }
    return new Proxy(nativeAttempt, { get: () => nativeAttempt })
  }
  const descriptors = Object.getOwnPropertyDescriptors(electron)
  for (const [name, kind] of [['Notification', 'notification'], ['Tray', 'tray'], ['globalShortcut', 'shortcut']]) {
    descriptors[name] = { value: blocked(kind) }
  }
  const nativeBoundary = Object.create(null, descriptors)
  class Notification extends EventEmitter {
    static isSupported() { count('notification.isSupported'); return true }
    constructor() { super(); count('notification.create') }
    show() { count('notification.show') }
    close() { count('notification.close') }
  }
  class Tray extends EventEmitter {
    constructor() { super(); count('tray.create') }
    setToolTip() { count('tray.setToolTip') }
    setImage() { count('tray.setImage') }
    popUpContextMenu() { count('tray.popUpContextMenu') }
    destroy() { count('tray.destroy'); this.removeAllListeners() }
  }
  const shortcuts = new Set()
  const globalShortcut = {
    register(accelerator) { count('shortcut.register'); shortcuts.add(accelerator); return true },
    isRegistered(accelerator) { count('shortcut.isRegistered'); return shortcuts.has(accelerator) },
    unregister(accelerator) { count('shortcut.unregister'); shortcuts.delete(accelerator) },
    unregisterAll() { count('shortcut.unregisterAll'); shortcuts.clear() },
  }
  const api = Object.create(nativeBoundary)
  Object.defineProperties(api, {
    Notification: { value: Notification }, Tray: { value: Tray }, globalShortcut: { value: globalShortcut },
  })
  return { api, stats, assertQuiet() {
    if (Object.values(stats.real).some(n => n !== 0)) throw new Error('Native desktop API was called')
  } }
}
