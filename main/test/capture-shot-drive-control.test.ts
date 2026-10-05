import {readFileSync} from 'node:fs'
import {EventEmitter} from 'node:events'
import {join} from 'node:path'
import {afterEach,expect,test,vi} from 'vitest'
import {checkGridBeforeSelection,createHelperRequests,createDriveDeadline,createWatchdogControl,cleanupDriveIsolation} from '../../build/capture-p2e-control.mjs'
afterEach(()=>vi.useRealTimers())
const fakeWatchdog=()=>Object.assign(new EventEmitter(),{exitCode:null as number|null,signalCode:null as string|null,stdin:Object.assign(new EventEmitter(),{writable:true,end:vi.fn()})})

test('E-r5-R4RI1 先disarm并等看门狗exit，之后才能删除隔离目录',async()=>{
 vi.useFakeTimers();const watchdog=fakeWatchdog(),remove=vi.fn(),exists=vi.fn(()=>remove.mock.calls.length===0)
 const job=cleanupDriveIsolation({watchdog,canRemove:true,remove,exists})
 expect(watchdog.stdin.end).toHaveBeenCalledWith('{"op":"disarm"}\n');expect(remove).not.toHaveBeenCalled()
 await vi.advanceTimersByTimeAsync(4000);expect(remove).not.toHaveBeenCalled()
 watchdog.exitCode=0;watchdog.emit('exit',0,null)
 expect(await job).toMatchObject({watchdogExited:true,isolatedDirRemoved:true,removeAttempts:1})
 expect(remove).toHaveBeenCalledTimes(1);expect(watchdog.listenerCount('exit')).toBe(0);expect(vi.getTimerCount()).toBe(0)
})

test('E-r5-R4RI1 删除重试成功与永久失败都保留错误正文，计时器清完',async()=>{
 vi.useFakeTimers();const remove=vi.fn().mockImplementationOnce(()=>{throw Error('EPERM iso locked')}).mockImplementation(()=>{}),exists=vi.fn(()=>remove.mock.calls.length<2)
 const job=cleanupDriveIsolation({canRemove:true,remove,exists})
 await vi.advanceTimersByTimeAsync(1000)
 expect(await job).toMatchObject({isolatedDirRemoved:true,removeAttempts:2,removeErrors:['EPERM iso locked']})
 const fail=vi.fn(()=>{throw Error('EBUSY exact native detail')}),bad=cleanupDriveIsolation({canRemove:true,remove:fail,exists:()=>true})
 await vi.advanceTimersByTimeAsync(4000)
 expect(await bad).toMatchObject({isolatedDirRemoved:false,removeAttempts:5,isolatedDirError:'EBUSY exact native detail'})
 expect(fail).toHaveBeenCalledTimes(5);expect(vi.getTimerCount()).toBe(0)
})

test('E-r5-R4RI1 看门狗不退出或通道断开就不删；产品/助手未退也不能解除硬截止',async()=>{
 vi.useFakeTimers();const watchdog=fakeWatchdog(),remove=vi.fn(),job=cleanupDriveIsolation({watchdog,canRemove:true,remove,exists:()=>true})
 await vi.advanceTimersByTimeAsync(5000)
 expect(await job).toMatchObject({watchdogExited:false,isolatedDirRemoved:false,watchdogError:'看门狗5秒内未退出'})
 expect(remove).not.toHaveBeenCalled();expect(watchdog.listenerCount('exit')).toBe(0)
 const broken=fakeWatchdog(),failed=cleanupDriveIsolation({watchdog:broken,canRemove:true,remove,exists:()=>true})
 broken.stdin.emit('error',Error('EPIPE exact detail'))
 expect(await failed).toMatchObject({watchdogExited:false,watchdogError:'EPIPE exact detail'});expect(remove).not.toHaveBeenCalled()
 const active=fakeWatchdog();expect(await cleanupDriveIsolation({watchdog:active,canRemove:false,remove,exists:()=>true})).toMatchObject({isolatedDirRemoved:false})
 expect(active.stdin.end).not.toHaveBeenCalled();expect(vi.getTimerCount()).toBe(0)
})

test('E-r5-R4RI1 实际驱动调用清理公共路径，watchdog cwd在iso之外；未知窗下轮记录产品角色',()=>{
 const driver=readFileSync(join(__dirname,'../../build/capture-p2e-drive.mjs'),'utf8'),helper=readFileSync(join(__dirname,'../../build/capture-p2e-helper.ps1'),'utf8')
 const launch=driver.slice(driver.indexOf('deadlineProcess=spawn'),driver.indexOf('const armed='))
 expect(launch).not.toContain('cwd:plan.dir');expect(launch).toContain('cwd:EV')
 expect(driver).toContain('await cleanupDriveIsolation(');expect(driver).not.toContain('catch { await sleep(1000) }')
 expect(helper).toContain('productRole');expect(helper).toContain('GetWindowText');expect(helper).toContain('reminder')
})
const good={different:0,checked:900,total:1000,taskbarPointIsGrid:true,occluded:0,productPixels:100,productSamples:4}
test('E-r4-R3I2 每次框选fresh核对；第5项/RB2也走同一入口，任一隐私条件失败停止整轮',async()=>{
 const checks=vi.fn(async()=>good),stop=vi.fn()
 for(let i=0;i<4;i++)await checkGridBeforeSelection(checks,stop)
 expect(checks).toHaveBeenCalledTimes(4);expect(stop).not.toHaveBeenCalled()
 for(const patch of [{different:1},{taskbarPointIsGrid:false},{checked:499},{occluded:1},{productSamples:0},{total:0},{checked:NaN}]){
  const bad=vi.fn(async()=>({...good,...patch})),end=vi.fn()
  await expect(checkGridBeforeSelection(bad,end)).rejects.toThrow('网格隐私核对失败');expect(end).toHaveBeenCalledTimes(1)
 }
})
test('E-r4-R3I2 请求核对失败或helper异常同样整轮停止，不沿用上次结果',async()=>{
 const checks=vi.fn().mockResolvedValueOnce(good).mockRejectedValueOnce(Error('helper失败')),stop=vi.fn()
 await checkGridBeforeSelection(checks,stop);await expect(checkGridBeforeSelection(checks,stop)).rejects.toThrow()
 expect(stop).toHaveBeenCalledTimes(1)
})
test('E-r4-R3I2 源码守卫：无屏幕PNG路径，产品区域独立WindowFromPoint核对，不能抬高窗口绕过遮挡',()=>{
 const driver=readFileSync(join(__dirname,'../../build/capture-p2e-drive.mjs'),'utf8'),helper=readFileSync(join(__dirname,'../../build/capture-p2e-helper.ps1'),'utf8')
 expect(driver).not.toMatch(/\bsnap\b|\.png|SnapRect/);expect(helper).not.toMatch(/SnapRect|\.Save\(|ImageFormat\.Png|'snap'/)
 const check=helper.slice(helper.indexOf('function Check('),helper.indexOf('function Find-Edit'))
 expect(check).not.toMatch(/RaiseApp|::Raise\(|Width \+ 48/)
 expect(helper).toContain('productSamples');expect(helper).toContain('occluded');expect(helper).toContain('PidAt')
 const entry=driver.slice(driver.indexOf('const enterSelection ='),driver.indexOf('const recover ='))
 expect(entry.indexOf('checkGridBeforeSelection')).toBeGreaterThanOrEqual(0)
 expect(entry.indexOf('checkGridBeforeSelection')).toBeLessThan(entry.indexOf("op: 'click'"))
})
test('E-r4-R3I3 helper卡住不响应：170秒独立截止杀全部进程树，并立即拒绝在途请求',async()=>{
 vi.useFakeTimers();const send=vi.fn(),requests=createHelperRequests(send),killTree=vi.fn(),expired=vi.fn(()=>requests.cancel(Error('硬截止')))
 const pending=requests.ask({op:'check'},300000),rejected=expect(pending).rejects.toThrow('硬截止')
 const deadline=createDriveDeadline(killTree,expired);deadline.register(101);deadline.register(202);deadline.register(303)
 await vi.advanceTimersByTimeAsync(169999);expect(killTree).not.toHaveBeenCalled()
 await vi.advanceTimersByTimeAsync(1);await rejected
 expect(killTree.mock.calls).toEqual([[101],[202],[303]]);expect(expired).toHaveBeenCalledTimes(1)
 expect(requests.pendingCount).toBe(0);await expect(requests.ask({op:'uia'})).rejects.toThrow('硬截止')
 deadline.dispose();expect(vi.getTimerCount()).toBe(0)
})
test('E-r4-R3I3 正常回复和停止均移除请求计时器；早停/重复登记/晚登记不留下进程',async()=>{
 vi.useFakeTimers();const send=vi.fn(),requests=createHelperRequests(send),killTree=vi.fn(),deadline=createDriveDeadline(killTree,()=>requests.cancel(Error('停止')))
 const p=requests.ask({op:'uia'});requests.reply({id:send.mock.calls[0]![0].id,found:true});expect(await p).toMatchObject({found:true})
 deadline.register(10);deadline.register(10);deadline.expire();deadline.register(20);deadline.expire()
 expect(killTree.mock.calls).toEqual([[10],[20]]);deadline.dispose();expect(vi.getTimerCount()).toBe(0)
})
test('E-r4-R3I3 源码守卫：独立Node看门狗、不依赖helper stop、枚举和清场有超时',()=>{
 const driver=readFileSync(join(__dirname,'../../build/capture-p2e-drive.mjs'),'utf8'),watch=readFileSync(join(__dirname,'../../build/capture-p2e-watchdog.mjs'),'utf8')
 expect(driver).toContain('capture-p2e-watchdog.mjs');expect(driver).toContain('spawn(process.execPath')
 expect(watch).toContain("'/T', '/F'");expect(watch).toContain('170000')
 expect(driver).toContain('timeout:2000');expect(driver).toContain('requests.cancel')
})

test('E-r4-R3I3 独立看门狗协议：helper无响应也在170秒杀子树再杀父树；通知失败不妨碍清场',async()=>{
 vi.useFakeTimers();const kill=vi.fn(),notify=vi.fn(),watch=createWatchdogControl(100,kill,notify)
 watch.line('{"op":"register","pid":200}');watch.line('{"op":"register","pid":300}')
 watch.line('bad-json');watch.line('{"op":"register","pid":null}')
 await vi.advanceTimersByTimeAsync(169999);expect(kill).not.toHaveBeenCalled()
 await vi.advanceTimersByTimeAsync(1);expect(kill.mock.calls).toEqual([[200],[300],[100]])
 expect(notify).toHaveBeenCalledWith({event:'expired'});expect(vi.getTimerCount()).toBe(0)
 const rejectedNotify=vi.fn(()=>{throw Error('通知断开')}),otherKill=vi.fn(),other=createWatchdogControl(1,otherKill,rejectedNotify)
 other.line('{"op":"register","pid":2}')
 expect(()=>other.disconnected()).toThrow('通知断开');expect(otherKill.mock.calls).toEqual([[2],[1]])
})

test('E-r4-R3I3 主驱动管道断开立即杀树；正常disarm去掉独立计时器',()=>{
 vi.useFakeTimers();const kill=vi.fn(),notify=vi.fn(),watch=createWatchdogControl(100,kill,notify)
 watch.line('{"op":"register","pid":200}');watch.disconnected();watch.disconnected()
 expect(kill.mock.calls).toEqual([[200],[100]]);expect(notify).toHaveBeenCalledTimes(1)
 const safe=createWatchdogControl(300,kill,notify);safe.line('{"op":"disarm"}');safe.disconnected()
 expect(safe.disarmed).toBe(true);expect(kill).toHaveBeenCalledTimes(2);expect(vi.getTimerCount()).toBe(0)
})
