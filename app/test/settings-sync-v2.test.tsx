import { fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import { SettingsView, type SyncStatusView } from '../src/components/SettingsView'
import { syncEvidence, useSyncUi } from '../src/lib/sync-ui'
import type { AppClient } from '@core/client.ts'

const settings={forceLegacy11:false,enabled:false,baseUrl:'',dir:'',user:'',hasPassword:false,intervalMinutes:0,
  encryptionAvailable:true,passwordUndecryptable:false,dryRunOnly:true,dryRunLocked:true,dryRunLockReason:'no-cutover' as const}
const props=()=>({theme:'light' as const,onTheme:vi.fn(),sync:settings,syncStatus:null,onSyncConfigure:vi.fn(),onSyncNow:vi.fn(),
  onExport:vi.fn(),templates:[],onTemplateApply:vi.fn(),onTemplateDelete:vi.fn(),remote:null,onRemoteConfigure:vi.fn()})
const status=(state:string,paused=0,syncConfigured=true):SyncStatusView=>({running:false,lastSummary:'',lastOutcome:'NEVER',lastAtMs:0,
  syncConfigured,
  protocol:{protocolState:state,pausedCount:paused,rejections:[],conflicts:[]}})

test('旧协议开关传递布尔 patch；结构写闸仍锁定，开关与写闸权限独立',()=>{
  const p=props();render(<SettingsView {...p} />)
  fireEvent.click(screen.getByRole('switch',{name:'兼容旧版手机端'}))
  expect(p.onSyncConfigure).toHaveBeenCalledExactlyOnceWith({forceLegacy11:true})
  expect(screen.getByRole('switch',{name:'暂不向手机发送改动'})).toBeDisabled()
  expect(p.onRemoteConfigure).not.toHaveBeenCalled()
})

test.each([['OFFER_SAVED',0,'正在连接手机端'],['ACCEPT_SAVED',0,'正在连接手机端'],['ACTIVE_WAIT_UPLINK',0,'正在连接手机端'],
  ['INACTIVE',0,'等待手机端升级'],['INACTIVE',1,'已暂停发送'],['ACTIVE',0,'正常']])('状态 %s/%s 可见', (state,paused,label)=>{
  render(<SettingsView {...props()} syncStatus={status(String(state),Number(paused))} />)
  expect(screen.getByText(String(label))).toBeInTheDocument()
})

test('同步没开或没配置时，「手机端连接」协商状态整行不显示',()=>{
  const p=props()
  for(const s of ['INACTIVE','OFFER_SAVED','ACCEPT_SAVED','ACTIVE_WAIT_UPLINK','ACTIVE']) {
    const {unmount}=render(<SettingsView {...p} syncStatus={status(s,0,false)} />)
    expect(screen.queryByText('手机端连接'),s).toBeNull()
    unmount()
  }
  /* 拒绝/冲突记录是真数据，同步没开也仍然可见 */
  const s=status('INACTIVE',0,false)
  s.protocol!.rejections=[{item_id:'任务A',field:'domain',reason:'ISSUE_MUST_BE_WORK',evidence:'{}'}]
  render(<SettingsView {...p} syncStatus={s} />)
  expect(screen.getByText('这条没采用')).toBeInTheDocument()
  expect(screen.queryByText('手机端连接')).toBeNull()
})

test('同步中禁止协议切换；拒收原因与冲突原值在设置内可读',()=>{
  const s=status('ACTIVE');s.running=true
  s.protocol!.rejections=[{item_id:'任务A',field:'domain',reason:'ISSUE_MUST_BE_WORK',evidence:'{"event":{"payload":{"domain":"daily"}}}'}]
  s.protocol!.conflicts=[{item_id:'任务B',field:'my_day_date',evidence:'{"local":{"value":"2026-10-03"},"incoming":{"value":"2026-10-08"},"adopted":{"value":"2026-10-08"}}'}]
  render(<SettingsView {...props()} syncStatus={s} />)
  expect(screen.getByRole('switch',{name:'兼容旧版手机端'})).toBeDisabled()
  expect(screen.getByText('这条没采用')).toBeInTheDocument()
  expect(screen.getByText(/任务A：问题只能归工程；未采用的内容：日常/)).toBeInTheDocument()
  expect(screen.getByText(/电脑上的值：2026-10-03；手机提交的值：2026-10-08；采用的值：2026-10-08/)).toBeInTheDocument()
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

test('M2 门控保留独立显示，卡批积压仍只显示可发改动；L3 强制标记以状态为准',()=>{
  const s=status('INACTIVE');s.protocol!.forceLegacy11=true;s.gatedCount=2
  s.stuck={sinceMs:86400000,puts:25,backlog:1,backlogTrusted:true}
  render(<SettingsView {...props()} syncStatus={s} />)
  expect(screen.getByText('兼容模式')).toBeInTheDocument()
  expect(screen.queryByText('等待手机端升级')).not.toBeInTheDocument()
  expect(screen.getByText('暂缓发送的改动')).toBeInTheDocument()
  /* 精确条数：门控 2 条必须原样显示出来，不许只剩个标签 */
  const gatedRow = screen.getByText('暂缓发送的改动').closest('.set-row') as HTMLElement
  expect(within(gatedRow).getByText('2 条')).toBeInTheDocument()
  expect(screen.getByText(/后面还有 1 条改动等待发送/)).toBeInTheDocument()
})
test('L4 裸 Assertion 的拒绝证据可读，无证据时不留下尾随分号',()=>{
  const s=status('ACTIVE');s.protocol!.rejections=[
    {item_id:'不存在的目标',field:'my_day_date',reason:'TARGET_MISSING',evidence:'{"field":"my_day_date","value":"2026-10-08","ms":1790812800000,"by":"sj"}'},
    {item_id:'空证据',field:'domain',reason:'TARGET_MISSING',evidence:'{}'}]
  render(<SettingsView {...props()} syncStatus={s} />)
  expect(screen.getByText('不存在的目标：目标事项不存在；未采用的内容：2026-10-08')).toBeInTheDocument()
  expect(screen.getByText('空证据：目标事项不存在')).toBeInTheDocument()
  expect(screen.queryByText('空证据：目标事项不存在；')).not.toBeInTheDocument()
  expect(syncEvidence('{"field":"my_day_date","value":null}','my_day_date')).toBe('未采用的内容：已清空')
})
