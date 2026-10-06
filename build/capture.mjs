/* 隔离验收驱动 —— 免安装产物 + CDP
 *
 * 用法：
 *   node build/capture.mjs --exe "release\win-unpacked\工程记录.exe" ^
 *       --user-data <隔离目录> --out <截图目录> [--seed] [--steps <json>] [--capture]
 * --capture：启动前用 main inspector 核实路径，直接调用本进程登记的随手记回调（不按全局快捷键）。
 * 步骤可用 mainEval、waitText、desktopShot；后者在自建纯色背景上截真实桌面小窗。
 *
 * 做什么：
 *   1. --seed 时先跑 seed-fixture.mjs 造合成库；
 *   2. 用 --user-data-dir 起免安装 exe，打印并核对实际解析的 userData 路径；
 *   3. 走 --remote-debugging-port 连 CDP，执行步骤脚本（点击/按键/截图/调窗）；
 *   4. 结束时不杀进程——用页面里的 window.api.quit() 走正常退出路径，
 *      让 main 有机会把窗口状态落盘（M6 验收需要这个路径是真的）。
 *
 * 隔离保证来自打包态：isPackaged 时 main 不覆盖 userData，--user-data-dir 生效。
 * 开发态（electron .）会强制指到 工程记录-dev，本脚本不走那条路。
 */

import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const args = {}
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i]
  if (a.startsWith('--')) {
    const k = a.slice(2)
    if (k === 'seed' || k === 'capture' || k === 'fail-fast') { args[k] = true; continue }
    args[k] = process.argv[++i]
  }
}
const exe = resolve(args.exe ?? join(ROOT, 'release', 'win-unpacked', '工程记录.exe'))
const userData = resolve(args['user-data'] ?? join(ROOT, 'release-pack-verify', 'ud-capture'))
const outDir = resolve(args.out ?? join(ROOT, '设计', '桌面体验打磨-证据', 'after'))
const stepsFile = args.steps ? resolve(args.steps) : join(ROOT, 'build', 'capture-steps.json')

if (!existsSync(exe)) { console.error(`找不到可执行文件: ${exe}`); process.exit(1) }
mkdirSync(outDir, { recursive: true })

if (args.seed) {
  const r = spawnSync(process.execPath, [join(ROOT, 'build', 'seed-fixture.mjs'), userData], { stdio: 'inherit' })
  if (r.status !== 0) process.exit(r.status ?? 1)
}

const steps = JSON.parse(readFileSync(stepsFile, 'utf8'))

const connect = async url => {
  const socket = new WebSocket(url), callbacks = new Map(), events = new Map(); let serial = 0
  await new Promise((res, rej) => { socket.addEventListener('open', res, { once: true }); socket.addEventListener('error', rej, { once: true }) })
  socket.addEventListener('message', ev => {
    const message = JSON.parse(ev.data)
    if (message.id) { callbacks.get(message.id)?.(message); callbacks.delete(message.id) }
    else { events.get(message.method)?.(message.params); events.delete(message.method) }
  })
  return { close: () => socket.close(), event: method => new Promise(res => events.set(method, res)),
    send: (method, params = {}) => new Promise((res, rej) => {
      const id = ++serial; callbacks.set(id, r => r.error ? rej(new Error(r.error.message)) : res(r.result))
      socket.send(JSON.stringify({ id, method, params }))
    }) }
}

let activePage
let activePageUrl = 'capture.html'

/* ── 启动：解析 CDP 端口 ── */
const child = spawn(exe, [
  ...(args.capture ? ['--inspect-brk=127.0.0.1:0'] : []),
  `--user-data-dir=${userData}`,
  '--remote-debugging-port=0',
  '--no-first-run',
  '--disable-features=msEdgeSpellChecker',
], { stdio: ['ignore', 'pipe', 'pipe'] })

let stderr = ''
child.stderr.on('data', c => { stderr += c })
const endpoint = async pattern => {
  const start = Date.now()
  while (Date.now() - start < 20000) {
    const match = pattern.exec(stderr)
    if (match) return match[1]
    if (child.exitCode !== null) throw new Error(`应用提前退出 ${child.exitCode}`)
    await new Promise(r => setTimeout(r, 100))
  }
  throw new Error('调试端口超时')
}
let main = null
if (args.capture) {
  try {
    main = await connect(await endpoint(/Debugger listening on (ws:\/\/\S+)/))
    await main.send('Debugger.enable')
    const paused = main.event('Debugger.paused')
    await main.send('Runtime.runIfWaitingForDebugger')
    const pause = await paused
    const r = await main.send('Debugger.evaluateOnCallFrame', { callFrameId: pause.callFrames[0].callFrameId, returnByValue: true,
      expression: `(() => { const e = require('electron'); globalThis.__captureElectron = e; return { packaged: e.app.isPackaged, userData: e.app.getPath('userData'), dbPath: require('node:path').join(e.app.getPath('userData'), 'data.db') } })()` })
    const pre = r.result?.value
    console.log(`启动前隔离核对: ${JSON.stringify(pre)}`)
    if (!pre?.packaged || resolve(pre.userData).toLowerCase() !== userData.toLowerCase() || resolve(pre.dbPath).toLowerCase() !== join(userData, 'data.db').toLowerCase()) throw new Error('启动前隔离失败')
    await main.send('Debugger.evaluateOnCallFrame', { callFrameId: pause.callFrames[0].callFrameId,
      expression: `(() => { const g = __captureElectron.globalShortcut, register = g.register.bind(g); globalThis.__captureCallbacks = new Map(); g.register = (key, callback) => { __captureCallbacks.set(key, callback); return register(key, callback) } })()` })
    await main.send('Debugger.resume')
  } catch (e) { child.kill(); throw e }
}

const wsUrl = await endpoint(/DevTools listening on (ws:\/\/\S+)/)

const port = new URL(wsUrl).port
console.log(`CDP 端口 ${port}`)

/* ── CDP 客户端 ── */
const pageInfo = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
  .then(list => list.find(t => t.type === 'page'))
if (!pageInfo) { child.kill(); throw new Error('没有找到页面 target') }

let mid = 0
const pending = new Map()
const ws = new WebSocket(pageInfo.webSocketDebuggerUrl)
await new Promise(r => { ws.addEventListener('open', r, { once: true }) })
ws.addEventListener('message', ev => {
  const m = JSON.parse(ev.data)
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) }
})
let send = (method, params = {}) => new Promise((res, rej) => {
  const id = ++mid
  pending.set(id, m => m.error ? rej(new Error(`${method}: ${m.error.message}`)) : res(m.result))
  ws.send(JSON.stringify({ id, method, params }))
})

/* Electron 的 CDP 不提供 Browser 域（getWindowForTarget/setWindowBounds 都没有）。
 * 窗口尺寸改用真实 OS 调用：user32 MoveWindow / ShowWindow。
 * 这也更贴近验收目标——main 里的 resize/move/maximize 监听器收到的
 * 必须是真的窗口事件，而不是渲染层仿真。 */
const setBounds = (bounds) => {
  const ps = bounds.windowState === 'maximized'
    ? `[C.W32]::ShowWindow($h, 3) | Out-Null`
    : bounds.windowState === 'normal'
      ? `[C.W32]::ShowWindow($h, 9) | Out-Null`
      : `[C.W32]::MoveWindow($h, ${bounds.left ?? 80}, ${bounds.top ?? 40}, ${bounds.width}, ${bounds.height}, $true) | Out-Null`
  const script = `
Add-Type -Name W32 -Namespace C -MemberDefinition '[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool MoveWindow(System.IntPtr h,int x,int y,int w,int h2,bool r);[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool ShowWindow(System.IntPtr h,int n);' -ErrorAction SilentlyContinue
$p = Get-Process | Where-Object { $_.MainWindowTitle -eq '闪记' } | Select-Object -First 1
if (-not $p) { Write-Error '窗口不存在'; exit 1 }
$h = $p.MainWindowHandle
${ps}
`
  const r = spawnSync('powershell', ['-NoProfile', '-Command', script], { stdio: 'pipe' })
  if (r.status !== 0) throw new Error(`调窗失败: ${String(r.stderr).slice(0, 200)}`)
}

await send('Page.enable')
await send('Runtime.enable')

/* 核对实际 userData：问 main 要 dbPath，必须落在隔离目录里。 */
const checkPath = async () => {
  const r = await send('Runtime.evaluate', {
    expression: `window.api ? window.api.request('app.startupStatus', {}).then(e => e.ok ? e.value.dbPath : 'ERR:' + e.code) : Promise.resolve('NO_BRIDGE')`,
    awaitPromise: true, returnByValue: true,
  })
  return r.result?.value
}
let dbPath = ''
for (let i = 0; i < 40; i++) {
  dbPath = await checkPath().catch(() => '')
  if (typeof dbPath === 'string' && dbPath.endsWith('data.db')) break
  await new Promise(r => setTimeout(r, 400))
}
console.log(`实际数据文件: ${dbPath}`)
if (typeof dbPath !== 'string' || !dbPath.toLowerCase().startsWith(userData.toLowerCase())) {
  console.error(`✗ 隔离失败：数据文件不在 ${userData} 之下`)
  child.kill(); process.exit(1)
}
console.log('✓ userData 隔离已核实')

const mainEval = async expression => {
  if (!main) throw new Error('mainEval 需要 --capture')
  const r = await main.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
  return r.result?.value
}
if (args.capture) {
  const settings = await send('Runtime.evaluate', { expression: "window.api.request('capture.settings', {}).then(e => e.value)", awaitPromise: true, returnByValue: true })
  await mainEval(`(() => {
    for (const w of __captureElectron.BrowserWindow.getAllWindows()) w.hide();
    const cb = __captureCallbacks.get(${JSON.stringify(settings.result.value.accelerator)}); if (!cb) throw Error('没有随手记回调'); cb(); return true;
  })()`)
  let target
  for (let i = 0; i < 60; i++) {
    target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(t => t.url.includes('capture.html'))
    if (target) break
    await new Promise(r => setTimeout(r, 100))
  }
  if (!target) { child.kill(); throw Error('未建随手记窗口') }
  ws.close()
  const capture = await connect(target.webSocketDebuggerUrl)
  activePage = capture
  send = capture.send
  await send('Page.enable'); await send('Runtime.enable')
}

const evalJs = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (r.exceptionDetails) throw new Error(`页面内执行失败: ${JSON.stringify(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)}`)
  return r.result?.value
}
const sleep = ms => new Promise(r => setTimeout(r, ms))

const exists = sel => evalJs(`!!document.querySelector(${JSON.stringify(sel)})`)
const waitSel = async (sel, timeout = 15_000) => {
  const t0 = Date.now()
  while (Date.now() - t0 < timeout) {
    if (await exists(sel)) return true
    await sleep(250)
  }
  return false
}
const clickSel = sel => evalJs(`(() => {
  const el = document.querySelector(${JSON.stringify(sel)})
  if (!el) return false
  el.scrollIntoView({ block: 'nearest' }); el.click(); return true
})()`)
const clickText = (text, within) => evalJs(`(() => {
  const root = ${within ? `document.querySelector(${JSON.stringify(within)})` : 'document'}
  if (!root) return false
  const els = [...root.querySelectorAll('button, [role="option"], summary, input[type="checkbox"], .nav-item')]
  const el = els.find(e => e.textContent.trim() === ${JSON.stringify(text)} || e.textContent.trim().startsWith(${JSON.stringify(text)}))
  if (!el) return false
  const target = el.closest('button') ?? el
  target.scrollIntoView({ block: 'nearest' }); target.click(); return true
})()`)
const clickRowText = text => evalJs(`(() => {
  const row = [...document.querySelectorAll('.row[data-item-id]')]
    .find(r => r.textContent.includes(${JSON.stringify(text)}))
  if (!row) return false
  row.scrollIntoView({ block: 'nearest' }); row.click(); return true
})()`)
const ctxRowText = text => evalJs(`(() => {
  const row = [...document.querySelectorAll('.row[data-item-id]')]
    .find(r => r.textContent.includes(${JSON.stringify(text)}))
  if (!row) return false
  const r = row.getBoundingClientRect()
  row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 80, clientY: r.top + 8 }))
  return true
})()`)
const typeText = (sel, text) => evalJs(`(() => {
  const el = document.querySelector(${JSON.stringify(sel)})
  if (!el) return false
  el.focus()
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
  setter.call(el, ${JSON.stringify(text)})
  el.dispatchEvent(new Event('input', { bubbles: true }))
  return true
})()`)
const shot = async name => {
  const r = await send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(join(outDir, `${name}.png`), Buffer.from(r.data, 'base64'))
  console.log(`  📷 ${name}.png`)
}
const desktopShot = async name => {
  await mainEval(`globalThis.__captureBackdrop?.hide()`)
  const bounds = await mainEval(`(() => { const w = __captureElectron.BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('capture.html')); return w.getBounds() })()`)
  const destination = join(outDir, `${name}.png`).replaceAll("'", "''")
  const backdropPath = join(outDir, 'backdrop.ps1')
  writeFileSync(backdropPath, `Add-Type -AssemblyName System.Windows.Forms; $taskDummy = New-Object System.Windows.Forms.Form; $taskDummy.ShowInTaskbar=$false; $taskDummy.Show(); $taskDummy.Hide(); $taskDummy.Dispose(); $taskForm = New-Object System.Windows.Forms.Form; $taskForm.Text='P2C Isolated Backdrop'; $taskForm.FormBorderStyle='None'; $taskForm.StartPosition='Manual'; $taskForm.Location=New-Object System.Drawing.Point(${bounds.x - 40},${bounds.y - 40}); $taskForm.Size=New-Object System.Drawing.Size(${bounds.width + 80},${bounds.height + 80}); $taskForm.BackColor=[System.Drawing.Color]::FromArgb(46,110,115); $taskForm.TopMost=$true; $taskForm.ShowInTaskbar=$false; $taskForm.Add_Shown({[Console]::WriteLine('BACKDROP_READY')}); [System.Windows.Forms.Application]::Run($taskForm)`)
  const backdrop = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', backdropPath], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  await new Promise((res, rej) => {
    const timer = setTimeout(() => { backdrop.kill(); rej(Error('纯色背景未就绪')) }, 5000)
    backdrop.stdout.on('data', c => { if (String(c).includes('BACKDROP_READY')) { clearTimeout(timer); res() } })
    backdrop.stderr.on('data', c => { clearTimeout(timer); backdrop.kill(); rej(Error(String(c))) })
    backdrop.on('exit', code => { clearTimeout(timer); if (code) rej(Error(`背景退出 ${code}`)) })
  })
  await mainEval(`(() => { const w=__captureElectron.BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes('capture.html')); w.show(); w.moveTop(); w.focus(); return { bounds:w.getBounds(),visible:w.isVisible(),focused:w.isFocused()} })()`)
  await sleep(150)
  const ps = `Add-Type -AssemblyName System.Drawing; $taskBitmap = New-Object System.Drawing.Bitmap(${bounds.width + 40}, ${bounds.height + 40}); $taskGraphics = [System.Drawing.Graphics]::FromImage($taskBitmap); $taskGraphics.CopyFromScreen(${bounds.x - 20}, ${bounds.y - 20}, 0, 0, $taskBitmap.Size); $taskBitmap.Save('${destination}'); [Console]::WriteLine($taskBitmap.GetPixel(0,0).ToString()); $taskGraphics.Dispose(); $taskBitmap.Dispose()`
  const r = spawnSync('powershell', ['-NoProfile', '-Command', ps], { windowsHide: true })
  backdrop.kill()
  if (r.status !== 0) throw new Error(String(r.stderr))
  console.log(`  真实桌面 ${name}.png 背景 ${String(r.stdout).trim()}`)
}
const key = async (k, code = k, modifiers = 0) => {
  if (args.capture && activePageUrl === 'capture.html') await mainEval(`(() => { const w=__captureElectron.BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes('capture.html')); w.show(); w.focus() })()`)
  const codes = { Escape: 27, ArrowDown: 40, ArrowUp: 38, Home: 36, End: 35, Enter: 13, Tab: 9 }
  const vk = codes[k] ?? (/^\d$/.test(k) ? k.charCodeAt(0) : 0)
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, modifiers, windowsVirtualKeyCode: vk, ...(k === 'Enter' ? { text: '\r', unmodifiedText: '\r' } : {}) })
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, modifiers, windowsVirtualKeyCode: vk })
}

/* ── 跑步骤 ── */
let failures = 0
for (const [i, step] of steps.entries()) {
  const label = Object.keys(step).filter(k => k !== 'optional' && k !== 'ifSel')[0]
  try {
    if (step.ifSel && !(await exists(step.ifSel))) { console.log(`  ⤼ ${i}: 跳过（无 ${step.ifSel}）`); continue }
    let ok = true
    if (step.waitSel) ok = await waitSel(step.waitSel)
    else if (step.sleep) await sleep(step.sleep)
    else if (step.click) ok = await clickSel(step.click)
    else if (step.clickText) ok = await clickText(step.clickText, step.within)
    else if (step.clickRowText) ok = await clickRowText(step.clickRowText)
    else if (step.ctxRowText) ok = await ctxRowText(step.ctxRowText)
    else if (step.type) ok = await typeText(step.type.sel ?? step.type, step.type.text ?? '')
    else if (step.shot) await shot(step.shot)
    else if (step.desktopShot) await desktopShot(step.desktopShot)
    else if (step.mainEval) console.log(`  main → ${JSON.stringify(await mainEval(step.mainEval))}`)
    else if (step.page) {
      let target
      const start = Date.now()
      while (Date.now() - start < 15000) {
        target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(t => t.url.includes(step.page))
        if (target) break
        await sleep(50)
      }
      if (!target) throw Error(`未找到页面 ${step.page}`)
      activePage?.close(); activePage = await connect(target.webSocketDebuggerUrl); send = activePage.send
      activePageUrl = step.page
      await send('Page.enable'); await send('Runtime.enable')
    }
    else if (step.mouse) await send('Input.dispatchMouseEvent', step.mouse)
    else if (step.waitText) {
      const start = Date.now(); ok = false
      while (Date.now() - start < 15000) {
        if (await evalJs(`document.body.textContent.includes(${JSON.stringify(step.waitText)})`)) { ok = true; break }
        await sleep(50)
      }
    }
    else if (step.bounds) await setBounds(step.bounds)
    else if (step.windowState) await setBounds({ windowState: step.windowState })
    else if (step.key) await key(step.key, step.code ?? step.key, step.modifiers ?? 0)
    else if (step.eval) console.log(`  eval → ${JSON.stringify(await evalJs(step.eval))}`)
    else if (step.quit) { await evalJs("window.api && window.api.request('app.quit', {})"); await sleep(300); continue }
    if (!ok && !step.optional) { failures++; console.error(`  ✗ ${i}: ${label} 未命中`) }
    else if (!ok) console.log(`  ⤼ ${i}: ${label} 未命中（可选）`)
  } catch (e) {
    if (step.optional) console.log(`  ⤼ ${i}: ${label} 跳过（${e.message}）`)
    else { failures++; console.error(`  ✗ ${i}: ${label} → ${e.message}`) }
  }
  if (failures && args['fail-fast']) break
}

if (failures) console.error(`\n${failures} 个步骤失败`)
else console.log('\n全部步骤完成')

/* 若步骤里没要求 quit，也尽量走正常退出 */
main?.close()
try {
  await Promise.race([
    evalJs("window.api && window.api.request('app.quit', {})"),
    sleep(3000),
  ])
} catch { /* 页面可能已关 */ }
/* 等进程真的退掉，再读落盘状态 */
await Promise.race([new Promise(r => child.on('exit', r)), sleep(6000)])
try { child.kill() } catch { /* 已退 */ }

const uiStatePath = join(userData, 'ui-state.json')
if (existsSync(uiStatePath)) {
  console.log(`\nui-state.json:\n${readFileSync(uiStatePath, 'utf8')}`)
} else {
  console.log('\n（无 ui-state.json）')
}
process.exit(failures ? 2 : 0)
