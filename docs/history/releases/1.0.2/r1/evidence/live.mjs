import { writeFileSync } from 'node:fs'
export async function connect(match, port = 9372) {
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
  const t = targets.find(t => t.url.includes(match))
  if (!t) throw new Error(`Missing target ${match}`)
  const ws = new WebSocket(t.webSocketDebuggerUrl)
  await new Promise((r,j) => { ws.onopen=r; ws.onerror=j })
  let next = 0
  const pending = new Map()
  const exceptions=[]
  ws.onmessage = e => { const v=JSON.parse(e.data); if(v.method==='Runtime.exceptionThrown')exceptions.push(v.params); if(v.id) { pending.get(v.id)?.(v); pending.delete(v.id) } }
  const send = (method,params={}) => new Promise(r => { const id=++next;pending.set(id,r);ws.send(JSON.stringify({id,method,params})) })
  const evaluate = async expression => {
    const v=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true})
    if(v.error||v.result?.exceptionDetails)throw new Error(JSON.stringify(v))
    return v.result.result.value
  }
  const waitFor = async expression => {
    for(let i=0;i<100;i++){if(await evaluate(expression))return;await new Promise(r=>setTimeout(r,50))}
    throw new Error(`Timed out: ${expression}`)
  }
  const key = async (key,code=key,virtual=13,modifiers=0) => {
    await send('Input.dispatchKeyEvent',{type:'keyDown',key,code,windowsVirtualKeyCode:virtual,modifiers})
    await send('Input.dispatchKeyEvent',{type:'keyUp',key,code,windowsVirtualKeyCode:virtual,modifiers})
  }
  const snapshot = async name => {
    const bounds=await evaluate('({x:screenX,y:screenY,width:outerWidth,height:outerHeight,scale:devicePixelRatio,text:document.body.innerText,theme:document.documentElement.dataset.theme})')
    writeFileSync(`D:/CCSwitch/claude/agent-tmp/dni/${name}.json`,JSON.stringify(bounds,null,2))
    return bounds
  }
  const screenshot = async path => {
    const r=await send('Page.captureScreenshot',{format:'png'})
    if(!r.result?.data)throw new Error(JSON.stringify(r))
    writeFileSync(path,Buffer.from(r.result.data,'base64'))
  }
  return {send,evaluate,waitFor,key,snapshot,screenshot,exceptions,close:()=>ws.close()}
}
