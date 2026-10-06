import {isAbsolute,join,relative,resolve,sep} from 'node:path'

export type ShotStage='hiding'|'capture'|'window'|'measure'|'correct'|'ready'|'focus'|'focused'|'selection'|'reading'|'end'|'cancel'|'heartbeat'|'callback-error'|'input-focus'
export interface ShotFocusEvidence {selectionStart:number;selectionEnd:number;valueLength:number;activeElementIsInput:boolean}
export interface ShotDiagnostics {stage(stage:ShotStage,windowId:number,evidence?:ShotFocusEvidence):void;heartbeat(windowId:number):()=>void}
const stdout=(line:string):void=>{process.stdout.write(line)}
/** 默认关闭，无图像/原话/请求体；诊断期间也只写 stdout。 */
export function createShotDiagnostics(env:Record<string,string|undefined>=process.env,write:(line:string)=>void=stdout):ShotDiagnostics {
  const enabled=env['GCJL_SHOT_DEBUG']==='1',timers=new Map<number,ReturnType<typeof setInterval>>()
  const stop=(id:number):void=>{const timer=timers.get(id);if(timer){clearInterval(timer);timers.delete(id)}}
  const stage=(name:ShotStage,windowId:number,evidence?:ShotFocusEvidence):void=>{
    if(!enabled)return
    if(name==='cancel'||name==='end')stop(windowId)
    // 诊断输出不可把关闭 stdout 的错误带回窗口回调。
    try{write(`[capture-shot] ${JSON.stringify({stage:name,windowId,...(name==='input-focus'?evidence:undefined)})}\n`)}catch{/* stdout 已关闭 */}
  }
  return {stage,heartbeat:(windowId:number)=>{
    if(!enabled)return ()=>{}
    stop(windowId)
    const timer=setInterval(()=>stage('heartbeat',windowId),500);timer.unref?.();timers.set(windowId,timer)
    return ()=>{if(timers.get(windowId)===timer)stop(windowId)}
  }}
}

/** 仅保护截图回调；失败须终止当前会话，不向全局安装异常处理器。 */
export function guardShotCallback(debug:ShotDiagnostics,windowId:number,callback:()=>void,failed?:()=>void):boolean {
  try{callback();return true}catch{
    debug.stage('callback-error',windowId)
    if(failed)guardShotCallback(debug,windowId,failed)
    return false
  }
}

/** 专用实机驱动提供 ROOT 时，在单实例锁/开库/建窗前核验实际路径；正常启动不受影响。 */
export function checkShotDebugIsolation(app:{isPackaged:boolean;getPath(name:'userData'):string},env:Record<string,string|undefined>=process.env,write:(line:string)=>void=stdout):boolean {
  const root=env['GCJL_SHOT_DEBUG_ROOT']
  if(env['GCJL_SHOT_DEBUG']!=='1'||!root)return true
  const inside=(value:string|undefined):boolean=>{
    if(!value||!isAbsolute(value)||!isAbsolute(root))return false
    const part=relative(resolve(root),resolve(value))
    return !!part&&part!=='..'&&!part.startsWith(`..${sep}`)&&!isAbsolute(part)
  }
  const userData=resolve(app.getPath('userData')),dbPath=join(userData,'data.db')
  const ok=app.isPackaged&&inside(userData)&&inside(dbPath)&&['APPDATA','LOCALAPPDATA','TEMP','TMP'].every(k=>inside(env[k]))
  write(`[capture-shot-startup] ${JSON.stringify({ok,packaged:app.isPackaged,userData,dbPath})}\n`)
  return ok
}
