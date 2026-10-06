import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {expect,test} from 'vitest'
import {prepareDriveIsolation,parseShotDiagnostic} from '../../build/capture-p2e-drive.mjs'
test('E-r2-RB1 集中驱动隔离计划全部落在新根目录，禁用调试/开发/同步启动参数',()=>{
 const plan=prepareDriveIsolation('D:/shot-drive-isolated',{NODE_OPTIONS:'forbidden',VITE_DEV_SERVER_URL:'forbidden',SYNCCHECK:'1',ELECTRON_RUN_AS_NODE:'1'})
 expect(plan.dbPath).toBe('D:\\shot-drive-isolated\\user-data\\data.db')
 for(const key of ['APPDATA','LOCALAPPDATA','TEMP','TMP'])expect(plan.env[key]).toContain('D:\\shot-drive-isolated\\')
 expect(plan.env.GCJL_SHOT_DEBUG).toBe('1');expect(plan.env.NODE_OPTIONS).toBeUndefined();expect(plan.env.SYNCCHECK).toBeUndefined()
 expect(plan.args).toEqual(['--user-data-dir=D:\\shot-drive-isolated\\user-data','--no-first-run'])
})
test('E-r3-drive 合并可用驱动：stdout阶段、真实快捷键和隐私网格；无调试连接',()=>{
 expect(parseShotDiagnostic('[capture-shot] {"stage":"ready","windowId":1}')).toEqual({stage:'ready',windowId:1})
 expect(parseShotDiagnostic('原话不应回传')).toBeNull();expect(parseShotDiagnostic('[capture-shot] broken')).toBeNull()
 const source=readFileSync(join(__dirname,'../../build/capture-p2e-drive.mjs'),'utf8')
 expect(source).not.toMatch(/--inspect|remote-debugging|new WebSocket|Debugger\.|Runtime\.evaluate|Input\.dispatch|keybd_event|SendKeys/)
 const helperBytes=readFileSync(join(__dirname,'../../build/capture-p2e-helper.ps1')),helper=helperBytes.toString('utf8')
 expect(helperBytes.subarray(0,3)).toEqual(Buffer.from([0xef,0xbb,0xbf]))
 expect(helper).toContain('SendInput');expect(source).toContain("op: 'hotkey', keys: HOTKEY")
 expect(helper).toContain('CopyFromScreen');expect(helper).not.toContain('$actual.Save')
 expect(source).toContain('会显示桌面窗口，只在设计方安排的集中实机验证时段运行')
 expect(source).toContain('import.meta.url===pathToFileURL(resolve(process.argv[1])).href')
 expect(source).toContain('capture-p2e-watchdog.mjs');expect(source).not.toContain('180000');expect(source).toContain('RB3 回调异常')
 expect(source).not.toContain('recheck2');expect(source).not.toContain('file:///D:')
 expect(helper).toContain('ReadLineAsync');expect(helper).not.toContain('[Console]::In.ReadLineAsync')
 expect(helper).toContain("event = 'minimized'; id = $c.id")
 expect(helper).toContain("event = 'grid-ready'; id = $c.id")
 expect(helper).toContain('WindowDetails');expect(helper).toContain('GetClassName')
 expect(helper).toContain('foregroundApp')
})
