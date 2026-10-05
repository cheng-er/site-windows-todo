/** 线 E 产品路径截图和实机核对脚本。会显示桌面窗口，只在设计方安排的集中实机验证时段运行。
 * 2026-10-04 叫停后及本轮返工禁止运行；本地假 AI、隔离 userData，运行前核实 dbPath。
 */
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync, openSync, closeSync, existsSync, unlinkSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { listenOnFetchSafePort } from '../core/test/safe-listen.ts'

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..'),evidence=resolve(root,'..','agent-tmp','p2e')
const runtime=join(evidence,`runtime-${Date.now()}`),userData=join(runtime,'user-data'),shots=join(evidence,'shots')
for(const dir of [runtime,shots,userData])mkdirSync(dir,{recursive:true})
let scenario='ok';const waiting=new Set(),requests=[]
const server=createServer((req,res)=>{
 if(req.url.startsWith('/scenario?')){scenario=new URL(req.url,'http://localhost').searchParams.get('name');res.end('ok');return}
 if(req.url==='/release'){for(const finish of waiting)finish();waiting.clear();res.end('ok');return}
 let raw='';req.on('data',c=>raw+=c);req.on('end',()=>{
  const body=JSON.parse(raw),message=body.messages.find(m=>m.role==='user'),image=Array.isArray(message?.content)?message.content.find(c=>c.type==='image_url'):undefined
  const schema=body.response_format?.json_schema?.schema,probe=schema?.properties?.ok||typeof message?.content==='string'&&message.content.includes('连通性测试')||!!body.stream
  let payload
  if(image){
   const png=Buffer.from(image.image_url.url.split(',')[1],'base64'),width=png.readUInt32BE(16),height=png.readUInt32BE(20)
   const probing=width===1&&height===1;requests.push({kind:probing?'probe-image':'ocr',scenario,model:body.model,width,height,bytes:png.length})
   if(scenario==='fail'||scenario==='no-vision'){res.writeHead(503);res.end('fixture failure');return}
   payload={text:'10月8日前完成 3F 卫生间闭水试验\n明天联系监理'}
  }else if(probe){requests.push({kind:'probe',scenario,model:body.model});payload={ok:true}}
  else{
   const input=JSON.parse(message.content);requests.push({kind:'capture',model:body.model,input})
   const parts=input.text.split('\n');payload={drafts:parts.map(original=>({original,title:original.includes('漏水')?'卫生间漏水':original.includes('闭水')?'完成 3F 卫生间闭水试验':'联系监理',type:original.includes('漏水')?'SITE_ISSUE':'WORK_TASK',category:original.includes('漏水')?'质量':null,domain:'work',planDate:input.today,due:input.today,remind:{date:input.today,time:'15:30'},date:input.today})),duplicates:[]}
  }
  const finish=()=>{if(res.destroyed)return;res.setHeader('content-type','application/json');res.end(JSON.stringify({choices:[{message:{role:'assistant',content:JSON.stringify(payload)},finish_reason:'stop'}]}))}
  if(image&&scenario==='reading'){waiting.add(finish);res.on('close',()=>waiting.delete(finish))}else finish()
 })
})
const port=await listenOnFetchSafePort(server),base=`http://127.0.0.1:${port}`
const empty={v:1,text:'',type:'WORK_TASK',typeManual:false,side:'work',sideManual:false,phase:'input',rows:[],rowsFor:'',batchId:''}
const ready=[{waitSel:'.qc-in'},{sleep:200}]
const reset=(theme,vision=true)=>[{eval:`(async()=>{await window.api.request('ai.configure',{enabled:true,routes:{vision:${vision?"{providerId:window.__fixtureProvider,model:'shot-model'}":"null"}}});await window.api.request('app.setUiState',{theme:${JSON.stringify(theme)}});await window.api.request('capture.saveState',{state:${JSON.stringify(JSON.stringify(empty))}});location.reload();return true})()`},...ready,{eval:`window.api.request('ai.settings',{}).then(e=>{window.__fixtureProvider=e.value.providers[0].id;return true})`}]
const scenarioStep=name=>({mainEval:`fetch(${JSON.stringify(`${base}/scenario?name=${name}`)}).then(r=>r.text())`})
const type=text=>({eval:`(()=>{const e=document.querySelector('textarea');e.focus();Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,${JSON.stringify(text)});e.dispatchEvent(new Event('input',{bubbles:true}));return true})()`})
const draw=[{mouse:{type:'mousePressed',x:320,y:240,button:'left',clickCount:1}},{mouse:{type:'mouseMoved',x:980,y:520,button:'left',buttons:1}}]
const finish=[{mouse:{type:'mouseReleased',x:980,y:520,button:'left',clickCount:1}},{page:'capture.html'}]
const startShot=[{click:'.qc-shot'},{page:'capture-shot.html'},{waitSel:'#screen[src]'}]
const steps=[...ready,{eval:`(async()=>{const p=await window.api.request('ai.configure',{enabled:true,addProvider:{name:'本地截图假服务',format:'openai',baseUrl:${JSON.stringify(base)},models:['shot-model','text-model']}});if(!p.ok)throw Error(p.message);window.__fixtureProvider=p.value.providers[0].id;await window.api.request('ai.configure',{routes:{fast:{providerId:window.__fixtureProvider,model:'text-model'},vision:{providerId:window.__fixtureProvider,model:'shot-model'}}});return true})()`}]
for(const theme of ['light','dark']){
 const prefix=`1440-${theme}`
 steps.push({mainEval:`(async()=>{globalThis.__captureBackdrop?.destroy();const d=__captureElectron.screen.getAllDisplays()[0];const w=new __captureElectron.BrowserWindow({...d.bounds,frame:false,show:false,skipTaskbar:true,backgroundColor:'#2e6e73',fullscreen:true,webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true}});globalThis.__captureBackdrop=w;await w.loadURL('data:text/html;charset=utf-8,<body style="margin:0;background:%232e6e73;font:24px Microsoft YaHei;color:white"><div style="margin:220px 300px;padding:24px;border:1px solid %23ffffff55">10月8日前完成 3F 卫生间闭水试验<br>明天联系监理</div></body>');w.setAlwaysOnTop(true,'pop-up-menu');w.setFullScreen(true);w.showInactive();const c=__captureElectron.BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes('capture.html'));c.show();c.moveTop();c.focus();return {display:d.bounds,scaleFactor:d.scaleFactor}})()`},...reset(theme,false),{eval:`(()=>{if(document.querySelector('.qc-shot')||document.body.textContent.includes('截图只读文字'))throw Error('未配看图用途仍显示');return true})()`},{shot:`${prefix}-01-button-hidden`},...reset(theme,true),{shot:`${prefix}-02-button-visible`},scenarioStep('reading'),...startShot,...draw,{shot:`${prefix}-03-selecting`},...finish,{waitText:'正在读取截图里的文字…'},{shot:`${prefix}-04-reading`},{mainEval:`fetch(${JSON.stringify(`${base}/release`)}).then(r=>r.text())`},{waitText:'识别出 2 条'},{sleep:1000},{shot:`${prefix}-05-recognized`},...reset(theme,true),scenarioStep('fail'),...startShot,...draw,...finish,{waitText:'截图识别需要 AI，现在不可用。可以直接打字记下来。'},{shot:`${prefix}-06-unavailable`},...reset(theme,true),scenarioStep('no-vision'),...startShot)
 // 已开始框选后测试出不支持：按钮配置可用性尚未刷新，真实 complete 应零 OCR 请求返回 no-vision。
 steps.push({page:'capture.html'},{eval:`window.api.request('ai.probe',{providerId:window.__fixtureProvider,model:'shot-model'}).then(e=>{if(!e.ok||e.value.vision!==false)throw Error('能力夹具未记录');return true})`},{page:'capture-shot.html'},...draw,...finish,{waitText:'这个模型不能看图，到设置里给「看图的」换一个'},{shot:`${prefix}-07-no-vision`},...reset(theme,false),scenarioStep('ok'),type('卫生间漏水'),{key:'Enter'},{waitText:'AI 识别结果'},{eval:`(()=>{const fields=document.querySelectorAll('.fg');const text=[...fields].map(e=>e.textContent).join('|');if(document.querySelectorAll('.why.a').length||text.includes('15:30')||text.includes('10/'))throw Error('无时间依据仍有 AI 日期');return text})()`},{shot:`${prefix}-08-no-invented-date`},{desktopShot:`${prefix}-09-desktop-corners`},scenarioStep('ok'),{eval:`window.api.request('ai.probe',{providerId:window.__fixtureProvider,model:'shot-model'}).then(e=>{if(!e.ok||!e.value.vision)throw Error('未恢复看图能力');return true})`})
}
const stepsPath=join(evidence,'capture-steps.json');writeFileSync(stepsPath,JSON.stringify(steps,null,2))
const env={...process.env,APPDATA:join(runtime,'appdata'),LOCALAPPDATA:join(runtime,'local'),TEMP:join(runtime,'temp'),TMP:join(runtime,'temp')}
for(const dir of [env.APPDATA,env.LOCALAPPDATA,env.TEMP])mkdirSync(dir,{recursive:true})
for(const key of ['NODE_OPTIONS','SHOT','SHOT_APPDATA','SELFTEST','TOUR','SYNCCHECK','VITE_DEV_SERVER_URL','ELECTRON_RUN_AS_NODE'])delete env[key]
const path=resolve(userData,'data.db');if(!path.startsWith(resolve(runtime)+'\\'))throw Error('清理路径越界')
const fd=openSync(join(evidence,'capture.log'),'w');let exit=1
try{
 const child=spawn(process.execPath,[join(root,'build/capture.mjs'),'--capture','--fail-fast','--exe',join(root,'release/win-unpacked/工程记录.exe'),'--user-data',userData,'--out',shots,'--steps',stepsPath],{cwd:evidence,env,windowsHide:true,stdio:['ignore',fd,fd]})
 exit=await new Promise((finished,reject)=>{child.on('exit',c=>finished(c??1));child.on('error',reject)})
}finally{
 server.closeAllConnections();await new Promise(r=>server.close(r));closeSync(fd)
 writeFileSync(join(evidence,'fake-requests.json'),JSON.stringify(requests,null,2));writeFileSync(join(evidence,'capture-session.json'),JSON.stringify({runtime,exit,port,requests:requests.length},null,2))
 for(const suffix of ['','-wal','-shm'])if(existsSync(path+suffix))unlinkSync(path+suffix)
}
console.log(JSON.stringify({exit,requests:requests.length,runtime}));process.exitCode=exit
