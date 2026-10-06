import type { AiGateway } from '@core/service/ai-gateway.ts'
import { readCaptureShot, CAPTURE_FAILED_MESSAGE, CAPTURE_BUSY_MESSAGE, type CaptureShotResult } from '@core/capture/shot.ts'
import { physicalCrop, type ShotDisplay, type ShotRect } from './capture-shot-geometry.ts'
import {createShotDiagnostics,type ShotDiagnostics} from './capture-shot-debug.ts'

export interface ShotScreen<Image> { display:ShotDisplay; image:Image; imageSize:{width:number;height:number} }
export interface ShotChoice { displayId:number; rect:ShotRect }
export interface CaptureShotDeps<Image> {
  gateway:AiGateway
  hide:(windowId:number,signal:AbortSignal)=>Promise<void>
  restore:(windowId:number)=>void
  capture:(signal:AbortSignal)=>Promise<ShotScreen<Image>[]>
  select:(windowId:number,screens:ShotScreen<Image>[],signal:AbortSignal)=>Promise<ShotChoice|null>
  closeSelectors:(windowId:number)=>void
  encode:(image:Image,crop:ShotRect)=>Buffer
  onReading:(windowId:number)=>void
  debug?:ShotDiagnostics
}
interface ShotSession<Image> { id:string; controller:AbortController; screens:ShotScreen<Image>[]; restore:boolean; phase:'hiding'|'selecting'|'reading' }
const cancelled:CaptureShotResult={ok:false,reason:'cancelled',message:'取消'}
function interruptible<T>(job:Promise<T>,signal:AbortSignal):Promise<T> {
  return new Promise((resolve,reject)=>{
    const abort=()=>reject(new DOMException('取消','AbortError'))
    if(signal.aborted){abort();return}
    signal.addEventListener('abort',abort,{once:true})
    job.then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort))
  })
}
/** 每个窗口一个会话，所有图像引用仅在会话内；结束/取消立即清空。 */
export class CaptureShotService<Image> {
  readonly #deps:CaptureShotDeps<Image>
  readonly #sessions=new Map<number,ShotSession<Image>>()
  readonly #debug:ShotDiagnostics
  constructor(deps:CaptureShotDeps<Image>){this.#deps=deps;this.#debug=deps.debug??createShotDiagnostics()}
  get activeCount():number{return this.#sessions.size}
  get imageCount():number{return [...this.#sessions.values()].reduce((n,s)=>n+s.screens.length,0)}
  /** 小窗因截图隐藏到 restore 完成前为真；读取阶段小窗已回来，快捷键走原来的开合。 */
  isSelecting():boolean{return [...this.#sessions.values()].some(session=>session.phase!=='reading')}
  /** 这一扇随手记是否还在框选（不含读取）。refocus 只碰当前会话的框选窗。 */
  isOwnerSelecting(windowId:number):boolean{const session=this.#sessions.get(windowId);return !!session&&session.phase!=='reading'}
  cancel(windowId:number,requestId?:string,restore=true):void {
    const session=this.#sessions.get(windowId)
    if(!session||(requestId!==undefined&&requestId!==session.id))return
    this.#debug.stage('cancel',windowId)
    session.restore=restore;session.screens.length=0;session.controller.abort()
  }
  hidden(windowId:number):void {
    if(this.#sessions.get(windowId)?.phase==='reading')this.cancel(windowId,undefined,false)
  }
  #png(s:ShotSession<Image>,choice:ShotChoice):string|null {
    const selected=s.screens.find(screen=>screen.display.id===choice.displayId)
    const crop=selected&&physicalCrop(selected.display,choice.rect,selected.imageSize)
    if(!selected||!crop)return null
    // 同步作用域内消费 NativeImage 和 PNG Buffer，异步读取阶段只留请求所需的 base64。
    return this.#deps.encode(selected.image,crop).toString('base64')
  }
  async start(windowId:number,requestId:string):Promise<CaptureShotResult> {
    if(this.#sessions.has(windowId))return {ok:false,reason:'busy',message:CAPTURE_BUSY_MESSAGE}
    if(!this.#deps.gateway.available('vision'))return {ok:false,reason:'not-configured',message:'未配置'}
    const s:ShotSession<Image>={id:requestId,controller:new AbortController(),screens:[],restore:true,phase:'hiding'}
    this.#sessions.set(windowId,s)
    let result:CaptureShotResult=cancelled
    try{result=await this.#run(windowId,s)}finally{
      this.#debug.stage('end',windowId)
      s.screens.length=0
      try{this.#deps.closeSelectors(windowId)}catch{
        this.#debug.stage('callback-error',windowId)
        result={ok:false,reason:'capture-failed',message:CAPTURE_FAILED_MESSAGE}
      }
      if(s.restore)try{this.#deps.restore(windowId)}catch{
        this.#debug.stage('callback-error',windowId)
        result={ok:false,reason:'capture-failed',message:CAPTURE_FAILED_MESSAGE}
      }
      this.#sessions.delete(windowId)
    }
    return result
  }
  async #run(windowId:number,s:ShotSession<Image>):Promise<CaptureShotResult> {
    const signal=s.controller.signal
    try {
      this.#debug.stage('hiding',windowId)
      await interruptible(this.#deps.hide(windowId,signal),signal)
      signal.throwIfAborted()
      this.#debug.stage('capture',windowId)
      s.screens=await interruptible(this.#deps.capture(signal),signal)
      signal.throwIfAborted();s.phase='selecting'
      const choice=await interruptible(this.#deps.select(windowId,s.screens,signal),signal)
      if(!choice)return cancelled
      this.#debug.stage('selection',windowId)
      const png=this.#png(s,choice)
      if(!png)return cancelled
      s.screens.length=0
      this.#deps.closeSelectors(windowId)
      this.#deps.restore(windowId);this.#deps.onReading(windowId)
      s.phase='reading';this.#debug.stage('reading',windowId)
      return await interruptible(readCaptureShot(this.#deps.gateway,png,signal),signal)
    }catch(error){
      if(signal.aborted)return cancelled
      if(s.phase!=='reading')return {ok:false,reason:'capture-failed',message:CAPTURE_FAILED_MESSAGE}
      return {ok:false,reason:'network',message:error instanceof Error?error.message:'出错了'}
    }
  }
}
