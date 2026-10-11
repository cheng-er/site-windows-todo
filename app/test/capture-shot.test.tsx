import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import CaptureApp from '../src/capture/CaptureApp'
import { captureShotAvailable } from '../src/capture/shot'
import type { AiSettingsView } from '@core/service/ai-gateway.ts'
import type { CaptureShotResult } from '@core/capture/shot.ts'

let configured=true,capability:boolean|undefined=undefined,resolveShot:(r:CaptureShotResult)=>void
let calls:{method:string;params:any}[],cancellations:string[],shotIds:string[],reading:()=>void,focusRestored:()=>void,focusUnsubscribed:boolean
const flush=async(ms=0)=>{await act(async()=>{await vi.advanceTimersByTimeAsync(ms)})}
const type=(text:string)=>fireEvent.change(screen.getByRole('textbox',{name:'记一件事'}),{target:{value:text}})
beforeEach(()=>{
 vi.useFakeTimers();vi.setSystemTime(Date.parse('2026-10-04T10:00:00+08:00'));configured=true;capability=undefined;calls=[];cancellations=[];shotIds=[];focusUnsubscribed=false;focusRestored=()=>{}
 vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}})
 window.api={request:async(method,params)=>{
  calls.push({method,params})
  if(method==='ai.settings')return{ok:true,value:{enabled:configured,providers:[{id:'fake',baseUrl:'http://127.0.0.1:18000',hasKey:false,format:'openai',models:['m'],capabilities:capability===undefined?{}:{m:{vision:capability}}}],routes:{fast:null,deep:null,vision:configured?{providerId:'fake',model:'m'}:null}}}
  if(method==='capture.state')return{ok:true,value:null}
  return{ok:true,value:{prefs:{}}}
 },subscribe:()=>()=>{},startCaptureShot:async id=>{shotIds.push(id);return await new Promise(r=>{resolveShot=r})},cancelCaptureShot:id=>{cancellations.push(id)},onCaptureShotReading:cb=>{reading=cb;return()=>{}},onCaptureShotFocus:cb=>{focusRestored=cb;return()=>{focusUnsubscribed=true}}
 }
})
afterEach(async()=>{cleanup();await act(async()=>{});delete window.api;vi.unstubAllGlobals();vi.useRealTimers()})
const mount=async()=>{render(<CaptureApp/>);await flush()}
const start=()=>fireEvent.click(screen.getByRole('button',{name:'截图'}))
const finish=async(r:CaptureShotResult)=>{await act(async()=>resolveShot(r))}

test('E-r5-R4RB1 原生恢复通知自身即可恢复DOM焦点，不依赖IPC结果先返回',async()=>{
 await mount();type('末尾焦点');start()
 const input=screen.getByRole('textbox',{name:'记一件事'}) as HTMLTextAreaElement
 screen.getByRole('button',{name:'归属',exact:true}).focus();input.setSelectionRange(0,0)
 await act(async()=>focusRestored());expect(input).toHaveFocus()
 expect(input.selectionStart).toBe(input.value.length);expect(input.selectionEnd).toBe(input.value.length)
 await finish({ok:false,reason:'cancelled',message:'取消'})
})

for(const reason of ['cancelled','capture-failed'] as const)test(`E-r5-R4RB1 ${reason} 后主进程通知恢复真实DOM焦点及原话末尾`,async()=>{
 await mount();type('原来的字\n第二行');start()
 const input=screen.getByRole('textbox',{name:'记一件事'}) as HTMLTextAreaElement
 screen.getByRole('button',{name:'归属',exact:true}).focus();input.setSelectionRange(0,0);expect(input).not.toHaveFocus()
 await act(async()=>{focusRestored();resolveShot({ok:false,reason,message:'fixture'})})
 expect(input).toHaveFocus();expect(input.selectionStart).toBe(input.value.length);expect(input.selectionEnd).toBe(input.value.length)
 expect(input).toHaveValue('原来的字\n第二行')
})

test('E-r5-R4RB1 读取时忽略焦点通知；取消后再通知才恢复末尾，不接收卸载后的迟到通知',async()=>{
 await mount();type('原话');start();await act(async()=>reading())
 const input=screen.getByRole('textbox',{name:'记一件事'}) as HTMLTextAreaElement
 input.blur();expect(input).not.toHaveFocus();await act(async()=>focusRestored());expect(input).not.toHaveFocus()
 fireEvent.keyDown(document,{key:'Escape'});await act(async()=>focusRestored())
 expect(input).toHaveFocus();expect(input.selectionStart).toBe(input.value.length);expect(input.selectionEnd).toBe(input.value.length)
 const focus=vi.spyOn(input,'focus');cleanup();expect(focusUnsubscribed).toBe(true)
 await act(async()=>focusRestored());expect(focus).not.toHaveBeenCalled()
})

test('E-r5-R4RB1 OCR读取失败时忽略在途通知，结束读取后仍恢复输入框焦点与末尾',async()=>{
 await mount();type('保留原话');start();await act(async()=>reading())
 const input=screen.getByRole('textbox',{name:'记一件事'}) as HTMLTextAreaElement
 input.blur();input.setSelectionRange(0,0);await act(async()=>focusRestored());expect(input).not.toHaveFocus()
 await finish({ok:false,reason:'http',status:503,message:'fixture'})
 expect(input).not.toHaveAttribute('readonly');expect(input).toHaveFocus();expect(input).toHaveValue('保留原话')
 expect(input.selectionStart).toBe(input.value.length);expect(input.selectionEnd).toBe(input.value.length)
})
test('E-U1 看图配置可用才显示按钮和提示，探测不支持完全隐藏',async()=>{
 configured=false;await mount();expect(screen.queryByRole('button',{name:'截图'})).toBeNull();expect(screen.queryByText('截图只读文字，不存附件')).toBeNull();cleanup()
 configured=true;capability=false;await mount();expect(screen.queryByRole('button',{name:'截图'})).toBeNull();cleanup()
 capability=true;await mount();expect(screen.getByRole('button',{name:'截图'})).toHaveAttribute('title','框选屏幕一块区域，让 AI 读出文字；只读文字，不存附件');expect(screen.getByRole('button',{name:'截图'}).querySelector('svg')).toBeInTheDocument()
})
test('E-U2 正在读取后填入空输入框，自动显示规则草稿，图片不进暂存',async()=>{
 await mount();start();await act(async()=>reading());expect(screen.getByText('正在读取截图里的文字…')).toBeInTheDocument()
 await finish({ok:true,text:'明天联系监理'});expect(screen.getByRole('textbox',{name:'记一件事'})).toHaveValue('明天联系监理');expect(screen.getByRole('textbox',{name:'标题'})).toHaveValue('联系监理')
 await flush(300);expect(JSON.stringify(calls.filter(c=>c.method==='capture.saveState'))).not.toMatch(/image\/png|base64|截图/)
})
test('E-U3 已有原话换行追加，取消框选保留原话，后续可继续截图',async()=>{
 await mount();type('原来的字');start();await finish({ok:false,reason:'cancelled',message:'取消'});expect(screen.getByRole('textbox',{name:'记一件事'})).toHaveValue('原来的字')
 start();await finish({ok:true,text:'明天联系监理'});expect(screen.getByRole('textbox',{name:'记一件事'})).toHaveValue('原来的字\n明天联系监理');expect(screen.getByText('识别出 2 条')).toBeInTheDocument()
})
test('E-U4 失败人话、no-vision、空文字、未知兜底',async()=>{
 await mount()
 for(const [failure,message] of [[{ok:false,reason:'http',message:'服务报错（HTTP 503）',status:503},'截图识别需要 AI，现在不可用。可以直接打字记下来。'],[{ok:false,reason:'no-vision',message:'x'},'当前模型不支持识图，请在设置 › 高级 › AI 的「识图」中更换。'],[{ok:false,reason:'empty',message:'x'},'截图里没认出文字'],[{ok:false,reason:'network',message:'unknown secret'},'出错了']] as const){start();await finish(failure);expect(screen.getByRole('status')).toHaveTextContent(message)}
})
test('E-U5 读取中 Esc 取消且不追加迟到回复；卸载同样取消',async()=>{
 await mount();type('原来的字');start();const old=resolveShot;await act(async()=>reading());fireEvent.keyDown(document,{key:'Escape'});expect(cancellations).toEqual([shotIds[0]])
 await act(async()=>old({ok:true,text:'迟到的回复'}));expect(screen.getByRole('textbox',{name:'记一件事'})).toHaveValue('原来的字');start();cleanup();expect(cancellations).toEqual(shotIds)
})
test('E-U6 可用性不把无 key 的远程服务或未选择模型显示成按钮',()=>{
 const view={enabled:true,providers:[{id:'fake',baseUrl:'https://fake.invalid',hasKey:false,format:'openai',models:['m'],capabilities:{}}],routes:{fast:null,deep:null,vision:{providerId:'fake',model:'m'}}} as unknown as AiSettingsView
 expect(captureShotAvailable(view)).toBe(false);view.providers[0]!.hasKey=true;expect(captureShotAvailable(view)).toBe(true);view.routes.vision=null;expect(captureShotAvailable(view)).toBe(false)
})
test('E-r1-D2 本地截屏失败与 busy 用专用文案，不误称 AI 失败',async()=>{
  await mount()
  for(const [reason,message] of [['capture-failed','没能截取屏幕，可以直接打字记下来。'],['busy','上一次截图还没结束']] as const){
    start();await finish({ok:false,reason,message:'fixture'})
    expect(screen.getByRole('status')).toHaveTextContent(message)
    expect(screen.getByRole('status')).not.toHaveTextContent('AI')
  }
})
test('E-r1-D5 读取中只读并显示 Esc 取消；完成后可编辑且焦点位于原话末尾',async()=>{
  await mount();type('原来的字');screen.getByRole('button',{name:'截图'}).focus();start();await act(async()=>reading())
  const input=screen.getByRole('textbox',{name:'记一件事'}) as HTMLTextAreaElement
  expect(input).not.toHaveFocus()
  expect(input).toHaveAttribute('readonly');expect(document.querySelector('.qc-hint')).toHaveTextContent(/^Esc 取消$/)
  expect(screen.queryByText('切换类型',{exact:false})).toBeNull()
  expect(screen.queryByRole('button',{name:'识别'})).toBeNull()
  fireEvent.change(input,{target:{value:'不该进入的字'}})
  expect(screen.getByText('正在读取截图里的文字…')).toBeInTheDocument()
  fireEvent.keyDown(document,{key:'Enter'});expect(screen.queryByRole('textbox',{name:'标题'})).toBeNull()
  await finish({ok:true,text:'明天联系监理'})
  expect(input).toHaveValue('原来的字\n明天联系监理');expect(input).not.toHaveAttribute('readonly')
  expect(input).toHaveFocus();expect(input.selectionStart).toBe(input.value.length);expect(input.selectionEnd).toBe(input.value.length)
})
test('E-r2-RM3 读取中记到分段禁用，归属与类型不被点击改变',async()=>{
 await mount();type('原来的字');start();await act(async()=>reading())
 const side=screen.getByRole('button',{name:'归属',exact:true}), kind=screen.getByRole('button',{name:'类型',exact:true})
 for(const button of [side,kind])expect(button).toBeDisabled()
 fireEvent.click(side);fireEvent.click(kind)
 expect(side).toHaveTextContent('工程');expect(kind).toHaveTextContent('待办')
 expect(screen.queryByTestId('capture-pick-menu')).toBeNull()
 await finish({ok:true,text:'明天联系监理'})
 expect(screen.getByRole('button',{name:'归属',exact:true})).toBeEnabled()
 expect(screen.queryByRole('button',{name:'类型',exact:true})).toBeNull()
})
test('E-r1-m4 shot 图标使用 v3 圆角取景框与中心十字的原路径',async()=>{
 await mount()
 expect([...screen.getByRole('button',{name:'截图'}).querySelectorAll('path')].map(p=>p.getAttribute('d'))).toEqual([
  'M4 8.5V6.5a2.5 2.5 0 0 1 2.5-2.5h2M15.5 4h2A2.5 2.5 0 0 1 20 6.5v2M20 15.5v2a2.5 2.5 0 0 1-2.5 2.5h-2M8.5 20h-2A2.5 2.5 0 0 1 4 17.5v-2',
  'M8.5 12h7M12 8.5v7',
 ])
})

for(const outcome of ['cancelled','complete','failed','reading-cancel','native-focus'] as const)test(`E-r11-R10RI1 ${outcome} 焦点归还后记录实际DOM端点，只有数字和布尔值`,async()=>{
 const report=vi.fn();Object.assign(window.api!,{reportCaptureShotFocus:report})
 await mount();type('原话第一行\n第二行');start()
 if(outcome!=='native-focus')await act(async()=>reading())
 const input=screen.getByRole('textbox',{name:'记一件事'}) as HTMLTextAreaElement
 const elsewhere=document.createElement('button');document.body.append(elsewhere);elsewhere.focus()
 input.setSelectionRange(2,2);expect(input).not.toHaveFocus();report.mockClear()
 if(outcome==='native-focus')await act(async()=>focusRestored())
 else if(outcome==='reading-cancel')fireEvent.keyDown(document,{key:'Escape'})
 else await finish(outcome==='complete'?{ok:true,text:'明天联系监理'}:{ok:false,reason:outcome==='failed'?'http':'cancelled',message:'fixture'})
 expect(report).toHaveBeenCalled()
 for(const [row] of report.mock.calls){
  expect(row).toEqual({selectionStart:input.value.length,selectionEnd:input.value.length,valueLength:input.value.length,activeElementIsInput:true})
  expect(Object.values(row).every(v=>typeof v==='number'||typeof v==='boolean')).toBe(true)
 }
 expect(input).toHaveFocus();elsewhere.remove()
 if(outcome==='native-focus')await finish({ok:false,reason:'cancelled',message:'fixture'})
})

test('E-r11-R10RI1 非调试桥不生成DOM记录',async()=>{
 await mount();type('非调试原话');start();await act(async()=>reading())
 const input=screen.getByRole('textbox',{name:'记一件事'}) as HTMLTextAreaElement
 const log=vi.spyOn(console,'log')
 await finish({ok:false,reason:'http',message:'fixture'})
 expect(input).toHaveFocus();expect(window.api).not.toHaveProperty('reportCaptureShotFocus');expect(log).not.toHaveBeenCalled()
 log.mockRestore()
})
