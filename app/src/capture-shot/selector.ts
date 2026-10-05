import './selector.css'
import { clampShotRect, mapShotSelection, selectionRect } from '../../../core/src/capture/shot-selection'

declare global { interface Window {captureShot?:{selected(rect:{x:number;y:number;width:number;height:number}):void;cancel():void}} }
const rect=document.getElementById('rect')!
let start:{x:number;y:number}|null=null,ended=false
const box=(x:number,y:number)=>selectionRect(start!,{x,y})
const cancel=():void=>{if(!ended){ended=true;window.captureShot?.cancel()}}
window.addEventListener('keydown',e=>{if(e.key==='Escape'){e.preventDefault();cancel()}})
window.addEventListener('contextmenu',e=>{e.preventDefault();cancel()})
window.addEventListener('pointerdown',e=>{
  if(e.button!==0||ended)return
  start={x:e.clientX,y:e.clientY};rect.hidden=false;rect.style.left=`${e.clientX}px`;rect.style.top=`${e.clientY}px`;rect.style.width='0';rect.style.height='0'
  document.body.setPointerCapture(e.pointerId)
})
window.addEventListener('pointermove',e=>{
  if(!start||ended)return
  const b=clampShotRect(box(e.clientX,e.clientY),{width:innerWidth,height:innerHeight})
  if(!b)return
  Object.assign(rect.style,{left:`${b.x}px`,top:`${b.y}px`,width:`${b.width}px`,height:`${b.height}px`})
})
window.addEventListener('pointerup',e=>{
  if(!start||ended)return
  const image=document.getElementById('screen') as HTMLImageElement
  const b=mapShotSelection(box(e.clientX,e.clientY),{width:innerWidth,height:innerHeight},{width:Number(image.dataset.logicalWidth),height:Number(image.dataset.logicalHeight)})
  if(!b){cancel();return}
  ended=true;window.captureShot?.selected(b)
})
window.addEventListener('pointercancel',cancel)
