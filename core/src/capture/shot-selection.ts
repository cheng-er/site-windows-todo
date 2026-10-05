type Size = {width:number;height:number}
type Rect = Size & {x:number;y:number}

export function selectionRect(a:{x:number;y:number},b:{x:number;y:number}):Rect {
  return {x:Math.min(a.x,b.x),y:Math.min(a.y,b.y),width:Math.abs(b.x-a.x),height:Math.abs(b.y-a.y)}
}

/** 拖出当前屏幕时夹到边缘；完全在屏外或无面积的矩形不能提交。 */
export function clampShotRect(rect:Rect,size:Size):Rect|null {
  if(![rect.x,rect.y,rect.width,rect.height,size.width,size.height].every(Number.isFinite)||size.width<=0||size.height<=0||rect.width<=0||rect.height<=0)return null
  const x=Math.max(0,rect.x),y=Math.max(0,rect.y)
  const width=rect.width-Math.max(0,-rect.x)-Math.max(0,rect.x+rect.width-size.width)
  const height=rect.height-Math.max(0,-rect.y)-Math.max(0,rect.y+rect.height-size.height)
  return width>0&&height>0?{x,y,width,height}:null
}

/** 图像铺满框选内容区；先映射回所属屏幕的逻辑坐标，再由主进程换算物理像素。 */
export function mapShotSelection(rect:Rect,viewport:Size,display:Size):Rect|null {
  if(![rect.x,rect.y,rect.width,rect.height,viewport.width,viewport.height,display.width,display.height].every(Number.isFinite))return null
  const clipped=clampShotRect(rect,viewport)
  if(!clipped||display.width<=0||display.height<=0)return null
  rect=clipped
  const x=rect.x/viewport.width*display.width,y=rect.y/viewport.height*display.height
  const width=rect.width/viewport.width*display.width,height=rect.height/viewport.height*display.height
  return width<8||height<8?null:{x,y,width,height}
}
