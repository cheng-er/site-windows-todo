import { afterEach, expect, test, vi } from 'vitest'
import { prepareShotWindow, ShotViewportMeasurements } from '../src/capture-shot-layout'

afterEach(()=>vi.useRealTimers())
test('E-r1-I1 页面尺寸握手只接受对应窗口的当前 ID，超时清理',async()=>{
  vi.useFakeTimers()
  const measurements=new ShotViewportMeasurements(),send=vi.fn(),signal=new AbortController().signal
  const result=measurements.measure({id:1,send},signal)
  const requestId=send.mock.calls[0]![1]
  measurements.report(2,requestId,{width:100,height:100});measurements.report(1,'旧请求',{width:100,height:100})
  const rejected=expect(result).rejects.toThrow('框选页面没有回报尺寸')
  await vi.advanceTimersByTimeAsync(1000);await rejected;expect(measurements.pendingCount).toBe(0)
  const next=measurements.measure({id:1,send},signal),nextId=send.mock.calls.at(-1)![1]
  measurements.report(1,nextId,{width:1920,height:1080});expect(await next).toEqual({width:1920,height:1080});expect(measurements.pendingCount).toBe(0)
})

for(const [width,height,scale] of [[1098,618,1.75],[1707,960,1.5]] as const)test(`E-r2-RI1 ${scale*100}% 系统与页面差1像素可用，比较各边`,async()=>{
  const bounds={x:-width,y:100,width,height},measurements=new ShotViewportMeasurements(),controller=new AbortController()
  const win={isDestroyed:()=>false,setBounds:vi.fn(),setContentBounds:vi.fn(),setAlwaysOnTop:vi.fn(),show:vi.fn(),setFullScreen:vi.fn(),getContentBounds:()=>({x:bounds.x+1,y:101,width:width-1,height:height-1}),webContents:{id:1,send:(_ch:string,id:string)=>measurements.report(1,id,{width:width-1,height:height-1})}}
  expect(await prepareShotWindow(win,bounds,measurements,controller.signal)).toBe(true)
  expect(win.setContentBounds).not.toHaveBeenCalled()
})
test('E-r2-RI1 页面差2或左右边累计差2，纠正一次仍不符取消',async()=>{
  for(const kind of ['page','edge']){
    const bounds={x:0,y:0,width:1098,height:618},measurements=new ShotViewportMeasurements()
    const win={isDestroyed:()=>false,setBounds:vi.fn(),setContentBounds:vi.fn(),setAlwaysOnTop:vi.fn(),show:vi.fn(),setFullScreen:vi.fn(),getContentBounds:()=>kind==='edge'?{...bounds,x:1,width:1099}:bounds,webContents:{id:1,send:(_ch:string,id:string)=>measurements.report(1,id,{width:1098,height:kind==='page'?616:618})}}
    expect(await prepareShotWindow(win,bounds,measurements,new AbortController().signal)).toBe(false)
    expect(win.setContentBounds).toHaveBeenCalledTimes(1)
  }
})
test('E-r2-RM4 测量成功、超时、中止、销毁、send失败均移除同一 abort 监听',async()=>{
  vi.useFakeTimers()
  for(const mode of ['success','timeout','abort','close','send']){
    const controller=new AbortController(),add=vi.spyOn(controller.signal,'addEventListener'),remove=vi.spyOn(controller.signal,'removeEventListener'),measurements=new ShotViewportMeasurements()
    let requestId=''
    const job=measurements.measure({id:1,send:(_ch:string,id:string)=>{requestId=id;if(mode==='send')throw Error('send失败')}},controller.signal)
    const settled=job.catch(()=>null)
    if(mode==='success')measurements.report(1,requestId,{width:1920,height:1080})
    if(mode==='timeout')await vi.advanceTimersByTimeAsync(1000)
    if(mode==='abort')controller.abort()
    if(mode==='close')measurements.close(1)
    await settled
    const listener=add.mock.calls.find(([name])=>name==='abort')![1]
    expect(remove).toHaveBeenCalledWith('abort',listener)
    expect(measurements.pendingCount).toBe(0);expect(vi.getTimerCount()).toBe(0)
  }
})
test('E-r1-I1 页面尺寸握手在中止或窗口销毁时释放监听和计时器',async()=>{
  vi.useFakeTimers()
  const measurements=new ShotViewportMeasurements(),send=vi.fn(),controller=new AbortController()
  const aborted=measurements.measure({id:1,send},controller.signal),assertAborted=expect(aborted).rejects.toMatchObject({name:'AbortError'})
  controller.abort();await assertAborted;expect(measurements.pendingCount).toBe(0);expect(vi.getTimerCount()).toBe(0)
  const closed=measurements.measure({id:2,send},new AbortController().signal),assertClosed=expect(closed).rejects.toThrow('框选窗口已关闭')
  measurements.close(2);await assertClosed;expect(measurements.pendingCount).toBe(0);expect(vi.getTimerCount()).toBe(0)
})
