import { useEffect, useRef, useState } from 'react'
import { resolveTarget } from '@core/ai/call.ts'
import type { AiSettingsView } from '@core/service/ai-gateway.ts'
import { CAPTURE_FAILED_MESSAGE, CAPTURE_BUSY_MESSAGE, type CaptureShotResult } from '@core/capture/shot.ts'
import { captureFailureReason } from './fail'

export function captureShotAvailable(view:AiSettingsView|null):boolean {
  const route=view?.routes.vision
  if(!view?.enabled||!route)return false
  const p=view.providers.find(p=>p.id===route.providerId)
  if(p?.capabilities?.[route.model]?.vision===false)return false
  return typeof resolveTarget({enabled:true,providers:view.providers.map(p=>({...p,apiKey:p.hasKey?'availability-only':undefined})),routes:view.routes,capabilities:{}},route)!=='string'
}
export function captureShotNotice(result:Extract<CaptureShotResult,{ok:false}>):string {
  if(result.reason==='capture-failed')return CAPTURE_FAILED_MESSAGE
  if(result.reason==='busy')return CAPTURE_BUSY_MESSAGE
  if(result.reason==='no-vision')return '当前模型不支持识图，请在设置 › 高级 › AI 的「识图」中更换。'
  if(result.reason==='empty')return '截图里没认出文字'
  const reason=result.reason==='bad-json'?'回复格式不对':result.reason==='http'&&result.status?`服务报错（HTTP ${result.status}）`:result.message
  return `截图识别需要 AI，现在不可用。可以直接打字记下来。${captureFailureReason(reason)}`
}
export function useCaptureShot(append:(text:string)=>void,onFinished:()=>void) {
  const [busy,setBusy]=useState(false),[reading,setReading]=useState(false),[notice,setNotice]=useState('')
  const running=useRef<string|null>(null),apply=useRef(append),finished=useRef(onFinished)
  useEffect(()=>{apply.current=append;finished.current=onFinished},[append,onFinished])
  const cancel=():void=>{
    if(running.current)window.api?.cancelCaptureShot?.(running.current)
    running.current=null;setBusy(false);setReading(false);setNotice('');finished.current()
  }
  useEffect(()=>window.api?.onCaptureShotReading?.(()=>{if(running.current){setReading(true);setNotice('正在读取截图里的文字…')}}),[])
  useEffect(()=>()=>{if(running.current)window.api?.cancelCaptureShot?.(running.current);running.current=null},[])
  const start=async():Promise<void>=>{
    if(running.current||!window.api?.startCaptureShot)return
    const id=crypto.randomUUID();running.current=id;setBusy(true);setNotice('')
    try {
      const result=await window.api.startCaptureShot(id)
      if(running.current!==id)return
      setNotice('')
      if(result.ok)apply.current(result.text)
      else if(result.reason!=='cancelled'&&result.reason!=='aborted')setNotice(captureShotNotice(result))
    }catch(error){if(running.current===id)setNotice(captureShotNotice({ok:false,reason:'network',message:error instanceof Error?error.message:'出错了'}))}
    finally{if(running.current===id){running.current=null;setBusy(false);setReading(false);finished.current()}}
  }
  return{busy,reading,notice,start,cancel,clearNotice:()=>setNotice('')}
}
