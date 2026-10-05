import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { listenOnFetchSafePort } from './safe-listen.ts'
import { complete, type AiConfig } from '../src/ai/index.ts'
import { readCaptureShot, SHOT_SCHEMA } from '../src/capture/shot.ts'
import type { AiGateway } from '../src/service/ai-gateway.ts'

export const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg=='
for(const format of ['openai','anthropic'] as const)test(`E-C1 ${format} 本地接口接收 vision PNG 和 OCR schema`,async t=>{
 const bodies:any[]=[]
 const server=createServer((req,res)=>{let raw='';req.on('data',c=>raw+=c);req.on('end',()=>{
  bodies.push({path:req.url,body:JSON.parse(raw)});res.setHeader('content-type','application/json');const text=JSON.stringify({text:'第一行\n第二行'})
  res.end(JSON.stringify(format==='openai'?{choices:[{message:{role:'assistant',content:text},finish_reason:'stop'}]}:{content:[{type:'text',text}],stop_reason:'end_turn'}))
 })})
 const port=await listenOnFetchSafePort(server);t.after(async()=>{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()))})
 const config:AiConfig={enabled:true,providers:[{id:'fake',name:'本地',format,baseUrl:`http://127.0.0.1:${port}`}],routes:{fast:null,deep:null,vision:{providerId:'fake',model:'vision'}},capabilities:{fake:{vision:{ok:true,structured:true,vision:true,stream:false,checkedAt:'2026-10-04',latencyMs:1}}}}
 const gateway:AiGateway={available:()=>true,contentScope:()=>({title:false,steps:false,note:false,timeline:false}),complete:(purpose,req)=>complete(config,{...req,purpose})}
 assert.deepEqual(await readCaptureShot(gateway,png,new AbortController().signal),{ok:true,text:'第一行\n第二行'});assert.equal(bodies.length,1)
 const body=bodies[0].body
 if(format==='openai'){
  assert.deepEqual(body.messages.at(-1).content.find((c:any)=>c.type==='image_url'),{type:'image_url',image_url:{url:`data:image/png;base64,${png}`}})
  assert.deepEqual(body.response_format.json_schema.schema,SHOT_SCHEMA)
 }else{
  assert.deepEqual(body.messages.at(-1).content.find((c:any)=>c.type==='image'),{type:'image',source:{type:'base64',media_type:'image/png',data:png}})
  assert.match(body.system,/JSON/)
 }
})
test('E-C2 已探测不能看图：真实接口层 no-vision 零 fetch',async()=>{
 let calls=0
 const config:AiConfig={enabled:true,providers:[{id:'fake',name:'本地',format:'openai',baseUrl:'http://127.0.0.1:18888'}],routes:{fast:null,deep:null,vision:{providerId:'fake',model:'m'}},capabilities:{fake:{m:{ok:true,structured:false,vision:false,stream:false,checkedAt:'2026-10-04',latencyMs:1}}}}
 const r=await complete(config,{purpose:'vision',messages:[{role:'user',content:'截图'}],images:[{mediaType:'image/png',data:png}]},{fetch:async()=>{calls++;throw Error('不得请求')}})
 assert.equal(r.ok,false);if(!r.ok)assert.equal(r.reason,'no-vision');assert.equal(calls,0)
})
