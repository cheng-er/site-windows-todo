import { contextBridge, ipcRenderer } from 'electron'

/** 不暴露任意 IPC 或图像访问口；只允许提交矩形与取消。 */
contextBridge.exposeInMainWorld('captureShot',{
  selected:(rect:{x:number;y:number;width:number;height:number}):void=>{ipcRenderer.send('capture-shot:selected',rect)},
  cancel:():void=>{ipcRenderer.send('capture-shot:selector-cancel')},
})
ipcRenderer.on('capture-shot:measure',(_event,requestId:unknown)=>{
  if(typeof requestId!=='string'||requestId.length===0||requestId.length>128)return
  requestAnimationFrame(()=>requestAnimationFrame(()=>{
    ipcRenderer.send('capture-shot:viewport',{requestId,width:innerWidth,height:innerHeight})
  }))
})
ipcRenderer.once('capture-shot:image',(_event,payload:unknown)=>{
  if(!payload||typeof payload!=='object')return
  const {image,width,height}=payload as Record<string,unknown>
  if(typeof image!=='string'||!image.startsWith('data:image/png;base64,')||typeof width!=='number'||typeof height!=='number'||!Number.isFinite(width)||!Number.isFinite(height)||width<=0||height<=0)return
  const target=document.getElementById('screen') as HTMLImageElement|null
  if(target){target.dataset.logicalWidth=String(width);target.dataset.logicalHeight=String(height);target.src=image}
})
