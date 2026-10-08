// @vitest-environment node
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { expect, test } from 'vitest'
const source=readFileSync(new URL('../../build/startup-refusal-shot.ts',import.meta.url),'utf8')
const check=/const EXPANDED = `([\s\S]*?)`/.exec(source)![1]
function expanded(angle:number,running=false){
  const rad=angle*Math.PI/180
  const matrix={a:Math.cos(rad),b:Math.sin(rad),c:-Math.sin(rad),d:Math.cos(rad)}
  const svg={getAnimations:()=>running?[{playState:'running'}]:[]}
  return runInNewContext(check,{
    document:{querySelectorAll:()=>[{getAttribute:()=> 'true'}],querySelector:(s:string)=>s.includes('svg')?svg:{textContent:'数据文件'}},
    getComputedStyle:()=>({transform:`matrix(${matrix.a},${matrix.b},${matrix.c},${matrix.d},0,0)`}),
    DOMMatrix:class {a=matrix.a;b=matrix.b;c=matrix.c;d=matrix.d},
  })
}
test('展开截图只接受动画结束后的向上180°，不接受中间角度',()=>{
  expect(expanded(0)).toBe(false)
  expect(expanded(90)).toBe(false)
  expect(expanded(179)).toBe(false)
  expect(expanded(180,true)).toBe(false)
  expect(expanded(180)).toBe(true)
})


test('隐藏截图推进离屏重绘并保持页面隐藏，不能只等DOM角度', () => {
  expect(source).toContain('offscreen: true')
  expect(source).toContain('win.webContents.invalidate()')
  expect(source).toContain('await win.webContents.capturePage(undefined, { stayHidden: true })')
  const repaint = source.indexOf('win.webContents.invalidate()')
  const capture = source.indexOf('await win.webContents.capturePage(undefined, { stayHidden: true })')
  expect(repaint).toBeGreaterThan(source.indexOf('executeJavaScript(EXPANDED)'))
  expect(capture).toBeGreaterThan(repaint)
  expect(source.slice(repaint, capture)).toContain('await wait(200)')
})
