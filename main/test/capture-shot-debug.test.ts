import {afterEach,expect,test,vi} from 'vitest'
import {createShotDiagnostics, checkShotDebugIsolation,guardShotCallback} from '../src/capture-shot-debug'
afterEach(()=>vi.useRealTimers())
test('E-r3-RB3 回调兜底默认零输出，开启时只记固定阶段；失败会收尾且不抛到全局',()=>{
 for(const enabled of [false,true]){
  const write=vi.fn(),debug=createShotDiagnostics(enabled?{GCJL_SHOT_DEBUG:'1'}:{},write),failed=vi.fn()
  expect(guardShotCallback(debug,7,()=>{throw Error('私密原话和图像')},failed)).toBe(false)
  expect(failed).toHaveBeenCalledTimes(1)
  expect(write.mock.calls).toEqual(enabled?[[`[capture-shot] {"stage":"callback-error","windowId":7}\n`]]:[])
  expect(()=>guardShotCallback(debug,7,()=>{throw Error('外层')},()=>{throw Error('收尾')})).not.toThrow()
 }
 const debug=createShotDiagnostics({GCJL_SHOT_DEBUG:'1'},()=>{throw Error('stdout已关闭')})
 expect(()=>guardShotCallback(debug,7,()=>{throw Error('回调')})).not.toThrow()
})
test('E-r2-RB1 没设GCJL_SHOT_DEBUG或非1时零输出、零心跳计时器',()=>{
 vi.useFakeTimers()
 for(const env of [{},{GCJL_SHOT_DEBUG:'0'},{GCJL_SHOT_DEBUG:'true'}]){
  const write=vi.fn(),debug=createShotDiagnostics(env,write)
  debug.stage('hiding',1);const stop=debug.heartbeat(1);vi.advanceTimersByTime(1500);stop();debug.stage('end',1)
  expect(write).not.toHaveBeenCalled();expect(vi.getTimerCount()).toBe(0)
 }
})
test('E-r2-RB1 开启诊断只输出阶段和窗口ID，取消后心跳及计时器释放',()=>{
 vi.useFakeTimers();const write=vi.fn(),debug=createShotDiagnostics({GCJL_SHOT_DEBUG:'1'},write)
 debug.stage('ready',1);debug.heartbeat(1);vi.advanceTimersByTime(1000);debug.stage('cancel',1);vi.advanceTimersByTime(1000)
 const rows=write.mock.calls.map(([line])=>JSON.parse(line.slice(15)))
 expect(rows.map(r=>r.stage)).toEqual(['ready','heartbeat','heartbeat','cancel'])
 for(const row of rows)expect(Object.keys(row)).toEqual(['stage','windowId'])
 expect(vi.getTimerCount()).toBe(0)
})
test('E-r2-RB1 无诊断隔离模式不输出；显式实机模式在开库前检查所有路径',()=>{
 const write=vi.fn(),app={isPackaged:true,getPath:()=> 'D:/shot-isolated/user-data'}
 expect(checkShotDebugIsolation(app,{},write)).toBe(true);expect(write).not.toHaveBeenCalled()
 const env={GCJL_SHOT_DEBUG:'1',GCJL_SHOT_DEBUG_ROOT:'D:/shot-isolated',APPDATA:'D:/shot-isolated/appdata',LOCALAPPDATA:'D:/shot-isolated/local',TEMP:'D:/shot-isolated/temp',TMP:'D:/shot-isolated/temp'}
 expect(checkShotDebugIsolation(app,env,write)).toBe(true)
 expect(JSON.parse(write.mock.calls.at(-1)![0].slice('[capture-shot-startup] '.length))).toMatchObject({ok:true,dbPath:'D:\\shot-isolated\\user-data\\data.db'})
 for(const patch of [{TEMP:'D:/other'},{TMP:'D:/other'},{APPDATA:'D:/other'},{LOCALAPPDATA:'D:/other'}])expect(checkShotDebugIsolation(app,{...env,...patch},write)).toBe(false)
 expect(checkShotDebugIsolation({...app,isPackaged:false},env,write)).toBe(false)
 expect(checkShotDebugIsolation({...app,getPath:()=> 'D:/other'},env,write)).toBe(false)
})
