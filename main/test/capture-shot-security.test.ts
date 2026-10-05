import { expect, test, vi } from 'vitest'
const boundary=vi.hoisted(()=>({expose:vi.fn(),send:vi.fn(),once:vi.fn(),on:vi.fn()}))
vi.mock('electron',()=>({contextBridge:{exposeInMainWorld:boundary.expose},ipcRenderer:{send:boundary.send,once:boundary.once,on:boundary.on}}))
import { captureShotWindowOptions } from '../src/capture-shot-window'
import '../src/capture-shot-preload'

test('E-S1 框选窗口安全选项和全屏、独立 preload',()=>{
 const bounds={x:-1280,y:0,width:1280,height:720}
 expect(captureShotWindowOptions(bounds,'shot.cjs')).toMatchObject({...bounds,frame:false,skipTaskbar:true,webPreferences:{preload:'shot.cjs',contextIsolation:true,nodeIntegration:false,sandbox:true,webSecurity:true}})
 expect(captureShotWindowOptions(bounds,'shot.cjs')).not.toHaveProperty('fullscreen')
})
test('E-r1-I1 框选 preload 私有回报实际 inner 尺寸，仍只暴露矩形和取消',()=>{
 const handler=boundary.on.mock.calls.find(([ch])=>ch==='capture-shot:measure')?.[1]
 expect(handler).toBeTypeOf('function')
 const frames:Array<()=>void>=[]
 vi.stubGlobal('requestAnimationFrame',(fn:()=>void)=>{frames.push(fn);return frames.length})
 try{
  handler({},'measure-1');expect(frames).toHaveLength(1);frames.shift()!();frames.shift()!()
  expect(boundary.send).toHaveBeenLastCalledWith('capture-shot:viewport',{requestId:'measure-1',width:innerWidth,height:innerHeight})
 }finally{vi.unstubAllGlobals()}
})
test('E-S2 框选 preload 只暴露矩形与取消，图片仅在内部赋给本地 img',()=>{
 boundary.send.mockClear()
 const [name,api]=boundary.expose.mock.calls[0]!
 expect(name).toBe('captureShot');expect(Object.keys(api)).toEqual(['selected','cancel'])
 const rect={x:0,y:0,width:50,height:50};api.selected(rect);api.cancel()
 expect(boundary.send.mock.calls).toEqual([['capture-shot:selected',rect],['capture-shot:selector-cancel']])
 document.body.innerHTML='<img id="screen" />'
 const [channel,accept]=boundary.once.mock.calls[0]!
 expect(channel).toBe('capture-shot:image');accept({},'https://external.invalid/image');expect(document.querySelector('img')!.getAttribute('src')).toBeNull()
 accept({},{image:'data:image/png;base64,PNG',width:1920,height:1080})
 const img=document.querySelector('img')!
 expect(img.getAttribute('src')).toBe('data:image/png;base64,PNG')
 expect(img.dataset.logicalWidth).toBe('1920');expect(img.dataset.logicalHeight).toBe('1080')
 accept({},{image:'data:image/png;base64,BAD',width:NaN,height:1080})
 expect(img.getAttribute('src')).toBe('data:image/png;base64,PNG');document.body.innerHTML=''
})
