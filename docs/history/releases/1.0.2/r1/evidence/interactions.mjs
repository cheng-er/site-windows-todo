import {connect} from './live.mjs'
import {writeFileSync} from 'node:fs'
const app=await connect('index.html',9374)
const base='D:/CCSwitch/claude/site-windows-todo-dni/docs/history/releases/1.0.2/r1'
const results=[]
const button=(sel,label)=>`[...document.querySelectorAll(${JSON.stringify(sel)})].find(b=>b.textContent.trim()===${JSON.stringify(label)})`
const click=async expr=>{const p=await app.evaluate(`(()=>{const r=(${expr}).getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);await app.send('Input.dispatchMouseEvent',{type:'mouseMoved',...p});await app.send('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:1,...p});await app.send('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,...p})}
const settled=()=>app.waitFor("!document.getAnimations().some(a=>a.playState==='running')")
const labels=()=>app.evaluate("[...document.querySelectorAll('.frow .fb.on')].map(e=>e.textContent)")
try{
  await app.send('Runtime.enable')
  for(const theme of ['light','dark']){
    await app.evaluate(`window.api.request('app.setUiState',${JSON.stringify({theme,domain:'work',page:'all',view:'all'})})`)
    await app.send('Page.reload');await app.waitFor("!!document.querySelector('.listpane [data-item-id]')")
    await app.evaluate('window.resizeTo(1440,900)');await settled()
    await click(button('.frow button','筛选'));await app.waitFor("!!document.querySelector('.filter-pop')")
    await click(button('.filter-pop button','问题'));await app.key('Escape','Escape',27)
    await click(button('[aria-label=归属] button','日常'));await settled()
    await click(button('.frow button','筛选'));await app.waitFor("!!document.querySelector('.filter-pop')")
    if(await app.evaluate("document.querySelector('.filter-pop').innerText.includes('问题')"))throw new Error('Unexpected issue option')
    for(let n=0;n<30;n++){
      await app.key('Tab','Tab',9)
      if(await app.evaluate("document.activeElement?.textContent==='未处理'"))break
    }
    const focus=await app.evaluate("(()=>{const e=document.activeElement,r=e.getBoundingClientRect(),s=getComputedStyle(e);return {text:e.textContent,visible:e.matches(':focus-visible'),outline:s.outlineStyle,width:s.outlineWidth,rect:{x:r.x,y:r.y,width:r.width,height:r.height},innerWidth,innerHeight}})()")
    if(focus.text!=='未处理'||!focus.visible||focus.outline==='none'||focus.width==='0px'||focus.rect.x<0||focus.rect.y<0||focus.rect.x+focus.rect.width>focus.innerWidth||focus.rect.y+focus.rect.height>focus.innerHeight)throw new Error(JSON.stringify(focus))
    await settled();await app.screenshot(`${base}/screenshots/after-${theme}-1440x900-filter-keyboard.png`)
    await app.key(' ','Space',32)
    await app.waitFor(`${button('.filter-pop button','未处理')}.getAttribute('aria-pressed')==='true'`)
    await app.key('Escape','Escape',27);await settled()
    const dailyLabels=await labels();if(JSON.stringify(dailyLabels)!==JSON.stringify(['未处理']))throw new Error(JSON.stringify(dailyLabels))
    await click(button('[aria-label=归属] button','工程'));await settled()
    const workLabels=await labels();if(JSON.stringify(workLabels)!==JSON.stringify(['问题','未处理']))throw new Error(JSON.stringify(workLabels))
    results.push({theme,focus,dailyLabels,workLabels})
  }
  if(app.exceptions.length)throw new Error(JSON.stringify(app.exceptions))
  writeFileSync(`${base}/evidence/keyboard-interactions.json`,JSON.stringify({results,exceptions:app.exceptions},null,2))
  console.log(JSON.stringify(results))
}finally{app.close()}
