import { render, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { testTempDir } from '../../main/test/temp-dir'
import App from '../src/App'
import { createMockTransport } from '../src/lib/mock-transport'
import { today } from '../src/lib/date'
import { UiStateStore } from '../../main/src/ui-state'

const handlers=vi.hoisted(()=>new Map<string,(...args:never[])=>unknown>())
vi.mock('electron',()=>({ipcMain:{on:()=>{},handle:(key:string,fn:(...args:never[])=>unknown)=>handlers.set(key,fn)}}))
import { installIpc, trustWindow, RPC_CHANNEL } from '../../main/src/ipc'
afterEach(()=>{delete window.api;handlers.clear()})

test('点知道了经主进程IPC写磁盘，独立进程重读后重开卡片仍关闭',async()=>{
  const dir=testTempDir(join(tmpdir(),'p143b-ui-restart-'))
  const store=new UiStateStore(dir);store.savePrefs({page:'myday',domain:'all'})
  const transport=createMockTransport({scenario:'empty',net:'instant',today})
  const web=Object.assign(new EventEmitter(),{id:1432,mainFrame:{url:'file:///index.html'}})
  const win=Object.assign(new EventEmitter(),{webContents:web});trustWindow(win as never,'main')
  installIpc({rpc:{dispatch:(method:string,params:unknown)=>transport.send(method,params)} as never,
    startup:{status:()=>({ok:true,code:'READY',summary:'',dbPath:'',reportPath:''}),openDataDirectory:()=>{},openStartupReport:()=>{},quit:()=>{}},
    uiState:{load:()=>store.view(),save:patch=>store.savePrefs(patch)},devUrl:undefined,windows:()=>[]})
  const rpc=handlers.get(RPC_CHANNEL)!
  window.api={request:async(method,params)=>rpc({sender:web,senderFrame:web.mainFrame} as never,{method,params} as never),subscribe:()=>()=>{},onFocusItem:()=>()=>{},onQuickAdd:()=>()=>{}} as never
  const view=render(<App/>);await screen.findByRole('complementary',{name:'开始使用'})
  fireEvent.click(screen.getByRole('button',{name:'知道了'}))
  await waitFor(()=>expect(JSON.parse(readFileSync(join(dir,'ui-state.json'),'utf8')).prefs.startCardDismissed).toBe(true))
  view.unmount();win.emit('closed')
  const worker=join(dir,'ui-prefs-read.cjs')
  const options={entryPoints:[resolve('main/test/fixtures/ui-prefs-restart-r2.ts')],outfile:worker,bundle:true,platform:'node',format:'cjs',alias:{'@core':resolve('core/src')}}
  execFileSync(process.execPath,['--input-type=module','-e',`import {buildSync} from 'esbuild';buildSync(${JSON.stringify(options)})`],{timeout:10000,windowsHide:true})
  const reloaded=JSON.parse(execFileSync(process.execPath,[worker,dir],{encoding:'utf8',timeout:10000,windowsHide:true}))
  expect(reloaded.prefs.startCardDismissed).toBe(true)
  trustWindow(win as never,'main')
  installIpc({rpc:{dispatch:(method:string,params:unknown)=>transport.send(method,params)} as never,startup:{status:()=>({ok:true,code:'READY',summary:'',dbPath:'',reportPath:''}),openDataDirectory:()=>{},openStartupReport:()=>{},quit:()=>{}},uiState:{load:()=>reloaded,save:patch=>store.savePrefs(patch)},devUrl:undefined,windows:()=>[]})
  render(<App/>);await screen.findByText('还没有事项')
  expect(screen.queryByRole('complementary',{name:'开始使用'})).toBeNull();win.emit('closed')
})
