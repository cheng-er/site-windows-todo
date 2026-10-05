import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {expect,test} from 'vitest'
import * as control from '../../build/capture-p2e-control.mjs'
const pid=42,screens=[[0,0,1920,1080]],handles=[11]
const selector={handle:11,pid,rect:[0,0,1920,1080],className:'Chrome_WidgetWin_1',productRole:'selector'}
const reminder={handle:22,pid,rect:[1392,847,524,181],className:'Chrome_WidgetWin_1',productRole:'reminder'}
const assess=(ws:object[])=>{
 expect(control.inspectDriveWindows,'窗口角色判定必须存在').toBeTypeOf('function')
 return control.inspectDriveWindows(ws,{appPid:pid,screens,selectorHandles:handles,allowedRoles:['capture']})
}
test('E-r6-R5I1 满屏selector加提醒卡仍满屏；提醒卡单列且前置检查必须停止',()=>{
 const r=assess([selector,reminder])
 expect(r.full).toBe(true);expect(r.selectors).toEqual([selector]);expect(r.otherProductWindows).toEqual([reminder])
 expect(r.unexpected).toEqual([reminder]);expect(r.preflightOk).toBe(false)
})
test('E-r6-R5I1 只有已确认满屏selector通过；±1像素容差仍保留',()=>{
 expect(assess([selector])).toMatchObject({full:true,preflightOk:true})
 expect(assess([{...selector,rect:[1,0,1919,1080]}])).toMatchObject({full:true,preflightOk:true})
 expect(assess([{...selector,rect:[1,0,1921,1080]}]).full).toBe(false)
})
test('E-r6-R5I1 selector不满屏、缺失、未确认或角色被换都失败',()=>{
 expect(assess([{...selector,rect:[0,0,1920,1079]}]).full).toBe(true)
 expect(assess([{...selector,rect:[0,0,1920,1078]}]).full).toBe(false)
 expect(assess([]).full).toBe(false)
 expect(assess([{...selector,handle:12}])).toMatchObject({full:false,preflightOk:false})
 expect(assess([{...selector,productRole:'unknown'}])).toMatchObject({full:false,preflightOk:false})
})
test('E-r6-R5I1 非产品SoPY_Status单列、不干扰框选；其他小窗不能一刀切忽略',()=>{
 const ime={handle:33,pid:99,rect:[1690,607,235,44],className:'SoPY_Status',productRole:'ime-sogou'}
 expect(assess([selector,ime])).toMatchObject({full:true,preflightOk:true,imeWindows:[ime],otherProductWindows:[]})
 expect(assess([ime])).toMatchObject({full:false,preflightOk:true,imeWindows:[ime]})
 const unknown={...reminder,productRole:'unknown'}
 expect(assess([selector,unknown])).toMatchObject({full:true,preflightOk:false,unexpected:[unknown]})
})
test('E-r6-R5I1 多屏selector逐HWND匹配实际屏幕，不能借其他满屏窗补齐',()=>{
 expect(control.inspectDriveWindows).toBeTypeOf('function')
 const opts={appPid:pid,screens:[...screens,[-1707,0,1707,960]],selectorHandles:[11,12],allowedRoles:['capture']}
 const second={...selector,handle:12,rect:[-1707,0,1707,960]}
 expect(control.inspectDriveWindows([selector,second,reminder],opts)).toMatchObject({full:true,preflightOk:false})
 expect(control.inspectDriveWindows([selector,reminder],opts).full).toBe(false)
 expect(control.inspectDriveWindows([selector,{...second,pid:99}],opts).full).toBe(false)
})
test('E-r6-R5I1 前台/输入同时核对PID、角色和确认过的selector HWND',()=>{
 expect(control.driveInputTarget).toBeTypeOf('function')
 const target=(w:object,role='selector')=>control.driveInputTarget(w,{appPid:pid,role,selectorHandles:handles})
 expect(target(selector)).toBe(11)
 expect(target({...selector,productRole:'capture'},'capture')).toBe(11)
 for(const bad of [reminder,{...selector,pid:99},{...selector,handle:12},{...selector,productRole:'unknown'}])expect(()=>target(bad)).toThrow('输入目标')
 expect(()=>target(selector,'capture')).toThrow('输入目标')
})
test('E-r6-R5I1 键盘核对前台角色，点击核对落点角色，拖选同时核对落点及前台',()=>{
 expect(control.checkedDriveInput).toBeTypeOf('function')
 const opts={appPid:pid,role:'selector',selectorHandles:handles}
 expect(control.checkedDriveInput('key',{foreground:selector},opts)).toBe(11)
 expect(control.checkedDriveInput('click',{foreground:{...selector,pid:99},target:selector},opts)).toBe(11)
 expect(control.checkedDriveInput('drag',{foreground:selector,target:selector},opts)).toBe(11)
 expect(()=>control.checkedDriveInput('key',{foreground:reminder},opts)).toThrow('输入目标')
 expect(()=>control.checkedDriveInput('click',{foreground:selector,target:reminder},opts)).toThrow('输入目标')
 expect(()=>control.checkedDriveInput('drag',{foreground:reminder,target:selector},opts)).toThrow('输入目标')
})
test('E-r6-R5I1 实际驱动/助手接入角色和HWND守卫，不再使用全体ws.every',()=>{
 const driver=readFileSync(join(__dirname,'../../build/capture-p2e-drive.mjs'),'utf8'),helper=readFileSync(join(__dirname,'../../build/capture-p2e-helper.ps1'),'utf8')
 expect(driver).toContain('inspectDriveWindows');expect(driver).toContain('driveInputTarget');expect(driver).not.toContain('const full = ws')
 expect(driver).toContain('selectorHandles');expect(driver).toContain('targetHandle');expect(driver).toContain('assertSeedBusinessDay')
 expect(helper).toContain('ForegroundWindow');expect(helper).toContain('WindowAt');expect(helper).toContain('$c.targetHandle')
 expect(helper).toContain('pid=');expect(helper).not.toContain("reason = 'foreground-not-app'")
})
