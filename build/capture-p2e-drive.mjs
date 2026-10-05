/** 会显示桌面窗口，只在设计方安排的集中实机验证时段运行（r3：合并复验2可用驱动，一轮不重跑；本轮只写不跑）。
 * 复验方自己当操作者：真实全局快捷键、真实点击/拖选/按键（SendInput），不使用调试器、CDP或任何调试协议。
 * 产品只靠 stdout 诊断（GCJL_SHOT_DEBUG=1）报阶段；界面状态用 UI Automation 读（只看产品进程）。
 * 隔离：APPDATA/LOCALAPPDATA/TEMP/TMP/userData 全在 agent-tmp\p2e\concentrated-real\iso-<时间戳>；启动前、开库前（产品自报）各核对一次 dbPath。
 * AI 只连本机回环上的假服务（只记元数据，图片缓冲随即清零）。真屏只在内存里与自绘网格比对；只输出核对计数和判定，不保存任何屏幕图像；两主题另用产品隐藏窗口capturePage。
 * RB1（S3/S4）不通过就记录现场、立即清场；通过后其余各项各自记录结果、尽量继续。独立进程170秒强制杀树，留出三分钟内清场余量。
 * 运行：node build/capture-p2e-drive.mjs --concentrated-real-validation
 */
import { spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, appendFileSync, writeFileSync, rmSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { dirname, join, resolve, relative, isAbsolute, sep } from 'node:path'
import { fileURLToPath,pathToFileURL } from 'node:url'
import { listenOnFetchSafePort } from '../core/test/safe-listen.ts'
import { checkGridBeforeSelection,createHelperRequests,cleanupDriveIsolation,inspectDriveWindows,driveInputTarget,checkedDriveInput,shotFocusVerdict,readbackSteps,ruleDraftVerdict,itemCountVerdict,originalRetainedVerdict,applyGuardError } from './capture-p2e-control.mjs'
import { seedIsolatedDb,assertSeedBusinessDay,readIsolatedItemCount, REPLICA } from './capture-p2e-seed.mjs'

export function prepareDriveIsolation(root,parentEnv={}) {
  const dir=resolve(root),userData=join(dir,'user-data'),dbPath=join(userData,'data.db')
  const inside=value=>{const p=relative(dir,resolve(value));return !!p&&p!=='..'&&!p.startsWith(`..${sep}`)&&!isAbsolute(p)}
  const env={...parentEnv,APPDATA:join(dir,'appdata'),LOCALAPPDATA:join(dir,'local'),TEMP:join(dir,'temp'),TMP:join(dir,'temp'),GCJL_SHOT_DEBUG:'1',GCJL_SHOT_DEBUG_ROOT:dir}
  for(const key of ['NODE_OPTIONS','SHOT','SHOT_APPDATA','SELFTEST','TOUR','SYNCCHECK','VITE_DEV_SERVER_URL','ELECTRON_RUN_AS_NODE'])delete env[key]
  if(![userData,dbPath,env.APPDATA,env.LOCALAPPDATA,env.TEMP,env.TMP].every(inside))throw Error('隔离路径越界')
  return {dir,userData,dbPath,env,args:[`--user-data-dir=${userData}`,'--no-first-run']}
}
export function parseShotDiagnostic(line) {
  const prefix='[capture-shot] '
  if(!line.startsWith(prefix))return null
  try{const row=JSON.parse(line.slice(prefix.length));return typeof row.stage==='string'&&Number.isInteger(row.windowId)?row:null}catch{return null}
}

const HERE = resolve(REPLICA,'..','agent-tmp','p2e','concentrated-real')
const HELPER = join(dirname(fileURLToPath(import.meta.url)),'capture-p2e-helper.ps1')
const EXE = resolve(REPLICA, 'release/win-unpacked/工程记录.exe')
const PS = 'C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe'
const OCR_TEXT = 'OCR读回第一行\nOCR读回第二行'
const HOTKEY = ['CTRL', 'ALT', 'SHIFT', 'F9']
const sleep = ms => new Promise(r => setTimeout(r, ms))
const under = (root, p) => { const r = relative(resolve(root), resolve(p)); return !!r && r !== '..' && !r.startsWith(`..${sep}`) && !isAbsolute(r) }

async function run() {
  if (!process.argv.includes('--concentrated-real-validation')) throw Error('只在设计方安排的集中实机验证时段使用 --concentrated-real-validation')
  if (!existsSync(EXE)) throw Error('需要先重新打包')
  const stamp = Date.now(), EV = join(HERE, `evidence-${stamp}`)
  const plan = prepareDriveIsolation(join(HERE, `iso-${stamp}`), process.env)
  if (existsSync(plan.dir)) throw Error('必须是全新的隔离目录')
  // 启动前核对：隔离目录在 agent-tmp\p2e\concentrated-real 下；dbPath、userData、四个环境目录都在隔离目录里；不含正式库/开发库目录名。
  const pre = { dirUnderReal: under(HERE, plan.dir), dbInDir: under(plan.dir, plan.dbPath), userDataInDir: under(plan.dir, plan.userData),
    envInDir: ['APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP'].every(k => under(plan.dir, plan.env[k])), noFormalName: !/工程记录(-dev)?[\\/]/.test(plan.dbPath.replace(/release[\\/]win-unpacked/, '')) }
  if (!Object.values(pre).every(Boolean)) throw Error('启动前隔离核对失败 ' + JSON.stringify(pre))
  mkdirSync(EV, { recursive: true })
  const R = { started: new Date().toISOString(), plan: { dir: plan.dir, dbPath: plan.dbPath }, preLaunch: pre, steps: [], items: {}, stages: [], ocr: [], text: [], privacy: [], windowChecks:[], verdict: {} }
  const log = (...a) => { const line = `[${new Date().toISOString().slice(11, 23)}] ${a.map(x => typeof x === 'string' ? x : JSON.stringify(x)).join(' ')}`; appendFileSync(join(EV, 'drive-b.log'), line + '\n'); console.log(line) }
  const save = () => writeFileSync(join(EV, 'results.json'), JSON.stringify(R, null, 1))
  log('启动前隔离核对', pre, plan.dbPath)

  /* 本地假 AI：只记元数据，不存请求体和图片。 */
  let mode = 'ok'; const waiting = new Set()
  const server = createServer((req, res) => {
    let raw = '', size = 0
    req.on('data', c => { size += c.length; if (size > 32 * 1024 * 1024) req.destroy(); else raw += c })
    req.on('end', () => {
      let body; try { body = JSON.parse(raw) } catch { res.writeHead(400); res.end(); return }
      raw = ''
      const msg = body.messages?.find(m => m.role === 'user'), img = Array.isArray(msg?.content) ? msg.content.find(c => c.type === 'image_url') : undefined
      let payload, rec
      if (img) {
        const png = Buffer.from(String(img.image_url?.url ?? '').split(',')[1] ?? '', 'base64')
        rec = { n: R.ocr.length + 1, at: new Date().toISOString().slice(11, 23), mode, width: png.length > 24 ? png.readUInt32BE(16) : 0, height: png.length > 24 ? png.readUInt32BE(20) : 0, bytes: png.length, answered: false, closedByClient: false }
        png.fill(0); R.ocr.push(rec); payload = { text: OCR_TEXT }
      } else if (body.response_format?.json_schema?.schema?.properties?.ok || body.stream) payload = { ok: true }
      else {
        let input = {}; try { input = JSON.parse(msg.content) } catch {}
        const text = String(input.text ?? '')
        const hostHeader=req.headers.host,host=Array.isArray(hostHeader)?hostHeader[0]:hostHeader??''
        R.text.push({ at: new Date().toISOString().slice(11, 23), hasOcrLine1: text.includes('OCR读回第一行'), hasOcrLine2: text.includes('OCR读回第二行'), lines: text.split('\n').filter(Boolean).length, url:`http://${host}${req.url??''}` })
        payload = { drafts: text.split('\n').filter(Boolean).map(original => ({ original, title: original.slice(0, 20), type: 'WORK_TASK', category: null, domain: 'work', planDate: null, due: null, remind: null, date: null })), duplicates: [] }
      }
      const finish = () => { waiting.delete(finish); if (res.destroyed || res.writableEnded) return; if (rec) rec.answered = true; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: JSON.stringify(payload) }, finish_reason: 'stop' }] })) }
      if (rec && mode === 'hold') { waiting.add(finish); res.on('close', () => { if (!rec.answered) rec.closedByClient = true; waiting.delete(finish) }) }
      else finish()
    })
  })

  let child, helper, deadlineProcess, closed = false, selecting = false, lastBeat = 0, gapHandled = false, regFailed = false, syncLine = false, rb1Failed = false
  const stagesSeen = []
  const requests=createHelperRequests(cmd=>{
    if(closed||!helper?.stdin.writable)throw Error('助手不可用或已结束')
    helper.stdin.write(JSON.stringify(cmd)+'\n')
  })
  let selectorHandles=[]
  const inspectWindows=(snapshot,allowedRoles=['capture'])=>{
    const result=inspectDriveWindows(snapshot.windowDetails??[],{appPid:child.pid,screens:R.helper.screens,selectorHandles,allowedRoles})
    R.windowChecks.push(result);save()
    if(!result.preflightOk){log('非预期业务窗口，停止本轮',result);stop('非预期业务窗口');throw Error('非预期业务窗口')}
    return result
  }
  const foregroundIs=(snapshot,role)=>{
    try{driveInputTarget(snapshot.foreground,{appPid:child.pid,role,selectorHandles});return true}catch{return false}
  }
  const ask=async(cmd,timeout)=>{
    if(['key','click','drag'].includes(cmd.op)){
      const fg=await requests.ask(cmd.op==='key'?{op:'fg',appPid:child.pid}:{op:'point',appPid:child.pid,x:cmd.x??cmd.x1,y:cmd.y??cmd.y1})
      inspectWindows(fg)
      try{
        const role=cmd.op==='drag'?'selector':selecting?'selector':'capture'
        cmd={...cmd,targetHandle:checkedDriveInput(cmd.op,fg,{appPid:child.pid,role,selectorHandles})}
      }catch(error){log('输入目标核对失败',fg);stop('输入目标核对失败');throw error}
    }
    const result=await requests.ask(cmd,timeout)
    if(['key','click','drag'].includes(cmd.op)&&result.event!=='sent'){log('输入HWND已改变，停止本轮',result);stop('输入HWND已改变');throw Error('输入目标已改变')}
    return result
  }
  const ensureRunning=()=>{if(closed)throw Error('本轮已结束：'+R.end)}
  const registerTree=pid=>{ensureRunning();deadlineProcess.stdin.write(JSON.stringify({op:'register',pid})+'\n')}
  const killTree=pid=>{
    if(!pid)return
    const killer=spawn('C:/Windows/System32/taskkill.exe',['/PID',String(pid),'/T','/F'],{windowsHide:true,timeout:2000,stdio:'ignore'})
    killer.on('error',()=>{R.verdict.cleanupFailed=true})
  }
  const waitStage = async (names, ms, from) => { const t0 = Date.now(), i0 = from ?? stagesSeen.length; while (Date.now() - t0 < ms) { if(closed)return null;const hit = stagesSeen.slice(i0).find(s => names.includes(s.stage)); if (hit) return hit; await sleep(30) } return null }
  const mark = () => stagesSeen.length
  const focusEvidence = from => stagesSeen.slice(from).findLast(row=>row.stage==='input-focus')??null
  const since = i => stagesSeen.slice(i).map(s => s.stage).filter(s => s !== 'heartbeat')
  const beatsSince = i => stagesSeen.slice(i).filter(s => s.stage === 'heartbeat').length
  const step = (name, ok, detail = {}) => { R.steps.push({ name, ok, ...detail }); log(ok ? '通过' : '未通过', name, detail); save(); if (!ok) throw Error(`步骤未通过：${name}`) }
  const item = (key, verdict, detail = {}) => { R.items[key] = { verdict, ...detail }; log('项目', key, verdict, detail); save() }
  const openSession = () => { const last = stagesSeen.toReversed().find(s => ['hiding', 'ready', 'end', 'cancel'].includes(s.stage)); return last && last.stage !== 'end' }

  const stop = reason => {
    if (closed) return; closed = true; requests.cancel(Error(reason)); log('结束：', reason); R.end = reason; R.onScreenEndRequested = new Date().toISOString()
    killTree(helper?.pid);killTree(child?.pid)
    for (const f of waiting) f(); server.closeAllConnections?.(); server.close()
  }
  const watchdog = setInterval(async () => {
    if (!selecting || gapHandled || closed || Date.now() - lastBeat <= 2000) return
    gapHandled = true; rb1Failed = true; log('RB1：框选中心跳中断超过 2 秒，先采样进程状态')
    try { R.rb1Sample = await ask({ op: 'proc', appPid: child.pid }, 4000) } catch (e) { R.rb1Sample = { error: e.message } }
    R.rb1LastStage = stagesSeen.filter(s => s.stage !== 'heartbeat').at(-1); R.rb1LastBeatAgoMs = Date.now() - lastBeat; save(); stop('RB1 心跳中断')
  }, 250)

  /* 进入框选：优先真实点击截图按钮；读不到按钮位置时用真实 Tab+空格。 */
  const enterSelection = async u => {
    try{assertSeedBusinessDay(R.seed)}catch(error){stop(error.message);throw error}
    selectorHandles=[]
    const privacy=await checkGridBeforeSelection(()=>ask({op:'check',appPid:child.pid},30000),stop)
    R.privacy.push(privacy);log('本次框选前fresh隐私核对',privacy);inspectWindows(privacy)
    const m = mark(); let how
    if (u?.shotCenter) { await ask({ op: 'click', appPid: child.pid, x: u.shotCenter[0], y: u.shotCenter[1] }); how = 'click' }
    if (how !== 'click') { await ask({ op: 'key', appPid: child.pid, key: 'TAB' }); await sleep(150); await ask({ op: 'key', appPid: child.pid, key: 'SPACE' }); how = (how ? how + '+' : '') + 'tab-space' }
    const focused = await waitStage(['focused'], 6000, m)
    if(focused){
      const fg=await ask({op:'fg',appPid:child.pid})
      selectorHandles=(fg.windowDetails??[]).filter(w=>w.pid===child.pid&&w.productRole==='selector').map(w=>w.handle)
      const checked=inspectWindows(fg,[])
      step('确认selector HWND、满屏和前台角色',checked.full&&foregroundIs(fg,'selector'),{...checked,foreground:fg.foreground})
    }
    return { m, how, focused: !!focused }
  }
  /* 回到“小窗可见、没有会话”的状态。 */
  const recover = async () => {
    if (openSession()) {
      const fg = await ask({ op: 'fg', appPid: child.pid })
      if (foregroundIs(fg,selecting?'selector':'capture')) await ask({ op: 'key', appPid: child.pid, key: 'ESC' })
      else { const b = R.helper.screens[0]; await ask({ op: 'click', appPid: child.pid, x: b[0] + 1500, y: b[1] + 300, right: true }) }
      await waitStage(['end'], 3000)
    }
    await sleep(300)
    let u = await ask({ op: 'uia', appPid: child.pid })
    if (!u.found) { await ask({ op: 'hotkey', keys: HOTKEY }); await sleep(1000); u = await ask({ op: 'uia', appPid: child.pid }) }
    return u
  }
  // 光标由本次会话DOM证据判定；UIA TextPattern只保留参考。
  const guard = async (key, fn) => { if (closed) { item(key, '未测', { reason: '已结束：' + R.end }); return } try { await fn() } catch (e) { applyGuardError(R.items,key,e); log('项目', key, R.items[key]?.verdict, { error: R.items[key]?.error }); save() } }

  try {
    mkdirSync(plan.dir,{recursive:true})
    deadlineProcess=spawn(process.execPath,[join(dirname(fileURLToPath(import.meta.url)),'capture-p2e-watchdog.mjs'),String(process.pid)],{cwd:EV,env:plan.env,windowsHide:true,stdio:['pipe','pipe','pipe']})
    const armed=new Promise((resolveReady,rejectReady)=>{
      const timer=setTimeout(()=>rejectReady(Error('独立看门狗未就绪')),5000)
      deadlineProcess.once('error',error=>{clearTimeout(timer);rejectReady(error)})
      createInterface({input:deadlineProcess.stdout}).on('line',line=>{
        let row;try{row=JSON.parse(line)}catch{return}
        if(row.event==='watchdog-ready'){clearTimeout(timer);resolveReady()}
        if(row.event==='expired')stop('170秒独立硬截止')
      })
    })
    deadlineProcess.once('exit',()=>{if(!closed)stop('独立看门狗退出')})
    deadlineProcess.stdin.on('error',()=>stop('独立看门狗连接断开'))
    await armed;ensureRunning()
    const port = await listenOnFetchSafePort(server)
    ensureRunning();R.seed = await seedIsolatedDb(plan, port);ensureRunning();log('预置隔离库', R.seed)
    for (const d of [plan.env.APPDATA, plan.env.LOCALAPPDATA, plan.env.TEMP]) mkdirSync(d, { recursive: true })

    helper = spawn(PS, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', HELPER], { cwd: plan.dir, env: plan.env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
    registerTree(helper.pid)
    let helperReady; const helperUp = new Promise(r => { helperReady = r })
    createInterface({ input: helper.stdout }).on('line', line => {
      let row; try { row = JSON.parse(line) } catch { log('助手非 JSON 输出（忽略内容）'); return }
      if (row.event === 'helper-ready') { R.helper = row; helperReady(row) }
      requests.reply(row)
    })
    helper.stderr.on('data', d => { const s = String(d); if (!s.startsWith('#< CLIXML') || /S="Error"/.test(s)) { log('助手 stderr 错误', s.slice(0, 300)); stop('助手错误') } })
    helper.on('error',()=>stop('助手启动或连接失败'))
    helper.stdin.on('error',()=>stop('助手连接断开'))
    helper.once('exit', code => { if (!closed) stop(`助手退出 ${code}`) })
    await Promise.race([helperUp, sleep(25000).then(() => { throw Error('助手 25 秒未就绪') })]);ensureRunning()

    assertSeedBusinessDay(R.seed)
    R.onScreenStart = new Date().toISOString(); log('上屏开始（启动产品）')
    child = spawn(EXE, plan.args, { cwd: plan.dir, env: plan.env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    registerTree(child.pid)
    let verified; const startup = new Promise((ok, no) => { verified = { ok, no } })
    child.once('error',error=>{verified.no(error);stop('产品启动失败')})
    child.once('exit', code => { log('产品退出', code); R.productExit = code; verified.no(Error('产品已退出')); stop('产品退出') })
    createInterface({ input: child.stdout }).on('line', line => {
      if (line.startsWith('[capture-shot-startup] ')) {
        let row; try { row = JSON.parse(line.slice(23)) } catch { verified.no(Error('开库前核对行无法解析')); return }
        R.startup = row
        if (!row.ok || !row.packaged || resolve(row.dbPath) !== plan.dbPath || !under(plan.dir, row.userData)) { verified.no(Error('开库前路径核对失败')); stop('隔离失败'); return }
        verified.ok(row); return
      }
      if (line.includes('同步：')) syncLine = true
      const row = parseShotDiagnostic(line)
      if (row) {
        stagesSeen.push({ ...row, t: Date.now() }); if (row.stage !== 'heartbeat') R.stages.push({ ...row, at: new Date().toISOString().slice(11, 23) })
        if (row.stage === 'ready') { selecting = true; lastBeat = Date.now(); gapHandled = false }
        if (row.stage === 'heartbeat') lastBeat = Date.now()
        if(row.stage==='callback-error'){R.verdict.callbackError=true;save();stop('RB3 回调异常：终止本轮，后续未测');return}
        if (['selection', 'reading', 'end', 'cancel'].includes(row.stage)) selecting = false
      }
    })
    createInterface({ input: child.stderr }).on('line', line => { if (/随手记快捷键 .* 没注册上|默认快捷键都被占用/.test(line)) regFailed = true })
    await Promise.race([startup, sleep(15000).then(() => { throw Error('15 秒未收到开库前核对') })])
    step('S0 开库前隔离核对（产品自报 dbPath 与启动前一致）', true, R.startup)
    const t0 = Date.now(); while (Date.now() - t0 < 15000) {if(syncLine)break;await sleep(100)} await sleep(400)
    step('S0b 专用快捷键已注册', syncLine && !regFailed, { syncLine, regFailed })

    /* S1 收主窗、铺网格、核对 */
    await sleep(800); await ask({ op: 'minimize', appPid: child.pid }); await sleep(300); await ask({ op: 'grid' }, 30000)
    let c = await checkGridBeforeSelection(()=>ask({op:'check',appPid:child.pid},30000),stop)
    inspectWindows(c,[])
    step('S1 网格盖满且真屏与网格一致', c.different === 0 && c.checked >= c.total * 0.9 && c.taskbarPointIsGrid, c)

    /* S2 真实全局快捷键唤起小窗 */
    await ask({ op: 'hotkey', keys: HOTKEY })
    let fg; for (let i = 0; i < 60; i++) { fg = await ask({ op: 'fg', appPid: child.pid }); inspectWindows(fg); if (foregroundIs(fg,'capture')) break; await sleep(100) }
    step('S2 真实快捷键唤起小窗并拿到前台', foregroundIs(fg,'capture'), fg)
    await sleep(500)
    c = await checkGridBeforeSelection(()=>ask({op:'check',appPid:child.pid},30000),stop)
    inspectWindows(c)
    step('S2b 小窗出现后网格核对', c.different === 0 && c.checked >= c.total / 2 && c.taskbarPointIsGrid, c)
    let u = await ask({ op: 'uia', appPid: child.pid })
    R.uiaIdle = u; log('S2c 小窗界面', u)

    /* S3/S4 RB1：真实点击截图，停在框选 6 秒，心跳连续 */
    let e = await enterSelection(u)
    step('S3 进入框选（ready→focus→focused）', e.focused, { how: e.how, stages: since(e.m) })
    await sleep(6000)
    const beats = beatsSince(e.m); fg = await ask({ op: 'fg', appPid: child.pid })
    const currentSelectors=inspectWindows(fg,[])
    step('S4 RB1 框选停留 6 秒心跳连续、框选窗在前台', beats >= 10 && Date.now() - lastBeat < 1200 && currentSelectors.full && foregroundIs(fg,'selector'), { beats, lastBeatAgoMs: Date.now() - lastBeat, fg })

    /* S5 真实 Esc 取消 */
    let m = mark(); await ask({ op: 'key', appPid: child.pid, key: 'ESC' })
    const ended = await waitStage(['end'], 3000, m)
    await sleep(600); u = await ask({ op: 'uia', appPid: child.pid })
    step('S5 RB1 真实 Esc 能取消', !!ended, { stages: since(m) })
    item('RB1', '通过', { beats, how: e.how })
    const cancelledWindows=await ask({op:'fg',appPid:child.pid})
    const cancelSafe=!!ended&&!R.verdict.callbackError&&u.found&&u.editFocused===true
    item('RB3-取消',cancelSafe?'通过':'不通过',{stages:since(m),windows:cancelledWindows.windowDetails,uia:u})
    step('RB3 取消不弹错误框并恢复输入焦点',cancelSafe)
    item('4-Esc取消', ended ? '通过' : '不通过', { stages: since(m) })
    item('6a-取消后焦点', shotFocusVerdict(u.found && R.ocr.length === 0, focusEvidence(m)), { domFocus:focusEvidence(m), uia: u, ocrRequests: R.ocr.length })

    /* 第5项 + RB2：框选中按随手记快捷键；再让框选窗真实失去激活，看是否纠正 */
    await guard('5-框选中按快捷键', async () => {
      u = await recover(); e = await enterSelection(u)
      if (!e.focused) { item('5-框选中按快捷键', '未测', { reason: '没进入框选', stages: since(e.m) }); return }
      await sleep(500); m = mark()
      await ask({ op: 'hotkey', keys: HOTKEY }); await sleep(2000)
      fg = await ask({ op: 'fg', appPid: child.pid })
      inspectWindows(fg)
      const after = since(m), still = !after.includes('end')
      R.item5 = { after, beats: beatsSince(m), fg }
      item('5-框选中按快捷键', still && foregroundIs(fg,'selector') && after.filter(s => s === 'correct').length <= 2 ? '通过' : '需判读', R.item5)
    })
    await guard('RB2-失焦纠正', async () => {
      if (!openSession()) { u = await recover(); e = await enterSelection(u); if (!e.focused) { item('RB2-失焦纠正', '未测', { reason: '没进入框选' }); return } }
      m = mark()
      const before = await ask({ op: 'fg', appPid: child.pid })
      inspectWindows(before,[])
      const bl = await ask({ op: 'blur', appPid: child.pid }, 10000)
      await sleep(2500)
      const aft = await ask({ op: 'fg', appPid: child.pid })
      const st = since(m), corrections = st.filter(s => s === 'correct').length
      const geometry=inspectWindows(aft)
      R.rb2 = { before: before.windowDetails, blur: bl, after: aft.windowDetails, geometry, foreground:aft.foreground, foregroundSelectorAfter:foregroundIs(aft,'selector'), stages: st, corrections, beats: beatsSince(m) }
      const verdict = !bl.foregroundWasHelper ? '未测' : corrections <= 2 && (geometry.full || st.includes('end')) ? '通过' : '不通过'
      item('RB2-失焦纠正', verdict, R.rb2)
      // 收尾：右键落点须属于已确认的框选HWND；不符合就停止，不转投别的窗口。
      if (openSession()) {
        const b = R.helper.screens[0]; const r = await ask({ op: 'click', appPid: child.pid, x: b[0] + 1500, y: b[1] + 300, right: true })
        R.rb2.cancel = { event: r.event, ended: !!await waitStage(['end'], 3000, m) }; save()
      }
    })

    /* 一次完整框选：自动规则草稿、精确换行追加、DOM末尾证据；Esc不保存退出。 */
    await guard('完整框选读回', async () => {
      mode = 'ok'; u = await recover()
      if (!(c.different === 0 && c.taskbarPointIsGrid)) { item('完整框选读回', '未测', { reason: '截图前网格核对未过', check: c }); return }
      e = await enterSelection(u)
      if (!e.focused) { item('完整框选读回', '未测', { reason: '没进入框选' }); return }
      const b = R.helper.screens[0], n0 = R.ocr.length
      await ask({ op: 'drag', appPid: child.pid, x1: b[0] + 300, y1: b[1] + 200, x2: b[0] + 900, y2: b[1] + 500 })
      const end = await waitStage(['end'], 6000, e.m)
      await sleep(800); u = await ask({ op: 'uia', appPid: child.pid })
      const rec = R.ocr.length > n0 ? R.ocr.at(-1) : null
      const ok = !!end && rec?.answered === true && rec.width === 600 && rec.height === 300 && u.value === `${R.seed.capture.text}\n${OCR_TEXT}` && u.sidesEnabled.every(x => x === true)
      item('RB3-完成',!!end&&rec?.answered===true&&!R.verdict.callbackError?'通过':'不通过',{stages:since(e.m)})
      item('完整框选读回', shotFocusVerdict(ok, focusEvidence(e.m)), { stages: since(e.m), domFocus:focusEvidence(e.m), ocr: rec, uia: u })
      const expectedText=`${R.seed.capture.text}\n${OCR_TEXT}`
      for(const action of readbackSteps()){
        if(action.op==='key'){await ask({op:'key',appPid:child.pid,key:action.key});await sleep(500);continue}
        const snapshot=await ask({op:'uia',appPid:child.pid})
        if(action.check==='rule-draft'){
          const draftOk=ruleDraftVerdict({uia:snapshot,seedText:R.seed.capture.text,ocrText:OCR_TEXT,textRequests:R.text,serviceUrl:R.seed.urls[0]})
          item('读回进入草稿',draftOk?'通过':'不通过',{textRequests:[...R.text],uiaDraft:snapshot})
          if(!draftOk){stop('自动草稿核对失败');throw Error('自动草稿核对失败')}
        }else{
          const retained=originalRetainedVerdict({uia:snapshot,expectedText})
          item('不保存退出后原话保留',retained?'通过':'不通过',{uia:snapshot,textRequests:[...R.text]})
          if(!retained){stop('不保存退出后原话核对失败');throw Error('不保存退出后原话核对失败')}
        }
      }
    })

    /* 读取中：只读、只显示「Esc 取消」、记到/类型/识别禁用、真实鼠标键盘不能切换；Esc 断开连接、原话不变、焦点回末尾 */
    await guard('6b-读取中', async () => {
      u = await recover()
      if (!u.shotCenter) { const f0 = await ask({ op: 'fg', appPid: child.pid }); if (foregroundIs(f0,'capture')) await ask({ op: 'key', appPid: child.pid, key: 'ESC' }); await sleep(400); u = await recover() }
      const valueBefore = u.value
      mode = 'hold'
      e = await enterSelection(u)
      if (!e.focused) { item('6b-读取中', '未测', { reason: '没进入框选' }); return }
      const b = R.helper.screens[0]
      const d = await ask({ op: 'drag', appPid: child.pid, x1: b[0] + 300, y1: b[1] + 200, x2: b[0] + 900, y2: b[1] + 500 })
      const rd = await waitStage(['reading'], 3000, e.m)
      for (let i = 0; i < 30 && !R.ocr.length; i++) await sleep(100)
      await sleep(300)
      const u1 = await ask({ op: 'uia', appPid: child.pid })
      // 真实鼠标点「记到」另一段、真实 Alt+2：都不应切换
      let clicked = null
      const idx = (u1.sideToggle ?? []).findIndex(t => t !== 'On'); const pt = idx >= 0 ? u1.sideCenters?.[idx] : u1.sideCenters?.[1]
      if (pt) clicked = (await ask({ op: 'click', appPid: child.pid, x: pt[0], y: pt[1] })).event
      const altRes = await ask({ op: 'key', appPid: child.pid, keys: ['ALT', 'D2'] }); await sleep(400)
      const u2 = await ask({ op: 'uia', appPid: child.pid })
      R.reading = { drag: d.event, reading: !!rd, ocr: R.ocr.at(-1), uia: u1, clicked, altKey: altRes.event, uiaAfterInput: u2 }
      const ok = !!rd && u1.readOnly === true && u1.cancelHintCount >= 1 && u1.sidesEnabled.length === 2 && u1.sidesEnabled.every(x => x === false) && u1.sendEnabled === false
        && JSON.stringify(u2.sideToggle) === JSON.stringify(u1.sideToggle) && u2.value === u1.value && u2.readOnly === true
      item('6b-读取中', ok ? '通过' : '不通过', R.reading)
      m = mark(); await ask({ op: 'key', appPid: child.pid, key: 'ESC' }); await sleep(800)
      const u3 = await ask({ op: 'uia', appPid: child.pid })
      const rec = R.ocr.at(-1)
      item('读取中Esc断开', since(m).includes('end') && rec?.closedByClient === true && rec?.answered === false ? '通过' : '不通过', { stages: since(m), ocr: rec })
      item('6c-读取中取消后原话与焦点', shotFocusVerdict(u3.value === valueBefore && u3.readOnly === false, focusEvidence(m)), { domFocus:focusEvidence(m), uia: u3, valueBeforeLen: (valueBefore ?? '').length })
      mode = 'ok'
    })

    /* 边缘夹取：拖到屏幕右下角最后一个像素 */
    await guard('边缘夹取', async () => {
      mode = 'ok'; u = await recover()
      if (!u.shotCenter) { await ask({ op: 'key', appPid: child.pid, key: 'ESC' }); await sleep(400); u = await recover() }
      e = await enterSelection(u)
      if (!e.focused) { item('边缘夹取', '未测', { reason: '没进入框选' }); return }
      const b = R.helper.screens[0], n0 = R.ocr.length
      await ask({ op: 'drag', appPid: child.pid, x1: b[0] + b[2] - 300, y1: b[1] + b[3] - 200, x2: b[0] + b[2] - 1, y2: b[1] + b[3] - 1 })
      const end = await waitStage(['end'], 6000, e.m)
      const rec = R.ocr.length > n0 ? R.ocr.at(-1) : null
      const ok = !!end && rec && rec.width >= 299 && rec.width <= 300 && rec.height >= 199 && rec.height <= 200
      item('边缘夹取', ok ? '通过' : '不通过', { stages: since(e.m), ocr: rec, note: 'SendInput 绝对坐标不能越出屏幕，只能拖到最后一个像素' })
    })
    ensureRunning();R.verdict.completed = true
  } catch (err) {
    process.exitCode=1;R.verdict.error = err.message; log('中止：', err.message)
  } finally {
    for (const k of ['RB1', 'RB3-取消', 'RB3-完成', '4-Esc取消', '6a-取消后焦点', '5-框选中按快捷键', 'RB2-失焦纠正', '6b-读取中', '读取中Esc断开', '6c-读取中取消后原话与焦点', '完整框选读回', '读回进入草稿', '不保存退出后原话保留', '边缘夹取']) if (!R.items[k]) R.items[k] = { verdict: k === 'RB1' && (rb1Failed || R.steps.some(x => /^S[345] /.test(x.name) && !x.ok)) ? '不通过' : '未测' }
    stop('收尾'); clearInterval(watchdog)
    await sleep(1500)
    const left = () => spawnSync(PS, ['-NoProfile', '-NonInteractive', '-Command', `@(Get-Process | Where-Object { $_.Path -eq '${EXE.replace(/\//g, '\\')}' }).Count`], { encoding: 'utf8', windowsHide: true,timeout:2000 }).stdout?.trim()||'unknown'
    let n = left(); if (n !== '0' && child?.pid) { spawnSync('C:/Windows/System32/taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true,timeout:2000 }); await sleep(1500); n = left() }
    if (helper && helper.exitCode === null) { await sleep(1000); if (helper.exitCode === null) { killTree(helper.pid); await sleep(500) } }
    R.onScreenEnd = new Date().toISOString()
    R.cleanup = { productProcessesLeft: n, helperExited: helper ? helper.exitCode !== null : true }
    if(R.seed&&n==='0'&&R.cleanup.helperExited){
      try{
        const finalCount=readIsolatedItemCount(plan),unchanged=itemCountVerdict(R.seed.itemCount,finalCount)
        R.cleanup.itemCount={seed:R.seed.itemCount,final:finalCount,unchanged}
        item('隔离库事项数不变',unchanged?'通过':'不通过',R.cleanup.itemCount)
        if(!unchanged)process.exitCode=1
      }catch(error){R.cleanup.itemCount={error:error.message,unchanged:false};process.exitCode=1}
    }else if(R.seed){R.cleanup.itemCount={unchanged:false,error:'未确认产品和助手退出，未读隔离库'};process.exitCode=1}
    Object.assign(R.cleanup,await cleanupDriveIsolation({watchdog:deadlineProcess,canRemove:n==='0'&&R.cleanup.helperExited,
      remove:()=>{if(!under(HERE,plan.dir))throw Error('清理目录越界');rmSync(plan.dir,{recursive:true,force:true})},exists:()=>existsSync(plan.dir),sleep}))
    if(!R.cleanup.isolatedDirRemoved)process.exitCode=1
    R.finished = new Date().toISOString(); save(); log('清理', R.cleanup)
  }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  run().catch(e => { console.error(e.message); process.exitCode = 1 })
}
