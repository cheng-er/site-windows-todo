import { fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import { SettingsView, type SyncStatusView } from '../src/components/SettingsView'
import { syncEvidence, useSyncUi } from '../src/lib/sync-ui'
import type { AppClient } from '@core/client.ts'

const settings={forceLegacy11:false,enabled:false,baseUrl:'',dir:'',user:'',hasPassword:false,intervalMinutes:0,
  encryptionAvailable:true,passwordUndecryptable:false,dryRunOnly:true,dryRunLocked:true,dryRunLockReason:'no-cutover' as const}
const props=()=>({theme:'light' as const,onTheme:vi.fn(),sync:settings,syncStatus:null,onSyncConfigure:vi.fn(),onSyncNow:vi.fn(),
  onExport:vi.fn(),templates:[],onTemplateApply:vi.fn(),onTemplateDelete:vi.fn(),remote:null,onRemoteConfigure:vi.fn()})
const status=(state:string,paused=0):SyncStatusView=>({running:false,lastSummary:'',lastOutcome:'NEVER',lastAtMs:0,
  protocol:{protocolState:state,pausedCount:paused,rejections:[],conflicts:[]}})

test('旧协议开关传递布尔 patch；结构写闸仍锁定，开关与写闸权限独立',()=>{
  const p=props();render(<SettingsView {...p} />)
  fireEvent.click(screen.getByRole('switch',{name:'强制使用旧协议 1.1'}))
  expect(p.onSyncConfigure).toHaveBeenCalledExactlyOnceWith({forceLegacy11:true})
  expect(screen.getByRole('switch',{name:'暂不向手机发送改动'})).toBeDisabled()
  expect(p.onRemoteConfigure).not.toHaveBeenCalled()
})

test.each([['OFFER_SAVED',0,'正在协商'],['ACCEPT_SAVED',0,'正在协商'],['ACTIVE_WAIT_UPLINK',0,'正在协商'],
  ['INACTIVE',0,'等待对端升级'],['INACTIVE',1,'已暂停'],['ACTIVE',0,'新版协议 2.0']])('状态 %s/%s 可见', (state,paused,label)=>{
  render(<SettingsView {...props()} syncStatus={status(String(state),Number(paused))} />)
  expect(screen.getByText(String(label))).toBeInTheDocument()
})

test('同步中禁止协议切换；拒收原因与冲突原值在设置内可读',()=>{
  const s=status('ACTIVE');s.running=true
  s.protocol!.rejections=[{item_id:'任务A',field:'domain',reason:'ISSUE_MUST_BE_WORK',evidence:'{"event":{"payload":{"domain":"daily"}}}'}]
  s.protocol!.conflicts=[{item_id:'任务B',field:'my_day_date',evidence:'{"local":{"value":"2026-10-03"},"incoming":{"value":"2026-10-08"},"adopted":{"value":"2026-10-08"}}'}]
  render(<SettingsView {...props()} syncStatus={s} />)
  expect(screen.getByRole('switch',{name:'强制使用旧协议 1.1'})).toBeDisabled()
  expect(screen.getByText('这条没采用')).toBeInTheDocument()
  expect(screen.getByText(/任务A：问题只能归工程；被拒内容：日常/)).toBeInTheDocument()
  expect(screen.getByText(/本机原值：2026-10-03；对端提交：2026-10-08；采用值：2026-10-08/)).toBeInTheDocument()
  expect(syncEvidence('{坏JSON','domain')).toContain('证据无法读取')
})

test('保存旧协议开关后刷新同步状态，暂停提示无需等待下一轮同步',async()=>{
  let changed=false
  const request=vi.fn(async(method:string)=>method==='sync.settings'?settings:status('INACTIVE',changed?1:0))
  const mutate=vi.fn(async()=>{changed=true;return {...settings,forceLegacy11:true}})
  const client={request,mutate} as unknown as AppClient,toast=vi.fn()
  const {result}=renderHook(()=>useSyncUi(client,toast))
  await waitFor(()=>expect(result.current.status?.protocol?.pausedCount).toBe(0))
  result.current.configure({forceLegacy11:true})
  await waitFor(()=>expect(result.current.status?.protocol?.pausedCount).toBe(1))
  expect(result.current.settings?.forceLegacy11).toBe(true)
})
