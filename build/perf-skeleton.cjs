/* Isolated offscreen geometry comparison; no screenshots and no product database. */
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const root = path.resolve(process.env.PERF_SKELETON_ROOT || '')
const relative = path.relative(os.tmpdir(), root)
if (!relative || relative.startsWith('..') || path.isAbsolute(relative) || !fs.existsSync(path.join(root, '.skeleton-isolated'))) throw new Error('Missing isolated temporary profile')
for (const name of ['appData', 'userData', 'sessionData']) {
  const dir = path.join(root, name); fs.mkdirSync(dir, { recursive: true }); app.setPath(name, dir)
}
const repo = path.resolve(__dirname, '..')
const source = fs.readFileSync(path.join(repo, 'app/index.html'), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '').replace(/<link[^>]*>/g, '')
const built = fs.readFileSync(path.join(repo, 'dist/renderer/index.html'), 'utf8')
const styles = [...built.matchAll(/href="\.\/([^"\s]+\.css)"/g)].map(match => fs.readFileSync(path.join(repo, 'dist/renderer', match[1]), 'utf8')).join('\n')
const snapshot = `Array.from(document.querySelectorAll('.startup-skel,.side,.side-tb,.side-tb b,.work,.maincol,.tb,.sheet,.skel-side i,.skeleton i')).map(el => {
  const r=el.getBoundingClientRect(), s=getComputedStyle(el);
  return { tag:el.tagName, class:el.className, x:r.x,y:r.y,width:r.width,height:r.height,
    color:s.color,background:s.backgroundColor,border:s.borderRightWidth,radius:s.borderRadius,font:el.tagName==='B'?s.font:null };
})`
const checks = []
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, focusable: false, skipTaskbar: true,
    webPreferences: { offscreen: true, contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false } })
  win.on('show', () => { throw new Error('Window became visible') })
  win.on('focus', () => { throw new Error('Window acquired focus') })
  for (const width of [1440, 1280, 1100]) {
    win.setContentSize(width, 900)
    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(source))
    const before = await win.webContents.executeJavaScript(snapshot)
    await win.webContents.executeJavaScript(`document.querySelector('#static-startup style').remove();
      document.querySelector('#static-startup').removeAttribute('id');
      const css=document.createElement('style');css.textContent=${JSON.stringify(styles)};document.head.append(css);`)
    const after = await win.webContents.executeJavaScript(snapshot)
    const differences = before.flatMap((item, i) => Object.keys(item).filter(k => item[k] !== after[i][k]).map(k => ({ node: i, key: k, before: item[k], after: after[i][k] })))
    checks.push({ width, elements: before.length, differences })
    if (win.isVisible() || win.isFocused()) throw new Error('Window visibility invariant failed')
  }
  const ok = checks.every(c => !c.differences.length)
  fs.writeFileSync(path.join(root, 'result.json'), JSON.stringify({ ok, checks }, null, 2))
  console.log(JSON.stringify({ ok, checks }))
  app.exit(ok ? 0 : 1)
}).catch(error => { console.error(error); app.exit(1) })
