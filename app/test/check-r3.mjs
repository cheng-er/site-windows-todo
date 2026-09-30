/* 打包实机复验：node app/test/check-r3.mjs <sol-时间目录> <before|after>
 * 从临时目录启动 work/release/win-unpacked/工程记录.exe；独立 userData；
 * 在主程序执行前核实 dbPath，再经 IPC 确认 READY。只对本应用送真实鼠标/键盘事件。
 * 两尺寸×两主题×索引两态×模板两态×两个菜单；保存 JSON 和本软件窗口截图。
 * 修前离屏项跳过点击，不用 DOM.click() 或滚动不可见菜单制造操作成功。
 */
import fs from 'node:fs'
import path from 'node:path'
import net from 'node:net'
import crypto from 'node:crypto'
import { spawn } from 'node:child_process'

const root = path.resolve(process.argv[2] ?? '')
const tag = process.argv[3]
if (!/^sol-\d[\w-]*$/i.test(path.basename(root)) || !root.replaceAll('\\', '/').toLowerCase().startsWith('d:/ccswitch/claude/agent-tmp/uifix/') || !['before', 'after'].includes(tag)) {
  throw Error('用法：node app/test/check-r3.mjs D:/CCSwitch/claude/agent-tmp/uifix/sol-<时间> before|after')
}
const exe = path.join(root, 'work/release/win-unpacked/工程记录.exe')
const ud = path.join(root, `ud-${tag}-${Date.now()}`)
if (!fs.existsSync(exe) || fs.existsSync(ud)) throw Error('需要打包产物和全新 userData，拒绝复用现有库')
const rendererPort = Number(process.env.R3_RENDERER_PORT ?? 9661)
const mainPort = Number(process.env.R3_MAIN_PORT ?? 9662)
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
const save = (name, value) => fs.writeFileSync(path.join(root, `${name}-${tag}.json`), JSON.stringify(value, null, 2))
const normalized = p => path.resolve(p).toLowerCase()
const report = { tag, rows: [], regressions: [], bad: [], interactions: 0 }
let child, c, m

async function until(read, accept = value => value, timeout = 7000) {
  const end = Date.now() + timeout
  let value
  do { value = await read(); if (accept(value)) return value; await wait(30) } while (Date.now() < end)
  throw Error(`等待状态超时：${JSON.stringify(value)}`)
}
async function free(port) {
  await new Promise((resolve, reject) => {
    const socket = net.connect({ port, host: '127.0.0.1' })
    socket.once('connect', () => { socket.destroy(); reject(Error(`端口 ${port} 已占用，拒绝接入别的进程`)) })
    socket.once('error', err => { if (err.code === 'ECONNREFUSED') resolve(); else reject(err) })
  })
}
async function connect(port, main = false) {
  const list = await until(async () => {
    try { return await (await fetch(`http://127.0.0.1:${port}/json/list`)).json() } catch { return [] }
  }, list => list.some(t => main || (t.type === 'page' && t.url.includes('index.html'))))
  const target = main ? list[0] : list.find(t => t.type === 'page' && t.url.includes('index.html'))
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
  let id = 0
  const pending = new Map(), events = new Map()
  ws.onmessage = e => {
    const msg = JSON.parse(e.data)
    if (msg.id) { pending.get(msg.id)?.(msg); pending.delete(msg.id) }
    else if (events.has(msg.method)) { events.get(msg.method)(msg.params); events.delete(msg.method) }
  }
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const n = ++id
    pending.set(n, msg => msg.error ? reject(Error(JSON.stringify(msg.error))) : resolve(msg.result))
    ws.send(JSON.stringify({ id: n, method, params }))
  })
  const ev = async expression => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (result.exceptionDetails) throw Error(JSON.stringify(result.exceptionDetails))
    return result.result?.value
  }
  return { send, ev, event: name => new Promise(resolve => events.set(name, resolve)), close: () => ws.close() }
}
const request = async (method, params = {}) => {
  const envelope = await c.ev(`window.api.request(${JSON.stringify(method)},${JSON.stringify(params)})`)
  if (!envelope.ok) throw Error(`RPC ${method}: ${JSON.stringify(envelope)}`)
  return envelope.value
}
async function key(k, shift = false) {
  const codes = { Tab: 9, Enter: 13, Escape: 27, ArrowDown: 40, ArrowUp: 38 }
  const params = { key: k, code: k, windowsVirtualKeyCode: codes[k], modifiers: shift ? 8 : 0 }
  await c.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...params })
  if (k === 'Enter') await c.send('Input.dispatchKeyEvent', { type: 'char', text: '\r', ...params })
  await c.send('Input.dispatchKeyEvent', { type: 'keyUp', ...params })
  await wait(30)
}
async function click(selector, text, scroll = true, button = 'left') {
  const point = await c.ev(`(() => {
    const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find(el => ${text ? `el.textContent.includes(${JSON.stringify(text)})` : 'true'});
    if (!el) throw Error('没有目标：' + ${JSON.stringify(selector)});
    ${scroll ? "el.scrollIntoView({block:'center',inline:'nearest'});" : ''}
    const r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
    if (r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight) throw Error('目标不可见：' + el.textContent);
    if (!el.contains(document.elementFromPoint(x,y))) throw Error('目标被遮挡：' + el.textContent);
    return {x,y};
  })()`)
  await mouse(point, button)
}
async function mouse(point, button = 'left') {
  await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point })
  await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button, clickCount: 1 })
  await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button, clickCount: 1 })
  await wait(80)
}
async function shot(name) {
  const result = await c.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
  fs.mkdirSync(path.join(root, 'shots'), { recursive: true })
  fs.writeFileSync(path.join(root, 'shots', `${tag}-${name}.png`), Buffer.from(result.data, 'base64'))
}
const focus = () => c.ev(`({text:document.activeElement.textContent, label:document.activeElement.getAttribute('aria-label'), visible:document.activeElement.matches(':focus-visible')})`)
async function setup(w, h, theme) {
  await m.ev(`__r3E.BrowserWindow.getAllWindows().find(w=>w.getTitle()==='工程记录').setContentSize(${w},${h})`)
  await until(() => c.ev('({w:innerWidth,h:innerHeight})'), size => size.w === w && size.h === h)
  if (await c.ev('document.documentElement.dataset.theme') !== theme) await click('.top-controls .tbtn')
  await until(() => c.ev('document.documentElement.dataset.theme'), value => value === theme)
  await wait(180)
}
async function multi(on) {
  const current = await c.ev(`[...document.querySelectorAll('.sheet .tool')].some(e=>e.textContent.includes('退出多选'))`)
  if (current !== on) await click('.sheet .tool', on ? '多选' : '退出多选')
}
async function index(open) {
  const collapsed = await c.ev(`!!document.querySelector('.expand-index')`)
  if (open && collapsed) await click('.expand-index')
  if (!open && !collapsed) await click('.idx .fold')
}
async function geometry(selector = '.ctx-menu') {
  return c.ev(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)}), host = document.querySelector('.mainwrap');
    if (!el) throw Error('弹层缺失');
    const mr = host.getBoundingClientRect(), r = el.getBoundingClientRect();
    const bounds = {left:mr.left,top:mr.top,right:Math.min(mr.right-(host.offsetWidth-host.clientWidth),innerWidth),bottom:Math.min(mr.bottom,innerHeight)};
    const trigger = document.querySelector('.bbar button[aria-expanded="true"]');
    const backdrop = document.querySelector(${JSON.stringify(selector === '.ctx-menu' ? '.ctx-backdrop' : '.popover-backdrop')});
    return {viewport:{w:innerWidth,h:innerHeight},bounds,menu:r.toJSON(),trigger:trigger?.getBoundingClientRect().toJSON(),
      backdrop:backdrop?.getBoundingClientRect().toJSON(),parent:el.parentElement.tagName,
      visible:r.left>=bounds.left&&r.top>=bounds.top&&r.right<=bounds.right&&r.bottom<=bounds.bottom,
      items:[...el.querySelectorAll('button')].map(e=>({text:e.textContent,rect:e.getBoundingClientRect().toJSON()}))};
  })()`)
}

try {
  await free(rendererPort); await free(mainPort)
  const env = { ...process.env }
  for (const name of ['NODE_OPTIONS', 'SHOT', 'SHOT_APPDATA', 'SELFTEST', 'TOUR', 'SYNCCHECK', 'VITE_DEV_SERVER_URL', 'ELECTRON_RUN_AS_NODE']) delete env[name]
  for (const [name, directory] of Object.entries({ APPDATA: 'appdata', LOCALAPPDATA: 'localappdata', TEMP: 'temp', TMP: 'temp' })) {
    env[name] = path.join(root, `${directory}-${tag}`); fs.mkdirSync(env[name], { recursive: true })
  }
  child = spawn(exe, [`--inspect-brk=127.0.0.1:${mainPort}`, `--remote-debugging-port=${rendererPort}`, '--remote-debugging-address=127.0.0.1', `--user-data-dir=${ud}`], {
    cwd: root, env, windowsHide: true, stdio: ['ignore', fs.openSync(path.join(root, `app-out-${tag}.log`), 'w'), fs.openSync(path.join(root, `app-err-${tag}.log`), 'w')],
  })
  child.on('error', err => { report.bad.push(`启动失败：${err.message}`) })
  save('session', { pid: child.pid, exe, cwd: root, ud, rendererPort, mainPort, asarSha256: crypto.createHash('sha256').update(fs.readFileSync(path.join(root, 'work/release/win-unpacked/resources/app.asar'))).digest('hex') })
  m = await connect(mainPort, true)
  const paused = m.event('Debugger.paused')
  await m.send('Debugger.enable'); await m.send('Runtime.runIfWaitingForDebugger')
  const pause = await paused
  const checked = await m.send('Debugger.evaluateOnCallFrame', { callFrameId: pause.callFrames[0].callFrameId, returnByValue: true,
    expression: `(()=>{globalThis.__r3E=require('electron');const app=__r3E.app;return {packaged:app.isPackaged,userData:app.getPath('userData'),dbPath:require('node:path').join(app.getPath('userData'),'data.db'),appPath:app.getAppPath()}})()` })
  save('pre-open', checked)
  const pre = checked.result?.value
  if (!pre?.packaged || normalized(pre.userData) !== normalized(ud) || normalized(pre.dbPath) !== normalized(path.join(ud, 'data.db'))) throw Error('启动前隔离核对失败，禁止打开数据库')
  await m.send('Debugger.resume')
  c = await connect(rendererPort)
  await until(() => c.ev('!!window.api && !!document.querySelector(".rail")'))
  const startup = await request('app.startupStatus'); save('startup', startup)
  if (startup.code !== 'READY' || normalized(startup.dbPath) !== normalized(path.join(ud, 'data.db'))) throw Error(`实际 dbPath/READY 核对失败：${JSON.stringify(startup)}`)
  console.log(`${tag}: 已核实打包态及独立 dbPath ${startup.dbPath}`)
  const task = (await request('items.create', { type: 'WORK_TASK', text: 'r3 菜单待办' })).item
  const issue = (await request('items.create', { type: 'SITE_ISSUE', text: 'r3 菜单问题', category: '质量' })).item
  for (let i = 0; i < 18; i++) await request('items.create', { type: 'WORK_TASK', text: `r3 滚动样本 ${i}` })
  await c.send('Page.reload')
  await until(() => c.ev('!!document.querySelector(".rail")'))
  await click('.rail button[aria-label="全部事项"]')
  await until(() => c.ev(`!!document.querySelector('.row[data-item-id="${task.id}"]')`))

  for (const [w, h] of [[1440, 900], [1024, 640]]) for (const theme of ['light', 'dark']) for (const idx of [true, false]) for (const naming of [false, true]) {
    await setup(w, h, theme); await index(idx); await multi(false); await multi(true)
    for (const item of [task, issue]) await click(`.row[data-item-id="${item.id}"]`)
    await until(() => c.ev('document.querySelectorAll(".row.checked").length'), count => count === 2)
    if (naming) await click('.bbar button[aria-label="存为模板"]')
    for (const name of ['优先级', '改状态']) {
      const label = `${w}-${theme}-${idx ? 'index' : 'collapsed'}-${naming ? 'naming' : 'plain'}-${name}`
      const row = { label, errors: [], operations: [] }
      const check = (ok, msg) => { if (!ok) { row.errors.push(msg); report.bad.push(`${label}: ${msg}`) } }
      const trigger = `.bbar button[aria-label="${name}"]`
      const labels = name === '优先级' ? ['高', '普通'] : ['改成跟进中', '改回未处理']
      const values = name === '优先级' ? ['high', 'normal'] : ['FOLLOW_UP', 'OPEN']
      const field = name === '优先级' ? 'priority' : 'status'
      const open = async (keyboard = false) => { if (keyboard) await key('Enter'); else await click(trigger); await wait(180) }
      const closed = async () => {
        await until(() => c.ev('!document.querySelector(".ctx-menu")'))
        check((await focus()).label === name, '关闭后焦点未归还触发按钮')
      }
      const assertValue = async expected => {
        const actual = await until(async () => Promise.all([task, issue].map(item => request('items.get', { id: item.id }))), items => items.every(item => item[field] === expected))
        row.operations.push({ expected, actual: actual.map(item => ({ id: item.id, [field]: item[field] })) })
        report.interactions++
      }
      await open()
      row.geometry = await geometry()
      report.rows.push(row)
      check(row.geometry.visible, '菜单未完整显示在可见主区内')
      check(row.geometry.menu.bottom <= row.geometry.trigger.top - 5.5, '菜单未向上弹')
      check(row.geometry.backdrop.left === 0 && row.geometry.backdrop.top === 0 && row.geometry.backdrop.width === w && row.geometry.backdrop.height === h, '遮罩未覆盖窗口')
      await shot(label)
      if (row.geometry.visible) {
        check((await focus()).text === labels[0], '打开后未聚焦第一项')
        for (const [k, shift, expected] of [['ArrowDown', false, labels[1]], ['ArrowUp', false, labels[0]], ['Tab', false, labels[1]], ['Tab', false, labels[0]], ['Tab', true, labels[1]], ['Tab', true, labels[0]]]) {
          await key(k, shift); const focused = await focus()
          check(focused.text === expected && focused.visible, `${shift ? 'Shift+' : ''}${k} 的焦点/焦点圈不正确`)
          const ring = await c.ev(`(()=>{const e=document.activeElement,r=e.getBoundingClientRect(),s=getComputedStyle(e),pad=parseFloat(s.outlineWidth)+parseFloat(s.outlineOffset);return {left:r.left-pad,top:r.top-pad,right:r.right+pad,bottom:r.bottom+pad}})()`)
          const b = row.geometry.bounds
          check(ring.left >= b.left && ring.right <= b.right && ring.top >= b.top && ring.bottom <= b.bottom, '菜单项焦点圈越界')
        }
        await shot(`${label}-keyboard`)
        await key('Enter'); await closed(); await assertValue(values[0])
        await open(true); await key('Tab'); await key('Enter'); await closed(); await assertValue(values[1])
        for (const i of [0, 1]) { await open(); await click('.ctx-menu .ctx-item', labels[i], false); await closed(); await assertValue(values[i]) }
        await open(true); await key('Escape'); await closed()
        await open(); await mouse({ x: w - 24, y: 90 }); await closed()
      } else { await key('Escape'); await closed() }
      save('check-r3', report)
      console.log(`${tag}: ${label} ${row.errors.length ? 'FAIL' : 'OK'}`)
    }
  }
  if (tag === 'after') {
    for (const [w, h] of [[1440, 900], [1024, 640]]) for (const theme of ['light', 'dark']) {
      await setup(w, h, theme); await multi(false)
      for (const kind of ['filter', 'date', 'context']) {
        if (kind === 'filter') await click('.sheet button', '筛选')
        if (kind === 'date') {
          await click(`.row[data-item-id="${task.id}"]`)
          await until(() => c.ev(`!!document.querySelector('.detailpane button.pr')`))
          await click('.detailpane button.pr', '截止')
        }
        if (kind === 'context') await click(`.row[data-item-id="${task.id}"]`, undefined, true, 'right')
        await wait(180)
        const g = await geometry(kind === 'context' ? '.ctx-menu' : '.popover')
        const row = { label: `${w}-${theme}-${kind}`, geometry: g }
        if (!g.visible) report.bad.push(`${row.label}: 公共弹层越界`)
        await shot(row.label); await key('Escape')
        /* 右键也会选中事项并打开详情；每例关详情，避免下一例点击同一行反而收起它。 */
        if (await c.ev('!!document.querySelector(".detail-close")')) await click('.detail-close')
        report.regressions.push(row); save('check-r3', report)
      }
    }
  }
} catch (err) {
  report.fatal = err.stack; report.bad.push(`检查脚本异常：${err.message}`); console.error(err.stack)
} finally {
  report.summary = { matrix: report.rows.length, visible: report.rows.filter(row => row.geometry.visible).length,
    passed: report.rows.filter(row => row.errors.length === 0).length, interactions: report.interactions,
    regressions: report.regressions.length, failures: report.bad.length }
  save('check-r3', report)
  if (m && child?.pid) {
    /* 先断开主进程 inspector，再经本应用 IPC 退出，避免 inspector 关闭时的 Windows 句柄告警。 */
    m.close()
    if (c) void c.ev('window.api.request("app.quit",{})').catch(err => { report.shutdownTransportError = err.message })
  }
  if (child && child.exitCode === null) {
    await Promise.race([new Promise(resolve => child.once('exit', resolve)), wait(5000)])
    if (child.exitCode === null) { child.kill(); await wait(300) }
  }
  c?.close(); m?.close()
  save('process-exit', { pid: child?.pid, exitCode: child?.exitCode, killed: child?.killed })
  console.log(JSON.stringify(report.summary))
  process.exitCode = report.bad.length ? 1 : 0
}
