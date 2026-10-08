import {render,renderHook,screen,fireEvent,waitFor,act,cleanup} from '@testing-library/react';
import {test,expect,afterEach,vi} from 'vitest';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import App from '../src/App';
import {AiSection} from '../src/components/AiSettings';
import CaptureApp from '../src/capture/CaptureApp';
import {ClientError} from '../../core/src/client.ts';
import {useSyncUi} from '../src/lib/sync-ui';
import {useActions} from '../src/lib/queries';
import {SettingsView} from '../src/components/SettingsView';
import type {ComponentProps} from 'react';
import {rpcErrorText} from '../src/lib/errors';
import { PhotoImage } from '../src/components/PhotoImage';
import { Sidebar } from '../src/components/Sidebar';
const RAW='INTERNAL ENGLISH RAW SQLITE_DIAGNOSTIC_143B';
afterEach(()=>{cleanup();delete window.api;vi.restoreAllMocks();vi.unstubAllGlobals()});
const api=(f:(method:string, params?:unknown)=>Promise<unknown>)=>({request:f,subscribe:()=>()=>{},onFocusItem:()=>()=>{},onQuickAdd:()=>()=>{}});
const aiView={enabled:false,encryptionAvailable:true,providers:[],routes:{fast:null,deep:null,vision:null},content:{title:true,steps:true,note:true,timeline:true}};
test.each(['outside','directory','extension','missing'])('I2 %s 未核验报告按钮隐藏',async name=>{
 window.api=api(async(method)=>method==='app.startupStatus'?{ok:true,value:{ok:false,code:'DB_OPEN_FAILED',summary:'',dbPath:'D:/fixture/data.db',reportPath:'D:/fixture/check.json',upgradeBlocked:{message:'已停止',schemaVersion:2,backupPaths:[],reportPath:`D:/fixture/${name}.log`}}}:{ok:true,value:{prefs:{},warning:null}}) as never;
 render(<App/>);await screen.findByText('升级已停止');console.log('I2 UI',name,'button=',!!screen.queryByRole('button',{name:'打开升级报告'}));expect(screen.queryByRole('button',{name:'打开升级报告'})).toBeNull();
});
test('I5 AI设置 INTERNAL 原文不显示',async()=>{
 const client={request:async()=>aiView,mutate:async()=>{throw new ClientError('INTERNAL',RAW)},subscribe:()=>()=>{},invalidate:()=>{}};
 render(<AiSection client={client as never}/>);fireEvent.click(await screen.findByRole('switch',{name:'用 AI'}));const alert=await screen.findByRole('alert');console.log('AI alert',alert.textContent);expect(alert.textContent).toBe('操作没有完成，请重试。');expect(document.body.textContent).not.toContain(RAW);
});
test('I5 随手记保存 INTERNAL 原文不显示',async()=>{
 vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}});
 window.api=api(async(method)=>{if(method==='items.createDrafts')return {ok:false,code:'INTERNAL',message:RAW};if(method==='capture.state')return {ok:true,value:null};if(method==='app.getUiState')return {ok:true,value:{prefs:{},warning:null}};if(method==='ai.settings')return {ok:true,value:aiView};return {ok:true,value:{}}}) as never;
 render(<CaptureApp/>);const box=await screen.findByRole('textbox',{name:'记一件事'});await act(async()=>{});fireEvent.change(box,{target:{value:'明天买螺丝'}});fireEvent.keyDown(box,{key:'Enter'});const button=await screen.findByRole('button',{name:/确认.*保存|保存/});fireEvent.click(button);await screen.findByText(/保存失败/);console.log('capture',document.body.textContent);expect(document.body.textContent).not.toContain(RAW);expect(document.body.textContent).toContain('操作没有完成，请重试。');
});
test('I5 同步catch INTERNAL 原文不显示',async()=>{
 const toast=vi.fn();const client={request:async()=>({}),mutate:async()=>{throw new ClientError('INTERNAL',RAW)},subscribe:()=>()=>{},invalidate:()=>{}};
 const {result}=renderHook(()=>useSyncUi(client as never,toast));act(()=>result.current.runNow(false));await waitFor(()=>expect(toast).toHaveBeenCalled());console.log('sync rejected',toast.mock.calls);expect(toast).toHaveBeenCalledWith('操作没有完成，请重试。');
});
test('I5 批量catch INTERNAL 原文不显示',async()=>{
 const toast=vi.fn(),q=new QueryClient({defaultOptions:{queries:{retry:false},mutations:{retry:false}}});const client={request:async()=>[],mutate:async()=>{throw new ClientError('INTERNAL',RAW)},subscribe:()=>()=>{},invalidate:()=>{}};
 const {result}=renderHook(()=>useActions(client as never,toast),{wrapper:({children})=><QueryClientProvider client={q}>{children}</QueryClientProvider>});await act(async()=>{await result.current.batch(['fixture'],'delete')});console.log('batch',toast.mock.calls);expect(toast).toHaveBeenCalledWith('操作没有完成，请重试。');
});
test('I5 拒开页IPC INTERNAL 原文不显示',async()=>{
 window.api=api(async(method)=>method==='app.startupStatus'?{ok:true,value:{ok:false,code:'DB_OPEN_FAILED',failureKind:'corrupt',dbPath:'D:/fixture/data.db',reportPath:'D:/fixture/check.json',summary:''}}:method==='app.getUiState'?{ok:true,value:{prefs:{},warning:null}}:{ok:false,code:'INTERNAL',message:RAW}) as never;
 render(<App/>);fireEvent.click(await screen.findByRole('button',{name:'打开备份目录'}));const status=await screen.findByRole('status');console.log('refusal IPC',status.textContent);expect(status.textContent).not.toContain(RAW);
});
test('I5 拒开页升级RPC INTERNAL 原文不显示',async()=>{
 window.api=api(async(method)=>method==='app.startupStatus'?{ok:true,value:{ok:false,code:'DB_OPEN_FAILED',dbPath:'D:/fixture/data.db',reportPath:'D:/fixture/check.json',summary:'',migration:{found:2,expected:3,commands:['fixture']}}}:method==='app.getUiState'?{ok:true,value:{prefs:{},warning:null}}:{ok:false,code:'INTERNAL',message:RAW}) as never;
 render(<App/>);fireEvent.click(await screen.findByRole('button',{name:'备份并升级'}));const status=await screen.findByRole('status');console.log('refusal upgrade',status.textContent);expect(status.textContent).not.toContain(RAW);
});
test('I5 同步resolve失败摘要 INTERNAL 原文不显示',async()=>{
 const toast=vi.fn();const client={request:async()=>({}),mutate:async()=>({lastOutcome:'FAILURE',lastSummary:`同步出错：${RAW}`}),subscribe:()=>()=>{},invalidate:()=>{}};
 const {result}=renderHook(()=>useSyncUi(client as never,toast));act(()=>result.current.runNow(true));await waitFor(()=>expect(toast).toHaveBeenCalled());console.log('sync resolved failure',toast.mock.calls);expect(toast.mock.calls.flat().join('')).not.toContain(RAW);
});
test('I5 AI能力正常返回的失败原文不显示',async()=>{
 const view={...aiView,enabled:true,providers:[{id:'fixture',name:'测试服务',format:'openai',baseUrl:'http://fixture.invalid',models:['fixture-model'],hasKey:false,capabilities:{'fixture-model':{ok:false,error:RAW,latencyMs:null,structured:false,vision:false,stream:false,checkedAt:''}}}]};
 const client={request:async()=>view,mutate:async()=>view,subscribe:()=>()=>{},invalidate:()=>{}};
 render(<AiSection client={client as never}/>);await screen.findByText('fixture-model');console.log('AI raw',document.body.textContent);expect(document.body.textContent).not.toContain(RAW);
});
test('I6 了解更多默认收起且协议写入/同步中禁用保留',async()=>{
 const configure=vi.fn();const props={theme:'light',onTheme:()=>{},sync:{enabled:true,forceLegacy11:false},syncStatus:{running:false,syncConfigured:true,protocol:{protocolState:'ACTIVE',pausedCount:0,rejections:[],conflicts:[]}},onSyncConfigure:configure,onSyncNow:()=>{},onExport:()=>{},templates:[],onTemplateApply:()=>{},onTemplateDelete:()=>{},remote:null,onRemoteConfigure:()=>{}};
 const v=render(<SettingsView {...(props as unknown as ComponentProps<typeof SettingsView>)}/>);const summary=screen.getByText(/了解更多/);const details=summary.closest('details')!;expect(details.open).toBe(false);expect(details.closest('section')?.id).toBe('set-status');fireEvent.click(summary);const toggle=screen.getByRole('switch',{name:'兼容旧版手机端'});expect(toggle.closest('details')).toBe(details);fireEvent.click(toggle);expect(configure).toHaveBeenCalledWith({forceLegacy11:true});v.rerender(<SettingsView {...({...props,syncStatus:{...props.syncStatus,running:true}} as unknown as ComponentProps<typeof SettingsView>)}/>);expect(screen.getByRole('switch',{name:'兼容旧版手机端'})).toBeDisabled();
});
test('A62 同步阻止原因应保留定稿',()=>{const actual=rpcErrorText(new ClientError('NO_CHANGE','正在同步，请稍后再切换。'));console.log('NO_CHANGE mapped',actual);expect(actual).toBe('正在同步，请稍后再切换。')});

const settingsProps = () => ({theme:'light', onTheme:()=>{}, sync:null, syncStatus:null,
  onSyncConfigure:()=>{}, onSyncNow:()=>{}, onExport:()=>{}, templates:[], onTemplateApply:()=>{},
  onTemplateDelete:()=>{}, remote:null, onRemoteConfigure:()=>{}} as ComponentProps<typeof SettingsView>);

test('备份lastError原文不上屏', () => {
  render(<SettingsView {...settingsProps()} backup={{dataPath:'fixture',itemCount:0,dbSizeBytes:0,running:false,
    automatic:{lastSuccessAtMs:null,relativePath:null,exists:false},manual:{lastSuccessAtMs:null,relativePath:null,exists:false},lastError:RAW}}/>);
  expect(document.body.textContent).not.toContain(RAW);
  expect(document.body.textContent).toContain('备份没有完成，请重试。');
});

test.each([true,false])('同步FAILURE原文不进入设置和侧栏title，running=%s', running => {
  const status={running,lastSummary:RAW,lastOutcome:'FAILURE',lastAtMs:0};
  const p=settingsProps();
  render(<><SettingsView {...p} syncStatus={status}/><Sidebar page="all" onPage={()=>{}} domain="all" onDomain={()=>{}}
    collapsed={false} onToggleCollapsed={()=>{}} ctx={null} sync={{enabled:true} as never} syncStatus={status}
    onOpenSync={()=>{}} onOpenSettings={()=>{}}/></>);
  expect(document.body.textContent).not.toContain(RAW);
  expect(document.body.innerHTML).not.toContain(RAW);
});

test.each([false,true])('升级返回结果的原文只可进入诊断详情，blocked=%s', blocked => {
  window.api=api(async method=>method==='app.startupStatus'?{ok:true,value:{ok:false,code:'DB_OPEN_FAILED',dbPath:'fixture',reportPath:'report',summary:'',migration:{found:2,expected:3,commands:['fixture']}}}:method==='app.getUiState'?{ok:true,value:{prefs:{},warning:null}}:{ok:true,value:{ok:false,schemaVersion:2,completedVersion:2,failedStep:'2→3',message:RAW,backupPaths:[],reportPath:null,...(blocked?{blocked:{schemaVersion:2,message:RAW,backupPaths:[],reportPath:null}}:{})}}) as never;
  const view=render(<App/>);
  return screen.findByRole('button',{name:'备份并升级'}).then(async button=>{
    fireEvent.click(button);
    await screen.findByText(blocked?'升级已停止':'升级没有完成');
    for(const lede of view.container.querySelectorAll('.rf-lede,.startup-message')) expect(lede.textContent).not.toContain(RAW);
  });
});

test('随手记失败通用句不出现双句号',async()=>{
  vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}});
  window.api=api(async method=>method==='items.createDrafts'?{ok:false,code:'INTERNAL',message:RAW}:method==='capture.state'?{ok:true,value:null}:method==='app.getUiState'?{ok:true,value:{prefs:{},warning:null}}:method==='ai.settings'?{ok:true,value:aiView}:{ok:true,value:{}}) as never;
  render(<CaptureApp/>);const box=await screen.findByRole('textbox',{name:'记一件事'});await act(async()=>{});
  fireEvent.change(box,{target:{value:'明天买螺丝'}});fireEvent.keyDown(box,{key:'Enter'});
  fireEvent.click(await screen.findByRole('button',{name:/确认.*保存|保存/}));await screen.findByText(/保存失败/);
  expect(document.body.textContent).not.toContain('。。');
});

test.each(['offline','unconfigured','missing','unsupported','retry'])('照片%s响应的原文不上屏',async status=>{
  vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify({status,message:RAW}),{status:503})));
  render(<PhotoImage itemId="fixture" refPath="2026-09-30/原图/fixture/01.jpg" index={0} alt="测试照片"/>);
  const img=screen.queryByAltText('测试照片');expect(img).not.toBeNull();fireEvent.error(img!);
  await waitFor(()=>expect(fetch).toHaveBeenCalled());await act(async()=>{});
  expect(document.body.innerHTML).not.toContain(RAW);
});

test('照片导出逐条原文不上toast',async()=>{
  const toast=vi.fn(),q=new QueryClient({defaultOptions:{queries:{retry:false},mutations:{retry:false}}});
  const client={request:async()=>({saved:false,results:[{index:0,ok:false,message:RAW}]}),mutate:async()=>({}),subscribe:()=>()=>{},invalidate:()=>{}};
  const {result}=renderHook(()=>useActions(client as never,toast),{wrapper:({children})=><QueryClientProvider client={q}>{children}</QueryClientProvider>});
  await act(async()=>{await result.current.exportPhotos('fixture',[0])});
  expect(toast.mock.calls.flat().join('')).not.toContain(RAW);
});

test('A08 重新发送使用应用内确认，取消不调用，确认按钮定稿',async()=>{
  const native=vi.spyOn(window,'confirm').mockReturnValue(false), resend=vi.fn();
  const p=settingsProps();
  render(<SettingsView {...p} onAbandonPendingDelivery={resend} syncStatus={{running:false,lastSummary:'',lastOutcome:'SUCCESS',lastAtMs:0,stuck:{sinceMs:7200000,puts:3,backlog:2,backlogTrusted:true}}}/>);
  fireEvent.click(screen.getByRole('button',{name:'重新发送'}));
  const dialog=await screen.findByRole('alertdialog',{name:'重新发送这批改动？'});
  expect(native).not.toHaveBeenCalled();expect(resend).not.toHaveBeenCalled();
  fireEvent.click(dialog.querySelector('button')!);expect(resend).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'重新发送'}));
  const buttons=screen.getByRole('alertdialog').querySelectorAll('button');
  expect(buttons[1].textContent).toBe('重新发送');fireEvent.click(buttons[1]);expect(resend).toHaveBeenCalledTimes(1);
});
