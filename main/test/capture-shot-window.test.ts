import { afterEach,beforeEach,expect,test,vi } from 'vitest'
const native=vi.hoisted(()=>({windows:[] as any[],ipc:new Map<string,(...args:any[])=>any>(),sources:vi.fn(),displays:[] as any[],layout:'ok' as 'ok'|'once'|'bad'|'page',crop:vi.fn(),load:vi.fn(),report:true,selfResize:false,destroyedReads:0}))
vi.mock('electron',async()=>{
  const {EventEmitter}=await import('node:events')
  class Window extends EventEmitter {
    options:any;visible=false;destroyed=false;corrected=false;heightLoss=0;persistentLoss=0;order:string[]=[]
    contents:any
    alive(){if(this.destroyed){native.destroyedReads++;throw Error('Object has been destroyed')}}
    get webContents(){this.alive();return this.contents}
    constructor(options:any){super();this.options=options;native.windows.push(this);this.contents=Object.assign(new EventEmitter(),{id:native.windows.length,isDestroyed:()=>this.destroyed,mainFrame:{url:'http://fixture.local/capture.html'},setWindowOpenHandler:vi.fn(),send:(channel:string,id:string)=>{
      this.alive()
      if(channel==='capture-shot:measure'){
        this.order.push('measure')
        const wrong=native.layout==='bad'||(native.layout==='once'&&!this.corrected)||native.layout==='page'
        queueMicrotask(()=>{if(!this.destroyed&&native.report)native.ipc.get('capture-shot:viewport')?.({sender:this.contents,senderFrame:this.contents.mainFrame},{requestId:id,width:this.options.width,height:this.options.height-(wrong?41:0)-this.heightLoss-this.persistentLoss})})
      }
    }})}
    isDestroyed(){return this.destroyed}isVisible(){this.alive();return this.visible}
    hide(){this.alive();this.visible=false;this.emit('hide')}show(){this.alive();this.visible=true;this.order.push('show')}
    setBounds(bounds:any){this.alive();Object.assign(this.options,bounds);this.order.push('bounds');if(native.selfResize)this.emit('resize')}
    setContentBounds(bounds:any){this.alive();Object.assign(this.options,bounds);this.heightLoss=0;this.corrected=true;this.order.push('correct')}
    getBounds(){this.alive();return this.getContentBounds()}
    getContentBounds(){this.alive();const {x,y,width,height}=this.options;const wrong=native.layout==='bad'||native.layout==='once'&&!this.corrected;return{x,y,width,height:height-(wrong?41:0)-this.heightLoss-this.persistentLoss}}
    setAlwaysOnTop(_on:boolean,level:string){this.alive();this.order.push(`top:${level}`)}setVisibleOnAllWorkspaces(){this.alive()}
    setFullScreen(on:boolean){this.alive();this.order.push(`fullscreen:${on}`)}focus(){this.alive()}
    async loadURL(url:string){this.webContents.mainFrame.url=url;await native.load()}
    destroy(){this.alive();this.destroyed=true;this.visible=false;this.emit('closed')}
  }
  return{BrowserWindow:Window,ipcMain:{handle:(ch:string,fn:any)=>native.ipc.set(ch,fn),on:(ch:string,fn:any)=>native.ipc.set(ch,fn)},app:{once:vi.fn()},desktopCapturer:{getSources:native.sources},screen:{getAllDisplays:()=>native.displays,getCursorScreenPoint:()=>({x:0,y:0}),getDisplayNearestPoint:()=>native.displays[0]}}
})
import { app, BrowserWindow } from 'electron'
import { createCaptureShotWindows } from '../src/capture-shot-window'
const image=(width:number,height:number)=>({isEmpty:()=>false,getSize:()=>({width,height}),toDataURL:()=> 'data:image/png;base64,PNG',crop:(r:any)=>{native.crop(r);return{getSize:()=>({width:r.width,height:r.height}),resize:()=>({toPNG:()=>Buffer.from('PNG')})}}})
beforeEach(()=>{vi.useFakeTimers();native.windows=[];native.ipc.clear();native.sources.mockReset();native.crop.mockReset();native.load.mockReset();native.report=true;native.layout='ok';native.selfResize=false;native.destroyedReads=0;native.displays=[{id:1,bounds:{x:0,y:0,width:1920,height:1080},scaleFactor:1}];native.sources.mockResolvedValue([{display_id:'1',thumbnail:image(1920,1080)}]);vi.stubEnv('GCJL_SHOT_DEBUG','')})
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllEnvs();vi.useRealTimers()})
async function start(){
  const complete=vi.fn(async()=>({ok:true,json:{text:'字'},provider:'f',providerId:'f',model:'m',ms:0}))
  const adapter=createCaptureShotWindows({available:()=>true,contentScope:()=>({title:false,steps:false,note:false,timeline:false}),complete},'http://fixture.local/')
  const owner=new BrowserWindow({x:0,y:0,width:640,height:200});(owner as any).visible=true;adapter.registerOwner(owner)
  const event={sender:owner.webContents,senderFrame:owner.webContents.mainFrame}
  const job=native.ipc.get('capture-shot:start')!(event,'one')
  await vi.advanceTimersByTimeAsync(150)
  return{job,complete,owner,overlay:native.windows[1]}
}

test('退出封住截图专用 IPC：取消当前会话，关库后的迟到请求不查配置、不截屏、不重开窗口', async () => {
  const h = await start(), contents = h.owner.webContents
  const beforeQuit = vi.mocked(app.once).mock.calls.at(-1)![1] as () => void
  beforeQuit()
  expect(await h.job).toMatchObject({ reason: 'cancelled' })
  const calls = native.sources.mock.calls.length, windows = native.windows.length
  expect(await native.ipc.get('capture-shot:start')!({ sender: contents, senderFrame: contents.mainFrame }, 'late'))
    .toMatchObject({ ok: false, reason: 'cancelled' })
  expect(native.sources).toHaveBeenCalledTimes(calls)
  expect(native.windows).toHaveLength(windows)
  expect(h.complete).not.toHaveBeenCalled()
})
const select=(win:any,rect:any)=>native.ipc.get('capture-shot:selected')!({sender:win.webContents,senderFrame:win.webContents.mainFrame},rect)
for(const ending of ['cancel','complete','failure'] as const)test(`E-r5-R4RB1 ${ending} 收尾原生focus后向存活页面发送输入框焦点通知`,async()=>{
  const h=await start(),contents=h.owner.webContents,send=vi.spyOn(contents,'send'),focus=vi.spyOn(h.owner,'focus')
  if(ending==='cancel')native.ipc.get('capture-shot:selector-cancel')!({sender:h.overlay.webContents,senderFrame:h.overlay.webContents.mainFrame})
  else{if(ending==='failure')h.complete.mockRejectedValueOnce(Error('fake gateway failed'));select(h.overlay,{x:0,y:0,width:100,height:100})}
  expect(await h.job).toMatchObject(ending==='complete'?{ok:true}:{ok:false})
  const messages=send.mock.calls.map(([channel])=>channel)
  expect(messages.at(-1)).toBe('capture-shot:focus')
  expect(focus.mock.invocationCallOrder.at(-1)).toBeLessThan(send.mock.invocationCallOrder.at(-1)!)
  expect(native.destroyedReads).toBe(0);expect(vi.getTimerCount()).toBe(0)
})
test('E-r4-R3I1 finally恢复窗口异常也必须返回失败，不能被guard当成功',async()=>{
  const h=await start(),show=h.owner.show.bind(h.owner)
  h.owner.show=vi.fn().mockImplementationOnce(show).mockImplementationOnce(()=>{throw Error('恢复失败')})
  select(h.overlay,{x:0,y:0,width:100,height:100})
  expect(await h.job).toMatchObject({ok:false,reason:'capture-failed'})
  expect(h.complete).toHaveBeenCalledTimes(1);expect(h.overlay.destroyed).toBe(true);expect(vi.getTimerCount()).toBe(0)
})
for(const enabled of [false,true])test(`E-r4-R3I1 P3 destroy失败必须capture-failed、零OCR；finally找到原窗再清理，debug=${enabled}`,async()=>{
  vi.stubEnv('GCJL_SHOT_DEBUG',enabled?'1':'');const output=vi.spyOn(process.stdout,'write').mockImplementation(()=>true)
  const h=await start(),destroy=h.overlay.destroy.bind(h.overlay)
  const close=vi.fn().mockImplementationOnce(()=>{throw Error('native-close-failed-private')}).mockImplementation(destroy)
  h.overlay.destroy=close
  select(h.overlay,{x:0,y:0,width:100,height:100})
  expect(await h.job).toMatchObject({ok:false,reason:'capture-failed',message:'没能截取屏幕，可以直接打字记下来。'})
  expect(h.complete).not.toHaveBeenCalled();expect(close).toHaveBeenCalledTimes(2);expect(h.overlay.destroyed).toBe(true)
  const lines=output.mock.calls.map(([x])=>String(x)).join('')
  expect(lines.includes('callback-error')).toBe(enabled);expect(lines).not.toContain('native-close-failed-private')
  if(!enabled)expect(output).not.toHaveBeenCalled()
  expect(native.destroyedReads).toBe(0);expect(vi.getTimerCount()).toBe(0)
})
test('E-r4-R3I1 持续关窗失败保持登记；后续请求先清旧窗，不覆盖或永久busy',async()=>{
  const h=await start(),destroy=h.overlay.destroy.bind(h.overlay),close=vi.fn(()=>{throw Error('持续关窗失败')})
  h.overlay.destroy=close;select(h.overlay,{x:0,y:0,width:100,height:100})
  expect(await h.job).toMatchObject({reason:'capture-failed'});expect(close).toHaveBeenCalledTimes(2);expect(h.complete).not.toHaveBeenCalled()
  close.mockImplementation(destroy)
  const event={sender:h.owner.webContents,senderFrame:h.owner.webContents.mainFrame},next=native.ipc.get('capture-shot:start')!(event,'next')
  await vi.advanceTimersByTimeAsync(150);expect(h.overlay.destroyed).toBe(true)
  native.ipc.get('capture-shot:cancel')!(event,'next');expect(await next).toMatchObject({reason:'cancelled'})
  expect(native.windows.filter(w=>!w.destroyed)).toEqual([h.owner]);expect(vi.getTimerCount()).toBe(0)
})
for(const mode of ['close','cancel','complete','repeat-close','gone-close'] as const)test(`E-r3-RB3 ${mode} 销毁后 getter 抛错的真实替身：无异常、无非法读取、无残留`,async()=>{
  const h=await start(),contents=h.overlay.webContents
  if(mode==='close'||mode==='repeat-close')expect(()=>h.overlay.destroy()).not.toThrow()
  if(mode==='cancel')expect(()=>native.ipc.get('capture-shot:selector-cancel')!({sender:contents,senderFrame:contents.mainFrame})).not.toThrow()
  if(mode==='complete')select(h.overlay,{x:0,y:0,width:100,height:100})
  if(mode==='gone-close')expect(()=>contents.emit('render-process-gone')).not.toThrow()
  expect(await h.job).toMatchObject(mode==='complete'?{ok:true,text:'字'}:{ok:false,reason:'cancelled'})
  expect(h.overlay.destroyed).toBe(true)
  expect(()=>{h.overlay.emit('closed');h.overlay.emit('blur');h.overlay.emit('resize');contents.emit('render-process-gone')}).not.toThrow()
  expect(h.overlay.listenerCount('blur')).toBe(0);expect(h.overlay.listenerCount('resize')).toBe(0)
  expect(native.destroyedReads).toBe(0);expect(vi.getTimerCount()).toBe(0)
  expect(h.complete).toHaveBeenCalledTimes(mode==='complete'?1:0)
})
test('E-r3-RB3 owner 已关闭后，迟到 reading、导航与 IPC 不再访问原生对象',async()=>{
  const h=await start(),contents=h.owner.webContents,event={sender:contents,senderFrame:contents.mainFrame}
  expect(()=>h.owner.destroy()).not.toThrow()
  expect(await h.job).toMatchObject({reason:'cancelled'})
  expect(()=>{contents.emit('render-process-gone');contents.emit('will-navigate');h.owner.emit('hide');h.owner.emit('closed');native.ipc.get('capture-shot:cancel')!(event,'one')}).not.toThrow()
  expect(await native.ipc.get('capture-shot:start')!(event,'late')).toMatchObject({reason:'forbidden'})
  expect(native.destroyedReads).toBe(0);expect(vi.getTimerCount()).toBe(0)
})
test('E-r3-RB3 回调抛错局部终止流程，诊断只写固定阶段，finally 仍完成清理',async()=>{
  vi.stubEnv('GCJL_SHOT_DEBUG','1');const output=vi.spyOn(process.stdout,'write').mockImplementation(()=>true)
  const h=await start();h.owner.show=()=>{throw Error('不得记录的原话/图像')}
  expect(()=>native.ipc.get('capture-shot:selector-cancel')!({sender:h.overlay.webContents,senderFrame:h.overlay.webContents.mainFrame})).not.toThrow()
  expect(await h.job).toMatchObject({reason:'capture-failed'})
  expect(output.mock.calls.map(([line])=>String(line)).join('')).toContain('callback-error')
  expect(output.mock.calls.map(([line])=>String(line)).join('')).not.toContain('不得记录')
  expect(native.destroyedReads).toBe(0);expect(vi.getTimerCount()).toBe(0)
})
test('E-r3-RB3 异步页面加载期间取消，加载迟到后不访问已毁框选窗',async()=>{
  let loaded!:()=>void;native.load.mockImplementation(()=>new Promise<void>(resolve=>{loaded=resolve}))
  const h=await start();h.owner.destroy();expect(await h.job).toMatchObject({reason:'cancelled'})
  loaded();await vi.advanceTimersByTimeAsync(0)
  expect(native.destroyedReads).toBe(0);expect(h.complete).not.toHaveBeenCalled();expect(vi.getTimerCount()).toBe(0)
})
test('E-r3-RB3 blur 测量挂起时销毁，超时与迟到事件不再读原生对象',async()=>{
  const h=await start();native.report=false;h.overlay.heightLoss=1;h.overlay.emit('blur')
  expect(()=>h.overlay.destroy()).not.toThrow();expect(await h.job).toMatchObject({reason:'cancelled'})
  await vi.advanceTimersByTimeAsync(1000);h.overlay.emit('resize')
  expect(native.destroyedReads).toBe(0);expect(vi.getTimerCount()).toBe(0);expect(h.complete).not.toHaveBeenCalled()
})
test('E-r1-I1 产品顺序：构造不全屏，bounds→screen-saver→show→fullscreen，双尺寸核对',async()=>{
  const h=await start();expect(h.overlay.options.fullscreen).toBeUndefined()
  expect(h.overlay.order).toEqual(['bounds','top:screen-saver','show','fullscreen:true','measure'])
  select(h.overlay,{x:0,y:0,width:100,height:100});expect(await h.job).toEqual({ok:true,text:'字'})
})
for(const event of ['blur','resize'])test(`E-r2-RB2 ${event} 后1079高触发纠正，自身resize不形成嵌套循环`,async()=>{
 const h=await start();native.selfResize=true;h.overlay.heightLoss=1;h.overlay.emit(event)
 await vi.advanceTimersByTimeAsync(0)
 expect(h.overlay.order.filter((s:string)=>s==='correct')).toHaveLength(1)
 expect(h.overlay.getContentBounds()).toEqual(native.displays[0].bounds)
 select(h.overlay,{x:0,y:0,width:100,height:100});expect(await h.job).toEqual({ok:true,text:'字'})
 expect(vi.getTimerCount()).toBe(0)
})
test('E-r2-RB2 运行中纠正后仍超容差取消，零AI，不留下异步rejection',async()=>{
 const h=await start();native.layout='bad';h.overlay.emit('blur');await vi.advanceTimersByTimeAsync(0)
 if(!h.overlay.destroyed)select(h.overlay,{x:0,y:0,width:100,height:100})
 expect(await h.job).toMatchObject({reason:'capture-failed'});expect(h.complete).not.toHaveBeenCalled();expect(vi.getTimerCount()).toBe(0)
})
test('E-r2-RB2 纠正后容许差1，延迟自身resize不反复全屏；真实尺寸再变才重新纠正',async()=>{
 const h=await start();native.selfResize=true;h.overlay.persistentLoss=1;h.overlay.emit('blur');await vi.advanceTimersByTimeAsync(0)
 h.overlay.emit('resize');await vi.advanceTimersByTimeAsync(0)
 const first=h.overlay.order.filter((s:string)=>s==='correct').length
 h.overlay.persistentLoss=0;h.overlay.emit('resize');await vi.advanceTimersByTimeAsync(0)
 h.overlay.persistentLoss=1;h.overlay.emit('blur');await vi.advanceTimersByTimeAsync(0)
 const second=h.overlay.order.filter((s:string)=>s==='correct').length
 select(h.overlay,{x:0,y:0,width:100,height:100});expect(await h.job).toEqual({ok:true,text:'字'})
 expect(first).toBe(1);expect(second).toBe(2);expect(vi.getTimerCount()).toBe(0)
})
test('E-r2-RB1 诊断就绪后每500ms心跳，真实IPC取消后停止并输出结束',async()=>{
 vi.stubEnv('GCJL_SHOT_DEBUG','1');const output=vi.spyOn(process.stdout,'write').mockImplementation(()=>true)
 const h=await start();await vi.advanceTimersByTimeAsync(1500)
 const stages=()=>output.mock.calls.map(([line])=>String(line)).filter(s=>s.startsWith('[capture-shot] ')).map(s=>JSON.parse(s.slice(15)).stage)
 expect(stages()).toContain('ready');expect(stages().filter(s=>s==='heartbeat')).toHaveLength(3)
 native.ipc.get('capture-shot:cancel')!({sender:h.owner.webContents,senderFrame:h.owner.webContents.mainFrame},'one')
 expect(await h.job).toMatchObject({reason:'cancelled'});await vi.advanceTimersByTimeAsync(1000)
 expect(stages().filter(s=>s==='heartbeat')).toHaveLength(3);expect(stages()).toContain('cancel');expect(stages()).toContain('end');expect(vi.getTimerCount()).toBe(0)
})
test('E-r1-I1 尺寸不符只纠正一次，再核对通过才进入 OCR',async()=>{
  native.layout='once';const h=await start()
  expect(h.overlay.order.filter((s:string)=>s==='measure')).toHaveLength(2)
  expect(h.overlay.order.filter((s:string)=>s==='correct')).toHaveLength(1)
  select(h.overlay,{x:0,y:0,width:100,height:100});expect(await h.job).toEqual({ok:true,text:'字'})
})
for(const mode of ['bad','page'] as const)test(`E-r1-I1 ${mode} 系统或页面尺寸仍不符取消、零 AI 请求、销毁所有选窗`,async()=>{
  native.layout=mode;const h=await start()
  if(!h.overlay.destroyed)select(h.overlay,{x:0,y:0,width:100,height:100})
  expect(await h.job).toMatchObject({reason:'capture-failed',message:'没能截取屏幕，可以直接打字记下来。'})
  expect(h.complete).not.toHaveBeenCalled();expect(h.overlay.destroyed).toBe(true)
})
test('E-r1-I3/m6 两块分数缩放屏只 getSources 一次，用所选屏实际图像裁剪',async()=>{
  native.displays=[{id:1,bounds:{x:0,y:0,width:1707,height:960},scaleFactor:1.5},{id:2,bounds:{x:-1098,y:0,width:1098,height:618},scaleFactor:1.75}]
  native.sources.mockResolvedValue([{display_id:'1',thumbnail:image(2560,1440)},{display_id:'2',thumbnail:image(1920,1080)}])
  const h=await start();expect(native.sources).toHaveBeenCalledTimes(1)
  select(native.windows[2],{x:0,y:0,width:1098,height:618});expect(await h.job).toEqual({ok:true,text:'字'})
  expect(native.crop).toHaveBeenCalledWith({x:0,y:0,width:1920,height:1080})
})
