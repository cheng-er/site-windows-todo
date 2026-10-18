import {EventEmitter} from 'node:events'
import {afterEach,expect,test,vi} from 'vitest'
import {createShotDiagnostics} from '../src/capture-shot-debug'
import {CaptureShotIpc} from '../src/capture-shot-ipc'
const bridge=vi.hoisted(()=>({exposeInMainWorld:vi.fn(),send:vi.fn()}))
vi.mock('electron',()=>({contextBridge:{exposeInMainWorld:bridge.exposeInMainWorld},ipcRenderer:{on:vi.fn(),send:bridge.send}}))
afterEach(()=>{vi.unstubAllEnvs();vi.clearAllMocks()})
test('E-r11-R10RI1 preload仅GCJL_SHOT_DEBUG=1暴露数字证据桥，其余模式不发IPC',async()=>{
 for(const flag of ['0','true','1']){
  vi.stubEnv('GCJL_SHOT_DEBUG',flag);vi.resetModules();await import('../src/preload')
  const api=bridge.exposeInMainWorld.mock.calls.at(-1)![1]
  if(flag!=='1')expect(api.reportCaptureShotFocus).toBeUndefined()
  else{expect(typeof api.reportCaptureShotFocus).toBe('function');api.reportCaptureShotFocus({selectionStart:2,selectionEnd:2,valueLength:2,activeElementIsInput:true});expect(bridge.send).toHaveBeenCalledWith('capture-shot:input-focus',{selectionStart:2,selectionEnd:2,valueLength:2,activeElementIsInput:true})}
 }
})
test('E-r11-R10RI1 stage只接受登记原话页面主框架的完整数字证据，原话和额外字段拒绝',()=>{
 const write=vi.fn(),debug=createShotDiagnostics({GCJL_SHOT_DEBUG:'1'},write)
 const contents=Object.assign(new EventEmitter(),{id:7,mainFrame:{url:'file:///capture.html'},isDestroyed:()=>false})
 const win=Object.assign(new EventEmitter(),{webContents:contents,isDestroyed:()=>false})
 const ipc=new CaptureShotIpc({start:vi.fn(),cancel:vi.fn(),hidden:vi.fn()},vi.fn(),debug) as any
 ipc.registerOwner(win);const event={sender:contents,senderFrame:contents.mainFrame}
 const evidence={selectionStart:2,selectionEnd:2,valueLength:2,activeElementIsInput:true}
 expect(typeof ipc.inputFocus).toBe('function')
 ipc.inputFocus(event,evidence)
 expect(JSON.parse(write.mock.calls[0]![0].slice('[capture-shot] '.length))).toEqual({stage:'input-focus',windowId:7,...evidence})
 for(const bad of [{...evidence,text:'原话'},{...evidence,selectionStart:undefined},{...evidence,selectionEnd:'2'},{...evidence,valueLength:NaN},{...evidence,activeElementIsInput:1}])ipc.inputFocus(event,bad)
 ipc.inputFocus({...event,senderFrame:{url:contents.mainFrame.url}},evidence)
 expect(write).toHaveBeenCalledTimes(1)
 const silent=vi.fn(),off=new CaptureShotIpc({start:vi.fn(),cancel:vi.fn(),hidden:vi.fn()},vi.fn(),createShotDiagnostics({},silent)) as any
 off.registerOwner(win);off.inputFocus(event,evidence);expect(silent).not.toHaveBeenCalled()
})
