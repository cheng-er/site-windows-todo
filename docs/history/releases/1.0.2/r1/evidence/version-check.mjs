import {connect} from './live.mjs'
import {writeFileSync} from 'node:fs'
const app=await connect('index.html',9374)
const base='D:/CCSwitch/claude/site-windows-todo-dni/docs/history/releases/1.0.2/r1'
try {
  await app.evaluate("document.querySelector('[aria-label=页面] [title=设置]').click()")
  await app.waitFor("!!document.querySelector('#set-status')")
  await app.evaluate("document.querySelector('#set-status summary').click()")
  await app.waitFor("document.body.innerText.includes('1.0.2')")
  await app.evaluate("document.querySelector('#set-status').scrollIntoView()")
  const version=await app.evaluate('document.body.innerText')
  const db=await app.evaluate("window.api.request('app.startupStatus',{})")
  if(!db.ok||db.value.dbPath!=='D:\\CCSwitch\\claude\\agent-tmp\\dni\\r1\\runtime-20261001\\data.db')throw new Error(JSON.stringify(db))
  writeFileSync(`${base}/evidence/portable-version.json`,JSON.stringify({version,db},null,2))
  await app.waitFor("!document.getAnimations().some(a=>a.playState==='running')")
  await app.screenshot(`${base}/screenshots/portable-version-1.0.2.png`)
  console.log(JSON.stringify({version:'1.0.2',dbPath:db.value.dbPath}))
}finally{app.close()}
