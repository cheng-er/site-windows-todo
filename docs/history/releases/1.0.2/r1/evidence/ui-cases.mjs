import {connect} from './live.mjs'
import {writeFileSync} from 'node:fs'
const [port,stage]=process.argv.slice(2)
const app=await connect('index.html',Number(port))
const base='D:/CCSwitch/claude/site-windows-todo-dni/docs/history/releases/1.0.2/r1'
const observations=[]
await app.send('Runtime.enable')
const click=async expression=>{
  const p=await app.evaluate(`(()=>{const r=(${expression}).getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`)
  await app.send('Input.dispatchMouseEvent',{type:'mouseMoved',...p})
  await app.send('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:1,...p})
  await app.send('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,...p})
}
const button=(selector,text)=>`[...document.querySelectorAll(${JSON.stringify(selector)})].find(e=>e.textContent.trim()===${JSON.stringify(text)})`
const settled=async()=>{
  await app.waitFor("!document.getAnimations().some(a=>a.playState==='running')")
}
const data=()=>app.evaluate(`({rows:[...document.querySelectorAll('.listpane [data-item-id]')].map(e=>e.innerText),labels:[...document.querySelectorAll('.frow .fb.on')].map(e=>e.textContent),text:document.body.innerText,outerWidth,outerHeight})`)
const shot=async name=>{await settled();await app.screenshot(`${base}/screenshots/${name}.png`)}
const choose=async type=>{
  await click(button('.frow button','筛选'))
  await app.waitFor("!!document.querySelector('.filter-pop')")
  await click(button('.filter-pop button',type))
  await app.key('Escape','Escape',27)
  await app.waitFor("!document.querySelector('.filter-pop')")
}
const side=async label=>{await click(button('[aria-label=归属] button',label));await settled()}
const daily=async()=>{
  const result=await data()
  if(stage==='before'){
    if(result.rows.length!==0)throw new Error('Baseline should reproduce empty daily list')
  }else if(result.rows.length!==3||result.labels.some(l=>l.includes('问题'))||result.text.includes('问题'))throw new Error(JSON.stringify(result))
  return result
}
try {
  for(const theme of ['light','dark'])for(const [width,height] of (stage==='before'?[[1440,900]]:[[1440,900],[1024,640]])){
    const prefix=`${stage}-${theme}-${width}x${height}`
    await app.evaluate(`window.api.request('app.setUiState',${JSON.stringify({theme,domain:'work',page:'all',view:'all'})})`)
    await app.send('Page.reload')
    await app.waitFor(`document.documentElement.dataset.theme===${JSON.stringify(theme)} && !!document.querySelector('.listpane [data-item-id]')`)
    await app.evaluate(`window.resizeTo(${width},${height})`)
    await app.waitFor(`outerWidth===${width} && outerHeight===${height}`)
    await choose('问题')
    await app.waitFor("document.querySelector('.frow .fb.on')?.textContent==='问题'")
    if(stage==='after')await shot(`${prefix}-temporary-work`)
    await side('日常')
    const tempDaily=await daily()
    if(stage==='before'&&!tempDaily.labels.includes('问题'))throw new Error('Missing baseline issue label')
    await shot(`${prefix}-temporary-daily`)
    await side('工程')
    const tempBack=await data()
    if(tempBack.rows.length!==1||!tempBack.labels.includes('问题'))throw new Error('Temporary filter did not restore')
    if(stage==='after')await shot(`${prefix}-temporary-returned-work`)

    await click(button('.idx button','把当前筛选存成清单'))
    await app.waitFor("!!document.querySelector('[aria-label=清单名称]')")
    await app.send('Input.dispatchKeyEvent',{type:'keyDown',key:'a',code:'KeyA',windowsVirtualKeyCode:65,modifiers:2})
    await app.send('Input.dispatchKeyEvent',{type:'keyUp',key:'a',code:'KeyA',windowsVirtualKeyCode:65,modifiers:2})
    await app.send('Input.insertText',{text:`回归清单-${theme}-${width}`})
    await app.key('Enter','Enter',13)
    const savedName=`回归清单-${theme}-${width}`
    await app.waitFor(`!!${button('.saved-main',savedName)}`)
    await click(button('.saved-main',savedName))
    const savedBefore=await app.evaluate("window.api.request('filters.list',{})")
    if(!savedBefore.ok)throw new Error(JSON.stringify(savedBefore))
    await side('日常')
    const savedDaily=await daily()
    await shot(`${prefix}-saved-daily`)
    await side('工程')
    const savedBack=await data()
    if(savedBack.rows.length!==1)throw new Error('Saved filter did not restore')
    if(stage==='after'&&!savedBack.labels.includes('问题'))throw new Error('Saved label missing')
    const savedAfter=await app.evaluate("window.api.request('filters.list',{})")
    if(JSON.stringify(savedBefore)!==JSON.stringify(savedAfter))throw new Error('Saved filters were modified')
    if(stage==='after')await shot(`${prefix}-saved-returned-work`)
    observations.push({theme,width,height,tempDaily,tempBack,savedDaily,savedBack,savedBefore,savedAfter})

    if(stage==='after'){
      await click("document.querySelector('.idx .ni')")
      await choose('问题');await choose('待办');await side('日常')
      const mixed=await data()
      if(mixed.rows.length!==2||mixed.labels.length!==1||mixed.labels[0].includes('问题')||mixed.labels[0]!=='待办')throw new Error(JSON.stringify(mixed))
      await shot(`${prefix}-mixed-daily`)
      await click("document.querySelector('[aria-label=页面] [title=找回]')")
      await app.waitFor("!!document.querySelector('.find-filters')")
      await side('工程')
      await click(button('.find-filters .r2 button','问题'))
      await side('日常')
      const options=await app.evaluate("[...document.querySelector('.find-filters .r2').querySelectorAll('button')].map(b=>({text:b.textContent,selected:b.getAttribute('aria-pressed')}))")
      if(options.some(b=>b.text==='问题')||options.find(b=>b.text==='全部')?.selected!=='true')throw new Error(JSON.stringify(options))
      await shot(`${prefix}-find-daily`)
      await side('工程')
      if(await app.evaluate(`${button('.find-filters .r2 button','问题')}.getAttribute('aria-pressed')`)!=='true')throw new Error('Find filter did not restore')
      observations.at(-1).mixed=mixed
      observations.at(-1).findOptions=options
    }
    console.log(JSON.stringify({stage,theme,width,height,tempRows:tempDaily.rows.length,tempLabels:tempDaily.labels,savedRows:savedDaily.rows.length,savedUnchanged:true}))
  }
  if(app.exceptions.length)throw new Error(JSON.stringify(app.exceptions))
  writeFileSync(`${base}/evidence/${stage}-runtime-exceptions.json`,JSON.stringify(app.exceptions,null,2))
  writeFileSync(`${base}/evidence/${stage}-ui-observations.json`,JSON.stringify(observations,null,2))
}finally{app.close()}
