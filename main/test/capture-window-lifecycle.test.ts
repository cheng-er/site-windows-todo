import {afterEach,expect,test,vi} from 'vitest'
import {openDb} from '@core/db.ts'
const native=vi.hoisted(()=>({windows:[] as any[],height:null as any,destroyedReads:0,rejectLoad:null as any}))
vi.mock('electron',async()=>{
  const {EventEmitter}=await import('node:events')
  class Window extends EventEmitter {
    destroyed=false;visible=false;focused=false
    contents=Object.assign(new EventEmitter(),{id:1,mainFrame:{url:''},isLoading:()=>false,send:vi.fn(),setWindowOpenHandler:vi.fn()})
    constructor(){super();native.windows.push(this)}
    alive(){if(this.destroyed){native.destroyedReads++;throw Error('Object has been destroyed')}}
    get webContents(){this.alive();return this.contents}
    isDestroyed(){return this.destroyed}isVisible(){this.alive();return this.visible}isFocused(){this.alive();return this.focused}
    show(){this.alive();this.visible=true}hide(){this.alive();this.visible=false;this.emit('hide')}
    focus(){this.alive();this.focused=true}blur(){this.alive();this.focused=false;this.emit('blur')}
    setBounds(){this.alive()}getBounds(){this.alive();return {x:0,y:0,width:688,height:200}}setAlwaysOnTop(){this.alive()}
    loadFile(){return new Promise<void>((_r,reject)=>{native.rejectLoad=reject})}
    destroy(){this.alive();this.destroyed=true;this.visible=false;this.emit('closed')}
  }
  return {BrowserWindow:Window,globalShortcut:{register:()=>true,unregister:vi.fn()},screen:{getCursorScreenPoint:()=>({x:0,y:0}),getDisplayNearestPoint:()=>({workArea:{x:0,y:0,width:1920,height:1080}})},shell:{openExternal:vi.fn()},ipcMain:{on:(_c:string,f:any)=>{native.height=f},off:vi.fn()}}
})
vi.mock('../src/ipc.ts',()=>({trustWindow:vi.fn()}))
vi.mock('../src/capture-shot-window.ts',()=>({createCaptureShotWindows:()=>({registerOwner:vi.fn(),isSelecting:()=>false,refocusSelectors:()=>{}})}))
import {startCapture} from '../src/capture-window'
afterEach(()=>{native.windows=[];native.height=null;native.rejectLoad=null;native.destroyedReads=0;vi.restoreAllMocks()})
test('E-r3-RB3 随手记关闭后迟到高度与失焦不读已毁窗口；重复关闭安全',async()=>{
  const db=openDb(':memory:');db.exec('CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT)')
  try{
    const svc=startCapture({db,devUrl:undefined,ownedElsewhere:()=>false});svc.toggle()
    const win=native.windows[0],contents=win.webContents,onHeight=native.height
    win.destroy()
    expect(()=>{onHeight({sender:contents},400);win.emit('blur');win.emit('closed')}).not.toThrow()
    native.rejectLoad(Error('销毁后页面加载中止'));await Promise.resolve();await Promise.resolve()
    expect(native.destroyedReads).toBe(0)
  }finally{db.close()}
})
test('E-r3-RB3 窗口加载失败只进入诊断，不产生未处理 rejection',async()=>{
  const db=openDb(':memory:');db.exec('CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT)')
  try{
    const svc=startCapture({db,devUrl:undefined,ownedElsewhere:()=>false});svc.toggle()
    native.rejectLoad(Error('加载失败'));await Promise.resolve();await Promise.resolve()
    expect(native.destroyedReads).toBe(0);native.windows[0].destroy()
  }finally{db.close()}
})
