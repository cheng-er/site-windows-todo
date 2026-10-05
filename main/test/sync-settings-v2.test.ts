// @vitest-environment node
import { expect, test, vi } from 'vitest'
import { assertProtocolSwitchAllowed, DEFAULT_SETTINGS } from '../src/sync-settings.ts'
import { RpcError } from '@core/errors.ts'
import { METHODS } from '@core/rpc.ts'
import { makeHarness } from '../../core/test/helpers.ts'
import { SyncScheduler } from '../src/sync-scheduler.ts'
import { configureForceLegacy } from '@core/sync/v2-storage.ts'
import { tmpdir } from 'node:os'

vi.mock('electron',()=>({safeStorage:{}}))

test('L2 在途协议切换返回稳定 RPC 错误和可读原因，不吞成内部错误',()=>{
  const h=makeHarness()
  METHODS['__test.protocolSwitch']={permission:'local-only',kind:'read',parse:()=>({}),
    run:()=>assertProtocolSwitchAllowed(DEFAULT_SETTINGS,{forceLegacy11:true},true)}
  try {
    expect(()=>h.rpc.dispatch('__test.protocolSwitch',{})).toThrowError(expect.objectContaining({code:'NO_CHANGE',message:'同步正在进行，结束后才能切换协议'}))
    expect(()=>h.rpc.dispatch('__test.protocolSwitch',{})).toThrowError(RpcError)
  } finally {delete METHODS['__test.protocolSwitch'];h.db.close()}
})
test.each([{forceLegacy11:false},{enabled:false},{forceLegacy11:'true'}])('L2 在途仅拦改变协议的布尔 patch：%j',patch=>{
  expect(()=>assertProtocolSwitchAllowed(DEFAULT_SETTINGS,patch,true)).not.toThrow()
})
test('L2 同步结束后允许协议切换',()=>{
  expect(()=>assertProtocolSwitchAllowed(DEFAULT_SETTINGS,{forceLegacy11:true},false)).not.toThrow()
})
test('确认拒收后立刻广播同步状态，未处理条数归零且证据行仍在',()=>{
  const h=makeHarness(),onStatus=vi.fn()
  h.db.run('INSERT INTO sync_v2_rejections(identity,item_id,field,reason,evidence) VALUES (?,?,?,?,?)','r1','item','domain','ISSUE_MUST_BE_WORK','{"kept":true}')
  const scheduler=new SyncScheduler({db:h.db,windows:()=>[],onChanged:vi.fn(),archiveDir:tmpdir(),today:()=> '2026-10-01',deliveryId:()=> 'unused'})
  scheduler.onStatus=onStatus
  try {
    scheduler.acknowledge({kind:'rejection',identity:'r1'})
    expect(onStatus).toHaveBeenCalled()
    const st=onStatus.mock.calls.at(-1)?.[0] as {protocol:{rejections:unknown[]}}
    expect(st.protocol.rejections).toEqual([])
    expect(h.db.get<{handled:number}>('SELECT handled FROM sync_v2_rejections WHERE identity=?', 'r1')?.handled).toBe(1)
    expect(h.db.get<{n:number}>('SELECT COUNT(*) AS n FROM sync_v2_rejections')?.n).toBe(1)
  } finally {scheduler.stop();h.db.close()}
})
test('L3 同步关闭时切换协议也立即广播真实强制状态，不等待下一次同步',()=>{
  const h=makeHarness(),onStatus=vi.fn()
  const scheduler=new SyncScheduler({db:h.db,windows:()=>[],onChanged:vi.fn(),archiveDir:tmpdir(),today:()=> '2026-10-01',deliveryId:()=> 'unused'})
  scheduler.onStatus=onStatus
  try {
    configureForceLegacy(h.db,true);scheduler.reschedule()
    expect(onStatus).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({running:false,nextAtMs:0,protocol:expect.objectContaining({forceLegacy11:true})}))
  } finally {scheduler.stop();h.db.close()}
})
