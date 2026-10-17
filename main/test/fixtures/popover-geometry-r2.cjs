require('./no-native-errors.cjs')
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const dir = process.argv[2]
const data = path.join(dir, 'app-data')
fs.mkdirSync(data)
for (const name of ['appData', 'userData', 'sessionData']) app.setPath(name, data)
app.commandLine.appendSwitch('force-device-scale-factor', '1')
const watchdog = setTimeout(() => app.exit(3), 60000)
app.whenReady().then(async () => {
  let win
  try {
    win = new BrowserWindow({ width: 1024, height: 640, frame: false, show: false,
      alwaysOnTop: false, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
    await win.loadFile(path.join(dir, 'index.html'))
    await win.webContents.insertCSS('*,*::before,*::after{animation:none!important;transition:none!important}')
    const rows = []
    for (const mode of ['filter', 'row', 'batch', 'date']) {
      for (const [edge, left, top] of [['left', 0, 320], ['right', 1024, 320], ['top', 512, 0], ['bottom', 512, 640]]) {
        await win.webContents.executeJavaScript(`openGeometry(${JSON.stringify(mode)},${left},${top})`)
        const geometry = await win.webContents.executeJavaScript(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => {
          const el = document.querySelector('.popover,.ctx-menu')
          const rect = el.getBoundingClientRect(), style = getComputedStyle(el)
          resolve({ viewport: [innerWidth, innerHeight], left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
            width: rect.width, height: rect.height, boxSizing: style.boxSizing, padding: style.padding,
            border: style.borderWidth, offsetWidth: el.offsetWidth, offsetHeight: el.offsetHeight })
        })))`)
        rows.push({ mode, edge, hidden: !win.isVisible(), ...geometry })
      }
    }
    fs.writeFileSync(path.join(dir, 'geometry.json'), JSON.stringify(rows, null, 2))
    win.destroy()
    clearTimeout(watchdog)
    app.exit(0)
  } catch (error) {
    console.error(error.stack)
    if (win) win.destroy()
    clearTimeout(watchdog)
    app.exit(1)
  }
})
