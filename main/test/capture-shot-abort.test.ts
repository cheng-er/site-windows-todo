import { test, expect } from 'vitest'
import { createServer } from 'node:http'
import { listenOnFetchSafePort } from '../../core/test/safe-listen.ts'
import { complete, type AiConfig } from '@core/ai/index.ts'
import { CaptureShotService } from '../src/capture-shot-service'

test('E-M8 主进程截图取消经真实 complete 断开本地 HTTP 连接',async()=>{
 let got!:()=>void,closed!:()=>void
 const received=new Promise<void>(r=>got=r),disconnected=new Promise<void>(r=>closed=r)
 const server=createServer((req,res)=>{req.resume();res.on('close',closed);got()})
 const port=await listenOnFetchSafePort(server)
 try{
  const config:AiConfig={enabled:true,providers:[{id:'fake',name:'本地',format:'openai',baseUrl:`http://127.0.0.1:${port}`}],routes:{fast:null,deep:null,vision:{providerId:'fake',model:'m'}},capabilities:{}}
  const service=new CaptureShotService({gateway:{available:()=>true,contentScope:()=>({title:false,steps:false,note:false,timeline:false}),complete:(purpose,req)=>complete(config,{...req,purpose})},hide:async()=>{},restore:()=>{},capture:async()=>[{display:{id:1,bounds:{x:0,y:0,width:100,height:100},scaleFactor:1},image:'only-memory',imageSize:{width:100,height:100}}],select:async()=>({displayId:1,rect:{x:0,y:0,width:50,height:50}}),closeSelectors:()=>{},encode:()=>Buffer.from('PNG'),onReading:()=>{}})
  const job=service.start(1,'one');await received;service.cancel(1)
  expect(await job).toMatchObject({ok:false,reason:'cancelled'});await disconnected;expect(service.imageCount).toBe(0);expect(service.activeCount).toBe(0)
 }finally{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()))}
})
