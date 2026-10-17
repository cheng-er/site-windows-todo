import { app, BrowserWindow, desktopCapturer, ipcMain, screen, type NativeImage } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { AiGateway } from '@core/service/ai-gateway.ts'
import { CaptureShotService, type ShotChoice } from './capture-shot-service.ts'
import { CaptureShotIpc } from './capture-shot-ipc.ts'
import { fitShotSize } from './capture-shot-geometry.ts'
import { prepareShotWindow, ShotViewportMeasurements, watchShotWindow } from './capture-shot-layout.ts'
import {createShotDiagnostics,guardShotCallback} from './capture-shot-debug.ts'
import { pinFloatingWindow } from './capture-topmost.ts'

/** 按鼠标所在屏选框选窗。该屏不在列表里时用下标 0，会话开始的初始焦点也走这里。 */
function pickSelectorByMouseScreen<T extends {displayId:number}>(rows:T[]):{row:T|undefined;onMouseScreen:boolean}{
  if(!rows.length)return{row:undefined,onMouseScreen:false}
  const focusDisplay=screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  const index=rows.findIndex(row=>row.displayId===focusDisplay.id)
  if(index>=0)return{row:rows[index],onMouseScreen:true}
  return{row:rows[0],onMouseScreen:false}
}
function selectorUsable(win:BrowserWindow):boolean{return !win.isDestroyed()&&win.isVisible()}

export function captureShotWindowOptions(bounds:{x:number;y:number;width:number;height:number},preload:string) {
  return {...bounds,frame:false,show:false,skipTaskbar:true,minimizable:false,backgroundColor:'#000000',webPreferences:{preload,contextIsolation:true,nodeIntegration:false,sandbox:true,webSecurity:true}}
}
/** 专用 IPC，图像只下发到本地框选窗，从不发给随手记页。 */
export function createCaptureShotWindows(gateway:AiGateway,devUrl:string|undefined) {
  let closing = false
  const owners=new Map<number,BrowserWindow>()
  const selectors=new Map<number,{win:BrowserWindow;windowId:number;displayId:number}[]>()
  const initialFocus=new Map<number,BrowserWindow>()
  const choices=new Map<number,(choice:ShotChoice|null|Error)=>void>()
  const measurements=new ShotViewportMeasurements()
  const watches=new Map<number,()=>void>(),debug=createShotDiagnostics()
  const url=(page:string)=>devUrl?`${devUrl.replace(/\/?$/,'/')}${page}`:pathToFileURL(join(__dirname,'..','renderer',page)).href
  const disposeSelector=(owner:number,windowId:number):boolean=>{
    const stop=watches.get(windowId);watches.delete(windowId)
    let failed=false
    guardShotCallback(debug,owner,()=>stop?.(),()=>{failed=true})
    guardShotCallback(debug,owner,()=>measurements.close(windowId),()=>{failed=true})
    return !failed
  }
  const closeSelectors=(id:number):void=>{
    const finish=choices.get(id);choices.delete(id);finish?.(null)
    const windows=selectors.get(id)
    let failed=false,allClosed=true
    for(const {win,windowId} of windows??[]){
      if(!disposeSelector(id,windowId))failed=true
      guardShotCallback(debug,id,()=>{if(!win.isDestroyed())win.destroy()},()=>{failed=true})
      if(!win.isDestroyed()){allClosed=false;failed=true}
    }
    // 关失败的窗口仍归本适配器管理；finally 与下一次请求都可以继续清理。
    if(allClosed){selectors.delete(id);initialFocus.delete(id)}
    if(failed)throw Error('框选窗口关闭失败')
  }
  const restore=(id:number):void=>{
    const w=owners.get(id)
    let failed=false
    guardShotCallback(debug,id,()=>{
      if(!w||w.isDestroyed())return
      w.show();if(w.isDestroyed())return
      pinFloatingWindow(w);if(w.isDestroyed())return
      w.focus();if(w.isDestroyed())return
      const contents=w.webContents
      if(!contents.isDestroyed())contents.send('capture-shot:focus')
    },()=>{failed=true})
    if(failed)throw Error('随手记窗口恢复失败')
  }
  const service=new CaptureShotService<NativeImage>({
    gateway,restore,closeSelectors,debug,
    hide:async(id,signal)=>{
      closeSelectors(id)
      const w=owners.get(id)
      if(!w||w.isDestroyed())throw Error('小窗已关闭')
      if(w.isVisible())await new Promise<void>(resolve=>{w.once('hide',()=>resolve());w.hide()})
      if(w.isDestroyed())throw Error('小窗已关闭')
      if(w.isVisible())throw Error('小窗尚未隐藏')
      // hide 事件确认状态；再让 Windows 合成器撤掉上一帧，实验用像素对照验证过。
      await new Promise<void>(resolve=>{const done=():void=>{clearTimeout(timer);signal.removeEventListener('abort',done);resolve()};const timer=setTimeout(done,150);signal.addEventListener('abort',done,{once:true});if(signal.aborted)done()})
    },
    capture:async(signal)=>{
      const captured=[]
      const displays=screen.getAllDisplays()
      if(!displays.length)throw Error('没有可截取的屏幕')
      const size={width:Math.max(...displays.map(d=>Math.round(d.bounds.width*d.scaleFactor))),height:Math.max(...displays.map(d=>Math.round(d.bounds.height*d.scaleFactor)))}
      signal.throwIfAborted()
      const sources=await desktopCapturer.getSources({types:['screen'],thumbnailSize:size,fetchWindowIcons:false})
      signal.throwIfAborted()
      for(const display of displays){
        signal.throwIfAborted()
        const source=sources.find(s=>s.display_id===String(display.id))
        if(!source||source.thumbnail.isEmpty())throw Error('没能截取屏幕')
        const actual=source.thumbnail.getSize()
        captured.push({display:{id:display.id,bounds:display.bounds,scaleFactor:display.scaleFactor},image:source.thumbnail,imageSize:actual})
      }
      return captured
    },
    select:async(id,screens,signal)=>{
      const windows:{win:BrowserWindow;windowId:number;displayId:number}[]=[];selectors.set(id,windows)
      const answer=new Promise<ShotChoice|null|Error>(resolve=>choices.set(id,resolve))
      for(const source of screens){
        signal.throwIfAborted()
        debug.stage('window',id)
        const w=new BrowserWindow(captureShotWindowOptions(source.display.bounds,join(__dirname,'capture-shot-preload.cjs')))
        const contents=w.webContents,windowId=contents.id
        windows.push({win:w,windowId,displayId:source.display.id});channels.registerSelector(w,id,source.display.id,url('capture-shot.html'))
        const closed=():void=>{disposeSelector(id,windowId)}
        w.on('closed',closed)
        contents.on('render-process-gone',closed)
        contents.setWindowOpenHandler(()=>({action:'deny'}))
        contents.on('will-navigate',event=>{guardShotCallback(debug,id,()=>event.preventDefault(),()=>service.cancel(id))})
        if(devUrl)await w.loadURL(url('capture-shot.html'))
        else await w.loadFile(join(__dirname,'..','renderer','capture-shot.html'))
        signal.throwIfAborted()
        if(w.isDestroyed())throw Error('框选窗口已关闭')
        contents.send('capture-shot:image',{image:source.image.toDataURL(),width:source.display.bounds.width,height:source.display.bounds.height})
        if(!await prepareShotWindow(w,source.display.bounds,measurements,signal,debug))throw Error('框选窗口尺寸不一致')
        watches.set(windowId,watchShotWindow(w,source.display.bounds,measurements,signal,()=>choices.get(id)?.(Error('框选窗口尺寸不一致')),debug))
      }
      const picked=pickSelectorByMouseScreen(windows)
      const focused=picked.row?.win
      if(focused)initialFocus.set(id,focused)
      debug.stage('ready',id)
      const stop=debug.heartbeat(id)
      try{
        debug.stage('focus',id);if(focused&&!focused.isDestroyed())focused.focus();debug.stage('focused',id)
        const result=await answer
        if(result instanceof Error)throw result
        return result
      }finally{stop()}
    },
    encode:(image,crop)=>{const selected=image.crop(crop),size=fitShotSize(selected.getSize());return selected.resize(size).toPNG()},
    onReading:id=>{guardShotCallback(debug,id,()=>{const win=owners.get(id);if(win&&!win.isDestroyed())win.webContents.send('capture-shot:reading')},()=>service.cancel(id,undefined,false))},
  })
  const choose=(id:number,choice:ShotChoice|null):void=>{
    const finish=choices.get(id)
    if(finish){choices.delete(id);finish(choice);if(choice===null)service.cancel(id)}
  }
  const channels=new CaptureShotIpc(service,choose,debug)
  ipcMain.handle('capture-shot:start',(event,id:unknown)=>closing
    ? Promise.resolve({ok:false,reason:'cancelled',message:'闪记正在退出。'}) : channels.start(event,id))
  ipcMain.on('capture-shot:cancel',(event,id:unknown)=>channels.cancel(event,id))
  if(process.env['GCJL_SHOT_DEBUG']==='1')ipcMain.on('capture-shot:input-focus',(event,raw:unknown)=>channels.inputFocus(event,raw))
  ipcMain.on('capture-shot:selected',(event,rect:unknown)=>channels.selected(event,rect))
  ipcMain.on('capture-shot:selector-cancel',event=>channels.selectorCancelled(event))
  ipcMain.on('capture-shot:viewport',(event,raw:unknown)=>{
    guardShotCallback(debug,0,()=>{const value=channels.viewport(event,raw);if(value)measurements.report(value.windowId,value.requestId,value)})
  })
  app.once('before-quit',()=>{closing=true;for(const id of owners.keys())guardShotCallback(debug,id,()=>service.cancel(id,undefined,false))})
  return {
    registerOwner:(win:BrowserWindow):void=>{
      const id=win.webContents.id;owners.set(id,win);channels.registerOwner(win,url('capture.html'))
      win.on('closed',()=>owners.delete(id))
    },
    isSelecting:():boolean=>service.isSelecting(),
    refocusSelectors:():void=>{
      if(!service.isSelecting())return
      const groups=[...selectors.entries()].filter(([owner])=>service.isOwnerSelecting(owner))
      guardShotCallback(debug,groups[0]?.[0]??0,()=>{
        const rows=groups.flatMap(([,list])=>list)
        if(rows.some(row=>!row.win.isDestroyed()&&row.win.isFocused()))return
        const picked=pickSelectorByMouseScreen(rows)
        const chosen=picked.onMouseScreen?picked.row?.win:undefined
        if(chosen&&selectorUsable(chosen)){chosen.focus();return}
        for(const [owner] of groups){
          const initial=initialFocus.get(owner)
          if(initial&&selectorUsable(initial)){initial.focus();return}
        }
      })
    },
  }
}
