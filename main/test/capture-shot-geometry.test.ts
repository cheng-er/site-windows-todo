import { expect, test } from 'vitest'
import { physicalCrop, fitShotSize, selectionRect } from '../src/capture-shot-geometry'
import { mapShotSelection } from '../../core/src/capture/shot-selection'

for (const scaleFactor of [1, 1.25, 1.5]) {
  test(`E-G1 ${scaleFactor * 100}% 逻辑区域换物理像素，不越过边界`, () => {
    const display = { id: 1, bounds: { x: -1600, y: 100, width:1600, height:900 }, scaleFactor }
    const imageSize={width:1600*scaleFactor,height:900*scaleFactor}
    expect(physicalCrop(display, { x:80, y:40, width:320, height:160 },imageSize)).toEqual({ x:80*scaleFactor, y:40*scaleFactor, width:320*scaleFactor, height:160*scaleFactor })
    const crop=physicalCrop(display,{x:1.2,y:2.3,width:8,height:8},imageSize)!
    expect(crop.x).toBe(Math.floor(1.2*scaleFactor)); expect(crop.x+crop.width).toBe(Math.ceil(9.2*scaleFactor))
  })
}
test('E-G2 混合缩放只使用选中屏比例，负屏幕原点不串用', () => {
  const screens=[{id:1,bounds:{x:0,y:0,width:1920,height:1080},scaleFactor:1},{id:2,bounds:{x:-1280,y:0,width:1280,height:720},scaleFactor:1.5}]
  expect(physicalCrop(screens[0]!,{x:100,y:100,width:200,height:100},{width:1920,height:1080})).toEqual({x:100,y:100,width:200,height:100})
  expect(physicalCrop(screens[1]!,{x:100,y:100,width:200,height:100},{width:1920,height:1080})).toEqual({x:150,y:150,width:300,height:150})
})
test('E-G3 太小、完全屏外、NaN、负尺寸取消，8×8 和反向拖动可用', () => {
  const d={id:1,bounds:{x:0,y:0,width:1000,height:800},scaleFactor:1.25}
  for(const rect of [{x:0,y:0,width:7,height:9},{x:0,y:0,width:9,height:7},{x:-21,y:0,width:20,height:20},{x:1000,y:0,width:20,height:20},{x:0,y:NaN,width:20,height:20},{x:0,y:0,width:-20,height:20}]) expect(physicalCrop(d,rect,{width:1250,height:1000})).toBeNull()
  expect(physicalCrop(d,{x:0,y:0,width:8,height:8},{width:1250,height:1000})).toEqual({x:0,y:0,width:10,height:10})
  expect(selectionRect({x:30,y:40},{x:10,y:15})).toEqual({x:10,y:15,width:20,height:25})
})
test('E-G4 长边 2000 等比缩小，不放大小图，至少一像素', () => {
  expect(fitShotSize({width:3000,height:1500})).toEqual({width:2000,height:1000})
  expect(fitShotSize({width:1500,height:3000})).toEqual({width:1000,height:2000})
  expect(fitShotSize({width:1920,height:1080})).toEqual({width:1920,height:1080})
  expect(fitShotSize({width:10000,height:1})).toEqual({width:2000,height:1})
})

test('E-G5 框选内容尺寸不同于屏幕时，按静止图的显示比例映射逻辑坐标', () => {
  const display = { width:1920, height:1080 }
  const viewport = { width:1934, height:1039 }
  const rect = mapShotSelection({x:viewport.width/4,y:viewport.height/4,width:viewport.width/2,height:viewport.height/2},viewport,display)!
  expect(rect).toEqual({x:480,y:270,width:960,height:540})
  for (const [scaleFactor,crop] of [[1,{x:480,y:270,width:960,height:540}],[1.25,{x:600,y:337,width:1200,height:676}],[1.5,{x:720,y:405,width:1440,height:810}]] as const) {
    expect(physicalCrop({id:1,bounds:{x:-1920,y:0,...display},scaleFactor},rect,{width:display.width*scaleFactor,height:display.height*scaleFactor})).toEqual(crop)
  }
})

test('E-G6 框选最小尺寸按屏幕逻辑像素判断，全图无偏移，跨出当前图取消', () => {
  const viewport = {width:1000,height:500},display = {width:2000,height:1000}
  expect(mapShotSelection({x:0,y:0,width:4,height:4},viewport,display)).toEqual({x:0,y:0,width:8,height:8})
  expect(mapShotSelection({x:0,y:0,width:3.9,height:4},viewport,display)).toBeNull()
  expect(mapShotSelection({x:0,y:0,width:1000,height:500},viewport,display)).toEqual({x:0,y:0,...display})
  expect(mapShotSelection({x:999,y:0,width:8,height:8},viewport,display)).toBeNull()
  expect(mapShotSelection({x:0,y:0,width:8,height:8},{width:0,height:500},display)).toBeNull()
  expect(mapShotSelection({x:NaN,y:0,width:8,height:8},viewport,display)).toBeNull()
})
for (const [width,height,scaleFactor,imageSize] of [[1707,960,1.5,{width:2560,height:1440}],[1098,618,1.75,{width:1920,height:1080}]] as const) {
  test(`E-r1-I3 ${width}×${height}@${scaleFactor} 用实际图像尺寸，整屏和边缘夹取`,()=>{
    const display={id:1,bounds:{x:-width,y:0,width,height},scaleFactor}
    expect(physicalCrop(display,{x:0,y:0,width,height},imageSize)).toEqual({x:0,y:0,...imageSize})
    expect(physicalCrop(display,{x:width/2,y:height/2,width:width,height:height},imageSize)).toEqual({x:imageSize.width/2,y:imageSize.height/2,width:imageSize.width/2,height:imageSize.height/2})
  })
}
test('E-r1-D1 跨出屏幕夹到边缘，反拖同样有效，夹完太小取消',()=>{
  const size={width:1000,height:800}
  expect(mapShotSelection({x:-100,y:100,width:400,height:900},size,size)).toEqual({x:0,y:100,width:300,height:700})
  expect(mapShotSelection(selectionRect({x:300,y:400},{x:-100,y:100}),size,size)).toEqual({x:0,y:100,width:300,height:300})
  expect(mapShotSelection({x:999,y:100,width:100,height:100},size,size)).toBeNull()
})
test('E-r2-RM1 实际1.49倍及被放大的小屏按实际图像比例裁切，不能借scaleFactor',()=>{
  const display={id:1,bounds:{x:0,y:0,width:1000,height:800},scaleFactor:1.5}
  expect(physicalCrop(display,{x:100,y:200,width:200,height:100},{width:1490,height:1192})).toEqual({x:149,y:298,width:298,height:149})
  expect(physicalCrop({...display,bounds:{x:0,y:0,width:1920,height:1080},scaleFactor:1},{x:480,y:270,width:960,height:540},{width:2560,height:1440})).toEqual({x:640,y:360,width:1280,height:720})
})
test('E-r2-RM1 浮点上溢一像素也按实际物理边界夹取',()=>{
  const display={id:1,bounds:{x:0,y:0,width:1053,height:1053},scaleFactor:1.5}
  expect(Math.ceil(1053*(1569/1053))).toBe(1570)
  expect(physicalCrop(display,{x:0,y:0,width:1053,height:1053},{width:1569,height:1569})).toEqual({x:0,y:0,width:1569,height:1569})
})
