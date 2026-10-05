import { clampShotRect } from '@core/capture/shot-selection.ts'
export interface ShotRect { x:number; y:number; width:number; height:number }
export interface ShotDisplay { id:number; bounds:ShotRect; scaleFactor:number }
export { selectionRect } from '@core/capture/shot-selection.ts'
/** 以实际截图尺寸换算，避免分数缩放取整误差；逻辑和物理边界都夹取。 */
export function physicalCrop(display:ShotDisplay,rect:ShotRect,imageSize:{width:number;height:number}):ShotRect|null {
  const clipped=clampShotRect(rect,display.bounds)
  if(!clipped||clipped.width<8||clipped.height<8||!Number.isInteger(imageSize.width)||!Number.isInteger(imageSize.height)||imageSize.width<=0||imageSize.height<=0)return null
  const sx=imageSize.width/display.bounds.width,sy=imageSize.height/display.bounds.height
  const left=Math.max(0,Math.floor(clipped.x*sx)),top=Math.max(0,Math.floor(clipped.y*sy))
  const right=Math.min(imageSize.width,Math.ceil((clipped.x+clipped.width)*sx)),bottom=Math.min(imageSize.height,Math.ceil((clipped.y+clipped.height)*sy))
  return {x:left,y:top,width:right-left,height:bottom-top}
}
export function fitShotSize(size:{width:number;height:number}):{width:number;height:number} {
  const ratio=Math.min(1,2000/Math.max(size.width,size.height))
  return {width:Math.max(1,Math.round(size.width*ratio)),height:Math.max(1,Math.round(size.height*ratio))}
}
