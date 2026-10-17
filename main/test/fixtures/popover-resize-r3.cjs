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
    win = new BrowserWindow({ width: 1280, height: 800, frame: false, show: false,
      alwaysOnTop: false, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
    await win.loadFile(path.join(dir, 'index.html'))
    await win.webContents.insertCSS('*,*::before,*::after{animation:none!important;transition:none!important}')
    const js = s => win.webContents.executeJavaScript(s)
    const settle = () => js('new Promise(r => setTimeout(r, 100))')
    const measure = () => js(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => {
      const el = document.querySelector('.popover,.ctx-menu'), r = el.getBoundingClientRect(), style = getComputedStyle(el)
      resolve({ viewport: [innerWidth, innerHeight], left: r.left, top: r.top, right: r.right, bottom: r.bottom,
        width: r.width, height: r.height, padding: style.padding, border: style.borderWidth,
        maxHeight: el.style.maxHeight, sameInstance: el === window.mountedPopover, focusInside: el.contains(document.activeElement),
        anchorLeft: document.getElementById('live-anchor').getBoundingClientRect().left,
        anchorRight: document.getElementById('live-anchor').getBoundingClientRect().right })
    })))`)
    const rows = []
    for (const mode of ['filter', 'date', 'row', 'batch']) {
      win.setSize(1280, 800); await settle()
      await js(`openGeometry('${mode}',1280,800);window.mountedPopover=document.querySelector('.popover,.ctx-menu')`)
      const before = await measure()
      win.setSize(1024, 640); await settle()
      await js("window.dispatchEvent(new Event('resize'))")
      const after = await measure()
      rows.push({ mode, kind: 'resize', hidden: !win.isVisible(), before, after })
    }
    for (const mode of ['filter', 'date']) {
      await js(`openGeometry('${mode}',512,320);window.mountedPopover=document.querySelector('.popover,.ctx-menu')`)
      const before = await measure()
      await js('updateAnchorSame()')
      const after = await measure()
      rows.push({ mode, kind: 'same-anchor', hidden: !win.isVisible(), before, after })
    }
    for (const mode of ['filter', 'date']) {
      win.setSize(1280, 800); await settle()
      await js(`openLiveGeometry('${mode}');window.mountedPopover=document.querySelector('.popover')`)
      const before = await measure()
      win.setSize(1024, 640); await settle()
      await js("window.dispatchEvent(new Event('resize'))")
      const after = await measure()
      rows.push({ mode, kind: 'live-anchor', hidden: !win.isVisible(), before, after })
    }
    fs.writeFileSync(path.join(dir, 'geometry.json'), JSON.stringify(rows, null, 2))
    win.destroy(); clearTimeout(watchdog); app.exit(0)
  } catch (error) {
    console.error(error.stack)
    if (win) win.destroy()
    clearTimeout(watchdog); app.exit(1)
  }
})
