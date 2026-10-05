/** 集中实机驱动的纯控制逻辑；导入不启动进程、不读取屏幕。 */
export function shotFocusVerdict(okOther,evidence) {
  if(!okOther)return '不通过'
  if(!evidence)return '需判读'
  const {selectionStart,selectionEnd,valueLength,activeElementIsInput}=evidence
  return [selectionStart,selectionEnd,valueLength].every(n=>Number.isSafeInteger(n)&&n>=0)
    &&selectionStart===selectionEnd&&selectionEnd===valueLength&&activeElementIsInput===true?'通过':'不通过'
}

export function readbackSteps() {
  return [{op:'uia',check:'rule-draft'},{op:'key',key:'ESC'},{op:'uia',check:'original-retained'}]
}

export function ruleDraftVerdict({uia,seedText,ocrText,textRequests,serviceUrl}) {
  return uia?.found===true&&Number.isSafeInteger(uia.draftTitleCount)&&uia.draftTitleCount>0
    &&uia.draftSaveCount===1&&uia.value===`${seedText}\n${ocrText}`&&uia.readOnly===false
    &&textRequestsOnLoopback(textRequests,serviceUrl)
}

/** 文字请求可以非空。每一条都必须打到本轮配置的 http://127.0.0.1 端口，发往别处不通过。 */
function textRequestsOnLoopback(textRequests,serviceUrl) {
  if(!Array.isArray(textRequests))return false
  return textRequests.every(row=>sameConfiguredLoopback(row?.url,serviceUrl))
}

function sameConfiguredLoopback(requestUrl,serviceUrl) {
  let expected,actual
  try{expected=new URL(serviceUrl);actual=new URL(requestUrl)}catch{return false}
  return expected.protocol==='http:'&&expected.hostname==='127.0.0.1'&&expected.port!==''
    &&actual.protocol==='http:'&&actual.hostname==='127.0.0.1'&&actual.port===expected.port
}

/** 原话保留只看精确原文和截图按钮。不看文字请求条数；有没有保存仍由收尾事项数证明。 */
export function originalRetainedVerdict({uia,expectedText}) {
  const shot=uia?.shotCenter
  const shotReady=shot!=null&&shot!==''&&!(Array.isArray(shot)&&shot.length===0)
  return uia?.found===true&&uia.value===expectedText&&shotReady
}

/** 同名项已有记录时只补 error，原字段全部保留。 */
export function applyGuardError(items,key,error) {
  const message=error instanceof Error?error.message:String(error)
  const existing=items[key]
  if(existing)items[key]={...existing,error:message}
  else items[key]={verdict:'未测',error:message}
  return items[key]
}

export function itemCountVerdict(seedCount,finalCount) {
  return Number.isSafeInteger(seedCount)&&seedCount>=0&&Number.isSafeInteger(finalCount)&&finalCount===seedCount
}

/** PowerShell管道的ConvertTo-Json可能返回单对象、数组或null/空。 */
export function powerShellRows(value) {
  if(value==null)return []
  if(Array.isArray(value))return value
  if(typeof value==='object')return [value]
  throw Error('PowerShell进程JSON形状不对')
}

export function parsePowerShellRows(text) {
  const raw=text.replace(/^\uFEFF/,'').trim()
  return powerShellRows(raw?JSON.parse(raw):null)
}

export function processSnapshotPids(snapshots) {
  return snapshots.flatMap(snapshot=>{
    if(snapshot.parseError||snapshot.error||snapshot.code!=null&&snapshot.code!==0)throw Error('进程快照查询失败')
    return powerShellRows(snapshot.rows).map(p=>p.ProcessId)
  })
}

export async function checkGridBeforeSelection(check,stop) {
  let row
  try{row=await check()}catch(error){stop('网格隐私核对失败');throw error}
  const values=[row?.different,row?.checked,row?.total,row?.occluded,row?.productPixels,row?.productSamples]
  if(!values.every(Number.isFinite)||row.total<=0||row.checked<row.total*0.5||row.checked>row.total
    ||row.different!==0||row.taskbarPointIsGrid!==true||row.occluded!==0
    ||row.productPixels<0||row.productSamples<0||row.productPixels>0&&row.productSamples===0){
    stop('网格隐私核对失败');throw Error('网格隐私核对失败')
  }
  return row
}

export function createHelperRequests(send) {
  const pending=new Map();let serial=0,stopped=null
  const clean=id=>{const entry=pending.get(id);if(entry){clearTimeout(entry.timer);pending.delete(id)}return entry}
  return {
    get pendingCount(){return pending.size},
    ask:(cmd,ms=15000)=>new Promise((resolve,reject)=>{
      if(stopped){reject(stopped);return}
      const id=++serial,timer=setTimeout(()=>{clean(id);reject(Error(`助手超时 ${cmd.op}`))},ms)
      pending.set(id,{resolve,reject,timer})
      try{send({...cmd,id})}catch(error){clean(id);reject(error)}
    }),
    reply:row=>clean(row.id)?.resolve(row),
    cancel:error=>{stopped=error;for(const id of pending.keys())clean(id)?.reject(error)},
  }
}

/** 放在独立看门狗进程里使用，截止不依赖主驱动或UIA助手是否响应。 */
export function createDriveDeadline(killTree,onExpire,delay=170000) {
  const pids=new Set();let expired=false
  const kill=pid=>{try{killTree(pid)}catch{/* 其余进程树仍必须尝试结束 */}}
  const expire=()=>{
    if(expired)return
    expired=true;clearTimeout(timer)
    try{onExpire()}finally{for(const pid of pids)kill(pid);pids.clear()}
  }
  const timer=setTimeout(expire,delay)
  return {
    register:pid=>{if(!Number.isInteger(pid)||pid<=0)throw Error('进程ID不对');if(expired)kill(pid);else {pids.delete(pid);pids.add(pid)}},
    expire,
    dispose:()=>{clearTimeout(timer);pids.clear()},
  }
}

/** 看门狗的协议和计时均在独立进程内；可用假进程验证，不执行桌面操作。 */
export function createWatchdogControl(parent,killTree,notify) {
  let disarmed=false
  const deadline=createDriveDeadline(killTree,()=>notify({event:'expired'}))
  deadline.register(parent)
  return {
    line:line=>{
      let row;try{row=JSON.parse(line)}catch{return}
      if(row.op==='register'&&Number.isInteger(row.pid)&&row.pid>0){deadline.register(row.pid);deadline.register(parent)}
      if(row.op==='disarm'){disarmed=true;deadline.dispose()}
    },
    disconnected:()=>{if(!disarmed)deadline.expire()},
    get disarmed(){return disarmed},
  }
}

/** 只有本轮其他进程已退出，才解除看门狗；确认其退出后再删隔离目录。 */
export async function cleanupDriveIsolation({watchdog,canRemove,remove,exists,sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))}) {
  const result={watchdogExited:!watchdog||watchdog.exitCode!==null||watchdog.signalCode!=null,isolatedDirRemoved:!exists(),removeAttempts:0,removeErrors:[]}
  if(!canRemove){result.cleanupBlocked='产品或助手尚未退出';return result}
  if(!result.watchdogExited){
    try{
      await new Promise((resolve,reject)=>{
        const clean=()=>{clearTimeout(timer);watchdog.off('exit',exit);watchdog.off('error',fail);watchdog.stdin.off('error',fail)}
        const exit=()=>{clean();resolve()}
        const fail=error=>{clean();reject(error)}
        const timer=setTimeout(()=>fail(Error('看门狗5秒内未退出')),5000)
        watchdog.once('exit',exit);watchdog.once('error',fail);watchdog.stdin.once('error',fail)
        try{
          if(!watchdog.stdin.writable)throw Error('看门狗通道不可用，未确认退出')
          watchdog.stdin.end('{"op":"disarm"}\n')
        }catch(error){fail(error)}
      })
      result.watchdogExited=true
    }catch(error){result.watchdogError=error instanceof Error?error.message:String(error);return result}
  }
  for(let attempt=0;attempt<5&&exists();attempt++){
    result.removeAttempts++
    try{remove();if(exists())throw Error('删除后隔离目录仍在')}
    catch(error){result.removeErrors.push(error instanceof Error?error.message:String(error))}
    if(exists()&&attempt<4)await sleep(1000)
  }
  result.isolatedDirRemoved=!exists()
  if(!result.isolatedDirRemoved)result.isolatedDirError=result.removeErrors.at(-1)
  return result
}

/** 只核对已确认的框选HWND；其他产品窗口和输入法窗口分别留证据。 */
export function inspectDriveWindows(windows,{appPid,screens,selectorHandles,allowedRoles=['capture']}) {
  const imeWindows=windows.filter(w=>w.className==='SoPY_Status')
  const product=windows.filter(w=>w.pid===appPid&&w.className!=='SoPY_Status')
  const selectors=product.filter(w=>w.productRole==='selector'&&selectorHandles.includes(w.handle))
  const otherProductWindows=product.filter(w=>!selectors.includes(w))
  const unexpected=otherProductWindows.filter(w=>!allowedRoles.includes(w.productRole))
  const sameRect=(a,b)=>Array.isArray(a)&&a.length===4&&a.every(Number.isFinite)&&[a[0]-b[0],a[1]-b[1],a[0]+a[2]-b[0]-b[2],a[1]+a[3]-b[1]-b[3]].every(n=>Math.abs(n)<=1)
  const full=selectorHandles.length>0&&selectors.length===selectorHandles.length&&selectors.every(w=>screens.some(s=>sameRect(w.rect,s)))
  return {full,selectors,otherProductWindows,imeWindows,unexpected,preflightOk:unexpected.length===0}
}

/** PID不能代表输入目标；只允许该阶段的角色及登记过的框选HWND。 */
export function driveInputTarget(window,{appPid,role,selectorHandles}) {
  if(!window||window.pid!==appPid||window.productRole!==role||!Number.isSafeInteger(window.handle)||window.handle<=0||!['capture','selector'].includes(role)||(role==='selector'&&!selectorHandles.includes(window.handle)))throw Error('输入目标不是已确认的'+role+'窗口')
  return window.handle
}

export function checkedDriveInput(op,snapshot,options) {
  const target=driveInputTarget(op==='key'?snapshot.foreground:snapshot.target,options)
  if(op==='drag'&&driveInputTarget(snapshot.foreground,options)!==target)throw Error('拖选输入目标与前台窗口不一致')
  return target
}
