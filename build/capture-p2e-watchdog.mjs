/** 只由集中实机驱动启动。170秒杀进程树，不依赖UIA助手或主驱动响应。本轮只写不跑。 */
import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {createWatchdogControl} from './capture-p2e-control.mjs'

function run() {
  const parent=Number(process.argv[2])
  if(!Number.isInteger(parent)||parent<=0)throw Error('仅由集中驱动传入有效父进程ID')
  const taskkill=`${process.env.SystemRoot||'C:/Windows'}/System32/taskkill.exe`
  const killTree=pid=>{
    const child=spawn(taskkill,['/PID',String(pid),'/T', '/F'],{windowsHide:true,timeout:2000,stdio:'ignore'})
    child.on('error',()=>{process.stderr.write('看门狗未能执行taskkill\n')})
  }
  // 170000ms 截止；不等待 UIA 或主驱动响应。
  const control=createWatchdogControl(parent,killTree,row=>process.stdout.write(JSON.stringify(row)+'\n'))
  // 父树包含助手、产品、网格和本看门狗；子树先杀，父树最后杀。
  const input=createInterface({input:process.stdin})
  input.on('line',line=>{
    control.line(line)
    if(control.disarmed){input.close();process.exitCode=0}
  })
  input.on('close',()=>control.disconnected())
  process.stdout.on('error',()=>control.disconnected())
  process.stderr.on('error',()=>control.disconnected())
  // 给主驱动一个确认，在任何产品窗口启动前看门狗已运行。
  process.stdout.write('{"event":"watchdog-ready"}\n')
  // 父进程始终纳入截止，避免主驱动卡住或根本没能登记子进程。
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)run()
