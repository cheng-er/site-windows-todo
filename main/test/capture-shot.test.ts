import { expect, test, vi } from 'vitest'
import { CaptureShotService } from '../src/capture-shot-service'
import type { AiGateway } from '@core/service/ai-gateway.ts'
import type { CompleteResult } from '@core/ai/types.ts'

function harness() {
  let choose!: (choice: any) => void, reading!: () => void
  const read = new Promise<void>(r => { reading=r })
  const calls: any[]=[]
  const gateway:AiGateway={available:()=>true,contentScope:()=>({title:false,steps:false,note:false,timeline:false}),complete:vi.fn(async(purpose,req)=>{
    calls.push({purpose,req});reading(); return {ok:true,json:{text:'明天联系监理'},provider:'本地',providerId:'fake',model:'vision',ms:1}
  })}
  const deps={gateway,hide:vi.fn(async()=>{}),restore:vi.fn(),capture:vi.fn(async()=>[{display:{id:1,bounds:{x:0,y:0,width:1000,height:800},scaleFactor:1.5},image:{fake:'screen'},imageSize:{width:1500,height:1200}}]),select:vi.fn(async()=>await new Promise<any>(r=>{choose=r})),closeSelectors:vi.fn(),encode:vi.fn(()=>Buffer.from('PNG')),onReading:vi.fn()}
  const service=new CaptureShotService(deps)
  return{service,deps,gateway,calls,read,choose:(v:any)=>choose(v)}
}
const flush=async()=>{for(let i=0;i<6;i++)await Promise.resolve()}
const box={displayId:1,rect:{x:10,y:20,width:100,height:80}}
test('E-r4-R3I1 finally关窗失败覆盖OCR成功结果，释放会话、不产生未处理异常',async()=>{
 const h=harness(),p=h.service.start(1,'a');await flush()
 h.deps.closeSelectors.mockImplementationOnce(()=>{}).mockImplementationOnce(()=>{throw Error('收尾失败')})
 h.choose(box);expect(await p).toMatchObject({ok:false,reason:'capture-failed'})
 expect(h.service.activeCount).toBe(0);expect(h.service.imageCount).toBe(0)
 const next=h.service.start(1,'next');await flush();h.service.cancel(1);expect(await next).toMatchObject({reason:'cancelled'})
})
test('E-M1 框选取消零请求，恢复原窗，释放图片引用',async()=>{
  const h=harness(),p=h.service.start(1,'a');await flush();expect(h.service.imageCount).toBe(1)
  h.choose(null);expect(await p).toMatchObject({ok:false,reason:'cancelled'});expect(h.calls).toHaveLength(0);expect(h.deps.restore).toHaveBeenCalledWith(1);expect(h.service.imageCount).toBe(0);expect(h.service.activeCount).toBe(0)
})
test('E-M2 成功 vision 请求带 PNG，按选屏比例裁切，先隐藏后截屏',async()=>{
  const h=harness(),p=h.service.start(1,'a');await flush();h.choose(box)
  expect(await p).toEqual({ok:true,text:'明天联系监理'});expect(h.calls[0].purpose).toBe('vision');expect(h.calls[0].req.images).toEqual([{mediaType:'image/png',data:Buffer.from('PNG').toString('base64')}]);expect(h.calls[0].req.schema.properties.text.type).toBe('string')
  expect(h.deps.encode).toHaveBeenCalledWith({fake:'screen'},{x:15,y:30,width:150,height:120});expect(h.deps.hide.mock.invocationCallOrder[0]).toBeLessThan(h.deps.capture.mock.invocationCallOrder[0]!);expect(h.deps.onReading).toHaveBeenCalledWith(1);expect(h.service.imageCount).toBe(0)
})
test('E-M3 每窗口只能一次，其他窗口互不影响',async()=>{
  const h=harness(),p=h.service.start(1,'a');await flush();expect(await h.service.start(1,'b')).toMatchObject({ok:false,reason:'busy'});expect(h.deps.capture).toHaveBeenCalledTimes(1)
  h.service.cancel(2);expect(h.service.activeCount).toBe(1);h.service.cancel(1,'wrong');expect(h.service.activeCount).toBe(1);h.service.cancel(1,'a');expect(await p).toMatchObject({ok:false,reason:'cancelled'});expect(h.service.imageCount).toBe(0)
})
test('E-M4 读取中取消传到 complete 的 AbortSignal，并立即释放引用',async()=>{
  const h=harness();let signal:AbortSignal|undefined
  h.gateway.complete=vi.fn(async(_purpose,req)=>await new Promise<CompleteResult>(resolve=>{signal=req.signal;req.signal?.addEventListener('abort',()=>resolve({ok:false,reason:'aborted',message:'取消'}),{once:true})}))
  const p=h.service.start(1,'a');await flush();h.choose(box);await flush();expect(signal?.aborted).toBe(false)
  expect(h.service.imageCount).toBe(0);expect(h.service.activeCount).toBe(1);h.service.cancel(1)
  expect(await p).toMatchObject({ok:false,reason:'cancelled'});expect(signal?.aborted).toBe(true);expect(h.service.imageCount).toBe(0)
})
for(const reason of ['http','no-vision'] as const)test(`E-M5 ${reason} 原因回传且释放`,async()=>{
  const h=harness();h.gateway.complete=vi.fn(async()=>({ok:false,reason,message:'服务报错',status:503}));const p=h.service.start(1,'a');await flush();h.choose(box)
  expect(await p).toMatchObject({ok:false,reason});expect(h.service.imageCount).toBe(0)
})
test('E-M6 空回复提示、最多2000字，没配好不截屏不发请求',async()=>{
  const h=harness();h.gateway.available=()=>false;expect(await h.service.start(1,'a')).toMatchObject({ok:false,reason:'not-configured'});expect(h.deps.capture).not.toHaveBeenCalled()
  h.gateway.available=()=>true;h.gateway.complete=vi.fn(async()=>({ok:true,json:{text:' '},provider:'f',providerId:'f',model:'m',ms:0}));let p=h.service.start(1,'b');await flush();h.choose(box);expect(await p).toMatchObject({ok:false,reason:'empty'})
  h.gateway.complete=vi.fn(async()=>({ok:true,json:{text:'文'.repeat(2001)},provider:'f',providerId:'f',model:'m',ms:0}));p=h.service.start(1,'c');await flush();h.choose(box);expect(await p).toEqual({ok:true,text:'文'.repeat(2000)})
})
test('E-M7 截取失败和非法矩形都有回传且释放；隐藏中取消不再截屏',async()=>{
  const h=harness();h.deps.capture.mockRejectedValueOnce(new Error('capture failed'));expect(await h.service.start(1,'a')).toMatchObject({ok:false,reason:'capture-failed',message:'没能截取屏幕，可以直接打字记下来。'});expect(h.service.activeCount).toBe(0)
  let p=h.service.start(1,'b');await flush();h.choose({...box,rect:{x:999,y:20,width:100,height:80}});expect(await p).toMatchObject({ok:false,reason:'cancelled'});expect(h.calls).toHaveLength(0)
  let finish!:()=>void;h.deps.hide.mockImplementationOnce(async()=>await new Promise<void>(r=>{finish=r}));p=h.service.start(1,'c');h.service.cancel(1);finish();expect(await p).toMatchObject({ok:false,reason:'cancelled'});expect(h.deps.capture).toHaveBeenCalledTimes(2)
})

test('E-r1-m2 隐藏与框选中收起不取消；读取中收起中止 signal 且不再恢复',async()=>{
  const h=harness();let finishHide!:()=>void,signal:AbortSignal|undefined
  h.deps.hide.mockImplementationOnce(async()=>await new Promise<void>(r=>{finishHide=r}))
  h.gateway.complete=vi.fn(async(_purpose,req)=>await new Promise<CompleteResult>(r=>{signal=req.signal;req.signal?.addEventListener('abort',()=>r({ok:false,reason:'aborted',message:'取消'}),{once:true})}))
  const p=h.service.start(1,'a');await flush();h.service.hidden(1);expect(h.service.activeCount).toBe(1)
  finishHide();await flush();h.service.hidden(1);expect(h.service.imageCount).toBe(1);expect(h.deps.select).toHaveBeenCalledTimes(1)
  h.choose(box);await flush();expect(h.service.imageCount).toBe(0);expect(h.deps.restore).toHaveBeenCalledTimes(1)
  h.service.hidden(1);expect(signal?.aborted).toBe(true);expect(await p).toMatchObject({reason:'cancelled'})
  expect(h.deps.restore).toHaveBeenCalledTimes(1);expect(h.service.activeCount).toBe(0)
})
test('E-r1-D2 隐藏与选窗失败是本地失败，complete 抛错才是网络失败',async()=>{
  const h=harness();h.deps.hide.mockRejectedValueOnce(Error('hide'))
  expect(await h.service.start(1,'a')).toMatchObject({reason:'capture-failed'})
  h.deps.select.mockRejectedValueOnce(Error('layout'))
  expect(await h.service.start(1,'b')).toMatchObject({reason:'capture-failed'})
  h.gateway.complete=vi.fn(async()=>{throw Error('gateway')})
  const p=h.service.start(1,'c');await flush();h.choose(box)
  expect(await p).toMatchObject({reason:'network'})
})
