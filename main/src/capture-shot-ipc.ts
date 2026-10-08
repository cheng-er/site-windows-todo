import { CAPTURE_FAILED_MESSAGE,type CaptureShotResult } from '@core/capture/shot.ts'
import type { ShotChoice } from './capture-shot-service.ts'
import {createShotDiagnostics,guardShotCallback,type ShotDiagnostics,type ShotFocusEvidence} from './capture-shot-debug.ts'

interface Frame {url:string}
interface Contents {id:number;mainFrame:Frame;isDestroyed?():boolean;on(event:string,listener:(...args:any[])=>void):unknown}
interface ShotWindow {webContents:Contents;isDestroyed():boolean;on(event:string,listener:(...args:any[])=>void):unknown}
interface ShotEvent {sender:Contents;senderFrame:Frame|null}
interface ShotActions {start(id:number,requestId:string):Promise<CaptureShotResult>;cancel(id:number,requestId?:string,restore?:boolean):void;hidden(id:number):void}
const requestIdOk=(id:unknown):id is string=>typeof id==='string'&&id.length>0&&id.length<=128
/** 只登记随手记和框选窗口；主框架、窗口对象和精确本地页面 URL 三项同时校验。 */
export class CaptureShotIpc {
  readonly #owners=new Map<number,{win:ShotWindow;contents:Contents;url:string}>()
  readonly #selectors=new Map<number,{win:ShotWindow;contents:Contents;url:string;owner:number;displayId:number}>()
  readonly #actions:ShotActions
  readonly #choose:(id:number,choice:ShotChoice|null)=>void
  readonly #debug:ShotDiagnostics
  constructor(actions:ShotActions,choose:(id:number,choice:ShotChoice|null)=>void,debug=createShotDiagnostics()){this.#actions=actions;this.#choose=choose;this.#debug=debug}
  #callback(id:number,callback:()=>void):void {guardShotCallback(this.#debug,id,callback,()=>this.#actions.cancel(id,undefined,false))}
  #senderId(event:ShotEvent):number|null {
    let id:number|null=null
    guardShotCallback(this.#debug,0,()=>{if(!event.sender.isDestroyed?.())id=event.sender.id})
    return id
  }
  #trusted(event:ShotEvent,entry:{win:ShotWindow;contents:Contents;url:string}|undefined):boolean {
    let trusted=false
    guardShotCallback(this.#debug,0,()=>{trusted=!!entry&&!entry.win.isDestroyed()&&!entry.contents.isDestroyed?.()&&event.sender===entry.contents&&!!event.senderFrame&&event.senderFrame===entry.contents.mainFrame&&event.senderFrame.url===entry.url})
    return trusted
  }
  registerOwner(win:ShotWindow,url=win.webContents.mainFrame.url):void {
    const contents=win.webContents,id=contents.id;this.#owners.set(id,{win,contents,url})
    const cancel=()=>this.#callback(id,()=>this.#actions.cancel(id,undefined,false))
    win.on('hide',()=>this.#callback(id,()=>{if(!win.isDestroyed())this.#actions.hidden(id)}))
    win.on('closed',()=>{this.#owners.delete(id);cancel()})
    contents.on('render-process-gone',cancel);contents.on('will-navigate',cancel)
    contents.on('did-start-navigation',(_event,_url,_inPlace,isMain)=>{if(isMain)cancel()})
  }
  registerSelector(win:ShotWindow,owner:number,displayId:number,url=win.webContents.mainFrame.url):void {
    const contents=win.webContents,id=contents.id;this.#selectors.set(id,{win,contents,url,owner,displayId})
    const cancel=()=>this.#callback(owner,()=>this.#choose(owner,null))
    win.on('closed',()=>{this.#selectors.delete(id);cancel()})
    contents.on('render-process-gone',cancel);contents.on('will-navigate',cancel)
  }
  async start(event:ShotEvent,requestId:unknown):Promise<CaptureShotResult> {
    const id=this.#senderId(event)
    if(id===null||!this.#trusted(event,this.#owners.get(id)))return{ok:false,reason:'forbidden',message:'操作没有完成，请重试。'}
    if(!requestIdOk(requestId))return{ok:false,reason:'bad-params',message:'操作没有完成，请重试。'}
    try{return await this.#actions.start(id,requestId)}catch{this.#debug.stage('callback-error',id);return {ok:false,reason:'capture-failed',message:CAPTURE_FAILED_MESSAGE}}
  }
  cancel(event:ShotEvent,requestId:unknown):void {
    const id=this.#senderId(event)
    if(id!==null&&this.#trusted(event,this.#owners.get(id))&&requestIdOk(requestId))this.#callback(id,()=>this.#actions.cancel(id,requestId))
  }
  inputFocus(event:ShotEvent,raw:unknown):void {
    const id=this.#senderId(event)
    if(id===null||!this.#trusted(event,this.#owners.get(id))||!raw||typeof raw!=='object'||Array.isArray(raw))return
    const value=raw as Record<string,unknown>
    if(Object.keys(value).length!==4||!['selectionStart','selectionEnd','valueLength'].every(k=>Number.isSafeInteger(value[k])&&(value[k] as number)>=0)||typeof value.activeElementIsInput!=='boolean')return
    this.#debug.stage('input-focus',id,{
      selectionStart:value.selectionStart,selectionEnd:value.selectionEnd,valueLength:value.valueLength,activeElementIsInput:value.activeElementIsInput,
    } as ShotFocusEvidence)
  }
  selected(event:ShotEvent,raw:unknown):void {
    const id=this.#senderId(event),entry=id===null?undefined:this.#selectors.get(id)
    if(!this.#trusted(event,entry)||!entry||!raw||typeof raw!=='object'||Array.isArray(raw))return
    const rect=raw as Record<string,unknown>
    if(Object.keys(rect).length!==4||!['x','y','width','height'].every(k=>typeof rect[k]==='number'&&Number.isFinite(rect[k])))return
    this.#callback(entry.owner,()=>this.#choose(entry.owner,{displayId:entry.displayId,rect:{x:rect.x as number,y:rect.y as number,width:rect.width as number,height:rect.height as number}}))
  }
  viewport(event:ShotEvent,raw:unknown):{windowId:number;requestId:string;width:number;height:number}|null {
    const id=this.#senderId(event)
    if(id===null||!this.#trusted(event,this.#selectors.get(id))||!raw||typeof raw!=='object'||Array.isArray(raw))return null
    const value=raw as Record<string,unknown>
    if(Object.keys(value).length!==3||!requestIdOk(value.requestId)||typeof value.width!=='number'||typeof value.height!=='number'||!Number.isFinite(value.width)||!Number.isFinite(value.height)||value.width<=0||value.height<=0)return null
    return {windowId:id,requestId:value.requestId,width:value.width,height:value.height}
  }
  selectorCancelled(event:ShotEvent):void {
    const id=this.#senderId(event),entry=id===null?undefined:this.#selectors.get(id)
    if(entry&&this.#trusted(event,entry))this.#callback(entry.owner,()=>this.#choose(entry.owner,null))
  }
}
