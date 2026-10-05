/** P2 C 隔离实机取证。AI 仅连 loopback 假服务。--r1 拍 03/04/06；--r2 单一固定宽度补拍返工状态。 */
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync, openSync, closeSync, rmSync, existsSync } from 'node:fs'
import { dirname, resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { listenOnFetchSafePort } from '../core/test/safe-listen.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const r2 = process.argv.includes('--r2')
const evidence = resolve(root, '..', 'agent-tmp', 'p2c', ...(r2 ? ['r2'] : []))
const r1 = process.argv.includes('--r1')
const logPrefix = r1 ? 'r1-' : ''
const runtime = join(evidence, `runtime-${logPrefix}${Date.now()}`)
const taskDb = join(runtime, 'user-data', 'data.db')
if (!taskDb.startsWith(runtime + '\\') && !taskDb.startsWith(runtime + '/')) throw Error('隔离库清理路径越界')
const shots = join(evidence, r1 ? 'shots-r1' : 'shots')
mkdirSync(runtime, { recursive: true }); mkdirSync(shots, { recursive: true })
const requests = [], waiting = new Set()
const server = createServer((req, res) => {
  if (req.url === '/release') { for (const finish of waiting) finish(); waiting.clear(); res.end('ok'); return }
  let raw = ''
  req.on('data', c => { raw += c })
  req.on('end', () => {
    const body = JSON.parse(raw)
    const input = JSON.parse(body.messages.find(m => m.role === 'user').content)
    requests.push({ at: Date.now(), path: req.url, input, schema: body.response_format?.json_schema?.schema })
    if (input.text.includes('失败')) { res.writeHead(503); res.end('fixture failure'); return }
    const draft = (title, patch = {}) => ({ original: input.text, title, type: 'WORK_TASK', category: null, domain: 'work', planDate: input.today,
      due: null, date: null, remind: null, ...patch })
    let drafts = [draft('联系监理确认验收时间')], duplicates = []
    const friday = new Date(input.today + 'T00:00:00Z'); friday.setUTCDate(friday.getUTCDate() + ((5 - friday.getUTCDay() + 7) % 7 || 7))
    if (input.text.includes('单条')) drafts = [draft('约质监站验收时间', { remind: { date: input.today, time: '09:00' }, remindUnsure: true, remindReason: '“上午”没说几点，先按 9:00', due: r2 ? friday.toISOString().slice(0, 10) : '2026-02-30' })]
    if (input.text.includes('漏水')) drafts = [draft('卫生间漏水', { type: 'SITE_ISSUE', category: '质量', domain: 'work' })]
    if (input.text.includes('原因')) drafts = [draft('联系监理', { due: friday.toISOString().slice(0, 10) })]
    if (input.text.includes('多条')) {
      const originals = input.text.split('\n')
      drafts = [draft('给王工发闭水试验记录', { original: originals[0], planDate: null }), draft('给王工发闭水试验记录', { original: originals[1], due: input.today })]
      duplicates = [{ draftIndex: 1, earlierIndex: 0, itemId: null }]
    }
    if (input.text.includes('已有')) {
      const existing = input.existingItems.find(it => it.title === '联系监理确认验收时间')
      if (!existing) throw Error('缺少已有事项夹具')
      duplicates = [{ draftIndex: 0, earlierIndex: null, itemId: existing.id }, { draftIndex: 0, earlierIndex: null, itemId: 'not-sent' }]
    }
    if (input.text.includes('保存')) drafts = [draft('整理材料清单')]
    const finish = () => {
      if (res.destroyed) return
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: JSON.stringify({ drafts, duplicates }) }, finish_reason: 'stop' }] }))
    }
    if (input.text.includes('加载')) { waiting.add(finish); res.on('close', () => waiting.delete(finish)) }
    else finish()
  })
})
const port = await listenOnFetchSafePort(server)
const base = `http://127.0.0.1:${port}`
const empty = { v: 1, text: '', type: 'WORK_TASK', typeManual: false, side: 'work', sideManual: false, phase: 'input', rows: [], rowsFor: '', batchId: '' }
const reset = (theme, enabled) => ({ eval: `(async () => {
  await window.api.request('ai.configure', {enabled:${enabled}});
  await window.api.request('app.setUiState', {theme:${JSON.stringify(theme)}});
  await window.api.request('capture.saveState', {state:${JSON.stringify(JSON.stringify(empty))}});
  location.reload(); return true;
})()` })
const type = text => ({ eval: `(() => { const e=document.querySelector('textarea'); e.focus(); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,${JSON.stringify(text)}); e.dispatchEvent(new Event('input',{bubbles:true})); return true })()` })
const ready = [{ waitSel: '.qc-in' }, { sleep: 200 }]
const start = (theme, enabled, text) => [reset(theme, enabled), ...ready, type(text), { key: 'Enter' }]
const tabTo = selector => [
  { eval: `(() => { const target=document.querySelector(${JSON.stringify(selector)}), els=[...document.querySelectorAll('button,input,textarea,select,a[href],[tabindex]')].filter(e=>!e.disabled&&e.tabIndex>=0&&e.getClientRects().length); const i=els.indexOf(target); if(i<0)throw Error('目标不可聚焦'); els[(i+els.length-1)%els.length].focus(); return true })()` },
  { key: 'Tab' },
  { eval: `(() => { const e=document.querySelector(${JSON.stringify(selector)}), s=getComputedStyle(e); if(document.activeElement!==e||s.outlineStyle==='none'||parseFloat(s.outlineWidth)<2)throw Error('Tab 到达或焦点圈失败'); return {tabReached:e.textContent,outline:s.outline,offset:s.outlineOffset} })()` },
]
const steps = [...ready]
steps.push({ eval: `(async()=>{const p=await window.api.request('ai.configure',{addProvider:{name:'本地假服务',format:'openai',baseUrl:${JSON.stringify(base)},models:['fixture-model']}});if(!p.ok)throw Error(p.message);await window.api.request('ai.configure',{routes:{fast:{providerId:p.value.providers[0].id,model:'fixture-model'}},content:{title:true,steps:true,note:true,timeline:true}});await window.api.request('items.create',{type:'WORK_TASK',text:'联系监理确认验收时间'});return true})()` })
// 小窗始终固定宽 640；重复背景尺寸不会产生另一种小窗布局。
for (const width of [1440]) for (const theme of ['light', 'dark']) {
  const prefix = `${width}-${theme}`
  steps.push({ mainEval: `(async()=>{ if(globalThis.__captureBackdrop) __captureBackdrop.destroy(); const c=__captureElectron.BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes('capture.html')),b=c.getBounds(); const w=new __captureElectron.BrowserWindow({width:${width},height:${width === 1440 ? 900 : 640},x:b.x-100,y:b.y-40,frame:false,skipTaskbar:true,backgroundColor:'#2e6e73',show:false,webPreferences:{nodeIntegration:false,contextIsolation:true,sandbox:true}}); globalThis.__captureBackdrop=w; await w.loadURL('data:text/html,<body style="margin:0;background:%232e6e73"></body>'); w.showInactive(); c.show();c.focus();return {capture:b,backdrop:w.getBounds(),visible:c.isVisible(),focused:c.isFocused()} })()` })
  if (r2) {
    steps.push(...start(theme, true, '已有：明天联系监理确认验收时间'), { waitText: '这条不记了' }, ...tabTo('.qc-duplicate button'), { shot: `${prefix}-05-existing-duplicate` })
    steps.push({ key: 'Enter' }, { waitText: '没记' }, { eval: `(() => { const e=document.querySelector('textarea'); if(e.value||document.activeElement!==e||document.querySelector('.draft'))throw Error('不记后未清空聚焦');return true })()` }, { shot: `${prefix}-r2-discarded` })
    steps.push(reset(theme, true), ...ready, type('手选：明天联系监理'), { key: '2', code: 'Digit2', modifiers: 1 }, { key: 'Enter' }, { waitText: 'AI 识别结果' }, { eval: `(() => { if(!document.querySelector('[data-testid="row-type"]').textContent.includes('问题你选的'))throw Error('手选类型被覆盖');return true })()` }, { shot: `${prefix}-r2-manual-issue` })
    steps.push(reset(theme, true), ...ready, { click: '.qc-h .sg button:nth-child(2)' }, type('卫生间漏水'), { key: 'Enter' }, { waitText: 'AI 识别结果' }, { waitText: '日常一边不记问题' }, { shot: `${prefix}-r2-daily-task` })
    steps.push(...start(theme, true, '单条：后天上午约质监站验收，周五前要约好'), { waitText: '规则没认出来，按 AI 的，核对一下' }, { shot: `${prefix}-r2-yellow` }, { desktopShot: `${prefix}-r2-desktop` })
    steps.push(...start(theme, true, '原因：周五上午联系监理'), { waitText: 'AI 识别结果' }, { shot: `${prefix}-r2-two-line-reasons` }, { eval: `(() => { const e=document.querySelector('[data-testid="row-plan"] .why'),s=getComputedStyle(e);if(!e.title||s.webkitLineClamp!=='2'||e.getBoundingClientRect().height<30)throw Error('原因未显示两行');return {text:e.textContent,title:e.title,height:e.getBoundingClientRect().height,clamp:s.webkitLineClamp} })()` })
    steps.push(...start(theme, true, '保存：明天整理材料清单'), { waitText: 'AI 识别结果' }, { click: '.qc-foot .pri' }, { waitText: '撤回' }, { sleep: 3000 }, { eval: `(() => { if(!document.querySelector('.qc-undo'))throw Error('第3秒撤回消失');return true })()` }, { shot: `${prefix}-r2-undo-third-second` }, ...tabTo('.qc-undo'), { key: 'Enter' }, { waitText: '撤回了 1 条' }, { eval: `(() => { if(!document.body.textContent.includes('撤回了 1 条'))throw Error('撤回失败');return true })()` })
    steps.push({ mainEval: `__captureElectron.BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes('capture.html')).show()` })
    continue
  }
  if (!r1) {
    steps.push(...start(theme, false, '明天下午三点联系监理'), { waitText: '识别结果' }, { shot: `${prefix}-01-rules` })
    steps.push(...start(theme, true, '加载：后天上午联系监理'), { waitText: 'AI 正在识别…' }, { shot: `${prefix}-02-loading` }, { mainEval: `fetch('${base}/release').then(r=>r.text())` })
  }
  steps.push(...start(theme, true, '单条：后天上午约质监站验收，周五前要约好'), { waitText: 'AI 识别结果' }, { shot: `${prefix}-03-one-unsure` }, { desktopShot: `${prefix}-03-one-desktop` })
  steps.push(...start(theme, true, '多条：明天给王工发闭水试验记录\n后天给王工发闭水试验记录'), { waitText: '合并成一条' }, ...tabTo('.qc-duplicate button'), { shot: `${prefix}-04-batch-duplicate` })
  steps.push({ key: 'Enter' }, { waitSel: '.fg-title' }, { eval: `(() => { if(document.querySelectorAll('.mr').length)throw Error('合并失败');return true })()` })
  if (!r1) {
    steps.push(...start(theme, true, '已有：明天联系监理确认验收时间'), { waitText: '这条不记了' }, ...tabTo('.qc-duplicate button'), { shot: `${prefix}-05-existing-duplicate` })
    steps.push({ key: 'Enter' }, { eval: `(() => { if(document.querySelector('.draft')||document.querySelector('textarea').value||!document.body.textContent.includes('没记'))throw Error('单条不记后未清空');return true })()` })
  }
  steps.push(...start(theme, true, '失败：明天给监理回电话'), { waitText: 'AI 没用上' }, { shot: `${prefix}-06-fallback` })
  if (!r1) steps.push(...start(theme, true, '保存：明天整理材料清单'), { waitText: 'AI 识别结果' }, { click: '.qc-foot .pri' }, { waitText: '撤回' }, ...tabTo('.qc-undo'), { shot: `${prefix}-07-saved-undo` },
    { key: 'Enter' }, { waitText: '撤回了 1 条' }, { shot: `${prefix}-08-undone` })
  steps.push({ mainEval: `__captureElectron.BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes('capture.html')).show()` })
}
const stepsPath = join(evidence, `${logPrefix}capture-steps.json`)
writeFileSync(stepsPath, JSON.stringify(steps, null, 2))
const env = { ...process.env, APPDATA: join(runtime, 'appdata'), LOCALAPPDATA: join(runtime, 'localappdata'), TEMP: join(runtime, 'temp'), TMP: join(runtime, 'temp') }
for (const path of [env.APPDATA, env.LOCALAPPDATA, env.TEMP]) mkdirSync(path, { recursive: true })
for (const key of ['NODE_OPTIONS', 'SHOT', 'SHOT_APPDATA', 'SELFTEST', 'TOUR', 'SYNCCHECK', 'VITE_DEV_SERVER_URL', 'ELECTRON_RUN_AS_NODE']) delete env[key]
const log = openSync(join(evidence, `${logPrefix}capture.log`), 'w')
let exit = 1
try {
  const child = spawn(process.execPath, [join(root, 'build', 'capture.mjs'), '--exe', join(root, 'release', 'win-unpacked', '工程记录.exe'), '--user-data', join(runtime, 'user-data'), '--out', shots, '--steps', stepsPath, '--capture'], { cwd: evidence, env, windowsHide: true, stdio: ['ignore', log, log] })
  exit = await new Promise((res, rej) => { child.on('exit', code => res(code ?? 1)); child.on('error', rej) })
} finally {
  server.closeAllConnections(); await new Promise(r => server.close(r)); closeSync(log)
  writeFileSync(join(evidence, `${logPrefix}fake-ai-requests.json`), JSON.stringify(requests, null, 2))
  writeFileSync(join(evidence, `${logPrefix}capture-session.json`), JSON.stringify({ runtime, port, exit, requests: requests.length }, null, 2))
  // 只删除本次明确创建的隔离库；保留日志和状态文件供复核。
  for (const suffix of ['', '-wal', '-shm']) if (existsSync(taskDb + suffix)) rmSync(taskDb + suffix)
}
console.log(`截图 exit=${exit}，假服务请求 ${requests.length}；${shots}`)
process.exit(exit)
