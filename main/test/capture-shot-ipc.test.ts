import { EventEmitter } from 'node:events'
import { expect, test, vi } from 'vitest'
import { CaptureShotIpc } from '../src/capture-shot-ipc'

function window(id:number,url='file:///app/capture.html') {
 const wc=Object.assign(new EventEmitter(),{id,mainFrame:{url}})
 return Object.assign(new EventEmitter(),{webContents:wc,isDestroyed:()=>false})
}
function harness() {
 const start=vi.fn(async()=>({ok:true,text:'文字'})),cancel=vi.fn(),hidden=vi.fn(),select=vi.fn(),channel=new CaptureShotIpc({start,cancel,hidden},select),win=window(1)
 channel.registerOwner(win as any)
 const event={sender:win.webContents,senderFrame:win.webContents.mainFrame}
 return{channel,win,event,start,cancel,hidden,select}
}
test('E-I1 主框架和登记窗口及页面都要通过；ID最多128字',async()=>{
 const h=harness();expect(await h.channel.start(h.event,'a')).toEqual({ok:true,text:'文字'});expect(h.start).toHaveBeenCalledTimes(1)
 for(const e of [{...h.event,senderFrame:null},{...h.event,senderFrame:{url:'file:///app/capture.html'}},{sender:window(2).webContents,senderFrame:window(2).webContents.mainFrame}])expect(await h.channel.start(e,'b')).toMatchObject({ok:false,reason:'forbidden'})
 for(const id of ['',null,123,'x'.repeat(129)])expect(await h.channel.start(h.event,id)).toMatchObject({ok:false,reason:'bad-params'})
 h.win.webContents.mainFrame.url='https://evil.invalid';expect(await h.channel.start(h.event,'b')).toMatchObject({ok:false,reason:'forbidden'});expect(h.start).toHaveBeenCalledTimes(1)
})
test('E-I2 取消发送方与ID校验，其他窗口无权取消；关闭导航崩溃取消',()=>{
 const h=harness();h.channel.cancel({...h.event,senderFrame:null},'a');h.channel.cancel(h.event,'x'.repeat(129));expect(h.cancel).not.toHaveBeenCalled()
 h.channel.cancel(h.event,'a');expect(h.cancel).toHaveBeenCalledWith(1,'a')
 h.win.emit('hide');expect(h.hidden).toHaveBeenCalledWith(1)
 for(const e of ['render-process-gone','will-navigate'])h.win.webContents.emit(e)
 h.win.webContents.emit('did-start-navigation',{},'url',false,false);expect(h.cancel).toHaveBeenCalledTimes(3)
 h.win.webContents.emit('did-start-navigation',{},'url',false,true);h.win.emit('closed');expect(h.cancel).toHaveBeenCalledTimes(5)
})
test('E-I3 框选窗口只许自己的主框架提交矩形或取消，非法形状拒绝',()=>{
 const h=harness(),overlay=window(3,'file:///app/capture-shot.html');h.channel.registerSelector(overlay as any,1,20)
 const e={sender:overlay.webContents,senderFrame:overlay.webContents.mainFrame}
 h.channel.selected({...e,senderFrame:{url:overlay.webContents.mainFrame.url}},{x:0,y:0,width:20,height:20});expect(h.select).not.toHaveBeenCalled()
 for(const bad of [null,{}, {x:NaN,y:0,width:10,height:10},{x:0,y:0,width:10,height:10,displayId:999}])h.channel.selected(e,bad)
 expect(h.select).not.toHaveBeenCalled()
 h.channel.selected(e,{x:0,y:0,width:20,height:20});expect(h.select).toHaveBeenCalledWith(1,{displayId:20,rect:{x:0,y:0,width:20,height:20}})
 h.channel.selectorCancelled(e);expect(h.select).toHaveBeenLastCalledWith(1,null)
 overlay.emit('closed');expect(h.select).toHaveBeenLastCalledWith(1,null);h.channel.selected(e,{x:0,y:0,width:20,height:20});expect(h.select).toHaveBeenCalledTimes(3)
})
test('E-r1-I1 私有页面尺寸回报同样核对登记主框架、URL、ID和有限数值',()=>{
 const h=harness(),overlay=window(3,'file:///app/capture-shot.html');h.channel.registerSelector(overlay as any,1,20)
 const e={sender:overlay.webContents,senderFrame:overlay.webContents.mainFrame},raw={requestId:'measure-1',width:1920,height:1080}
 expect(h.channel.viewport(e,raw)).toEqual({windowId:3,...raw})
 expect(h.channel.viewport(h.event,raw)).toBeNull()
 expect(h.channel.viewport({...e,senderFrame:{url:overlay.webContents.mainFrame.url}},raw)).toBeNull()
 for(const bad of [{...raw,requestId:'x'.repeat(129)},{...raw,width:NaN},{...raw,height:0},{...raw,displayId:5}])expect(h.channel.viewport(e,bad)).toBeNull()
 overlay.webContents.mainFrame.url='https://external.invalid';expect(h.channel.viewport(e,raw)).toBeNull()
})
