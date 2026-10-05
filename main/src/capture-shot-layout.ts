import type { ShotRect } from './capture-shot-geometry.ts'
import {createShotDiagnostics,guardShotCallback,type ShotDiagnostics} from './capture-shot-debug.ts'

type Size={width:number;height:number}
interface Contents {id:number;send(channel:string,id:string):void}
interface LayoutWindow {
  webContents:Contents
  isDestroyed():boolean
  setBounds(bounds:ShotRect):void
  setContentBounds(bounds:ShotRect):void
  getContentBounds():ShotRect
  setAlwaysOnTop(on:boolean,level:'screen-saver'):void
  setFullScreen(on:boolean):void
  show():void
}

/** 分数缩放容许各边及页面宽高有一逻辑像素取整误差，不能累计成两像素。 */
export function shotLayoutMatches(content:ShotRect,viewport:Size,bounds:ShotRect):boolean {
  if(![content.x,content.y,content.width,content.height,viewport.width,viewport.height].every(Number.isFinite)||content.width<=0||content.height<=0||viewport.width<=0||viewport.height<=0)return false
  return Math.abs(content.x-bounds.x)<=1&&Math.abs(content.y-bounds.y)<=1
    &&Math.abs(content.x+content.width-bounds.x-bounds.width)<=1&&Math.abs(content.y+content.height-bounds.y-bounds.height)<=1
    &&Math.abs(viewport.width-bounds.width)<=1&&Math.abs(viewport.height-bounds.height)<=1
}
const same=(a:ShotRect,b:ShotRect):boolean=>a.x===b.x&&a.y===b.y&&a.width===b.width&&a.height===b.height
function correctShotWindow(win:LayoutWindow,bounds:ShotRect):void {
  win.setFullScreen(false);win.setBounds(bounds);win.setContentBounds(bounds);win.setFullScreen(true)
}

/** 页面通过 preload 私有消息回报尺寸；不向框选页面增加可调用的 IPC。 */
export class ShotViewportMeasurements {
  readonly #pending=new Map<number,{id:string;resolve:(size:Size)=>void;reject:(error:Error)=>void}>()
  #nextId=0
  get pendingCount():number{return this.#pending.size}
  measure(contents:Contents,signal:AbortSignal):Promise<Size> {
    signal.throwIfAborted()
    const windowId=contents.id
    this.close(windowId)
    return new Promise((resolve,reject)=>{
      const id=`layout-${++this.#nextId}`
      const clean=():void=>{clearTimeout(timer);signal.removeEventListener('abort',abort);this.#pending.delete(windowId)}
      const fail=(error:Error):void=>{clean();reject(error)}
      const abort=():void=>fail(new DOMException('取消','AbortError'))
      const timer=setTimeout(()=>fail(Error('框选页面没有回报尺寸')),1000)
      this.#pending.set(windowId,{id,resolve:size=>{clean();resolve(size)},reject:fail})
      signal.addEventListener('abort',abort,{once:true})
      try{contents.send('capture-shot:measure',id)}catch(error){fail(error instanceof Error?error:Error('框选页面没有回报尺寸'))}
    })
  }
  report(windowId:number,requestId:string,size:Size):void {
    const pending=this.#pending.get(windowId)
    if(pending?.id===requestId)pending.resolve(size)
  }
  close(windowId:number):void {this.#pending.get(windowId)?.reject(Error('框选窗口已关闭'))}
}

/** 先显示再全屏；核对系统和页面两套尺寸，最多纠正一次。 */
export async function prepareShotWindow(win:LayoutWindow,bounds:ShotRect,measurements:ShotViewportMeasurements,signal:AbortSignal,debug?:ShotDiagnostics):Promise<boolean> {
  signal.throwIfAborted()
  if(win.isDestroyed())return false
  const contents=win.webContents,windowId=contents.id
  win.setBounds(bounds);win.setAlwaysOnTop(true,'screen-saver');win.show();win.setFullScreen(true)
  for(let attempt=0;attempt<2;attempt++){
    if(win.isDestroyed())return false
    debug?.stage('measure',windowId)
    const viewport=await measurements.measure(contents,signal)
    signal.throwIfAborted()
    if(win.isDestroyed())return false
    const content=win.getContentBounds()
    if(shotLayoutMatches(content,viewport,bounds))return true
    if(attempt===0){debug?.stage('correct',windowId);correctShotWindow(win,bounds)}
  }
  return false
}

/** 失焦/缩放后尝试恢复精确覆盖，纠正后的确认仍容许±1；单窗口单次在途，避免自身 resize 递归。 */
export function watchShotWindow(win:LayoutWindow&{on(event:'blur'|'resize',listener:()=>void):unknown;removeListener(event:'blur'|'resize',listener:()=>void):unknown},bounds:ShotRect,measurements:ShotViewportMeasurements,signal:AbortSignal,failed:()=>void,debug?:ShotDiagnostics):()=>void {
  let stopped=false,running=false
  if(win.isDestroyed())return ()=>{}
  const contents=win.webContents,windowId=contents.id
  const diagnostics=debug??createShotDiagnostics()
  let settled:ShotRect|null=null
  const check=():void=>{
    if(stopped||running||signal.aborted||win.isDestroyed())return
    running=true
    void (async()=>{
      const content=win.getContentBounds()
      if(same(content,bounds)){settled=null;return}
      // 纠正后仍可能有合法取整差；忽略延迟到达的同尺寸事件，尺寸再次变化则重新核对。
      if(settled&&same(content,settled))return
      debug?.stage('correct',windowId);correctShotWindow(win,bounds)
      debug?.stage('measure',windowId)
      const viewport=await measurements.measure(contents,signal)
      if(!stopped&&!signal.aborted&&!win.isDestroyed()){
        const corrected=win.getContentBounds()
        if(!shotLayoutMatches(corrected,viewport,bounds))guardShotCallback(diagnostics,windowId,failed)
        else settled={...corrected}
      }
    })().catch(()=>{if(!stopped&&!signal.aborted)guardShotCallback(diagnostics,windowId,()=>{diagnostics.stage('callback-error',windowId);failed()})}).finally(()=>{running=false})
  }
  const stop=():void=>{
    stopped=true;win.removeListener('blur',check);win.removeListener('resize',check);signal.removeEventListener('abort',stop)
  }
  win.on('blur',check);win.on('resize',check);signal.addEventListener('abort',stop,{once:true})
  return stop
}
