import {writeFileSync} from 'node:fs'
import {connect} from './live.mjs'
const [port,phase]=process.argv.slice(2)
const app=await connect('index.html',Number(port))
const evidence='D:/CCSwitch/claude/site-windows-todo-dni/docs/history/releases/1.0.2/r1/evidence'
try {
  const boot=await app.evaluate("window.api.request('app.startupStatus')")
  const expected=`D:\\CCSwitch\\claude\\agent-tmp\\dni\\r1\\${phase}-20261001\\data.db`
  if(!boot.ok||boot.value.dbPath!==expected)throw new Error(JSON.stringify(boot))
  writeFileSync(`${evidence}/${phase}-dbPath.json`,JSON.stringify(boot,null,2))
  console.log(JSON.stringify(boot))
  const seed=await app.evaluate(`window.api.request('items.createDrafts',{batchId:'dni-r1-synthetic-fixture',drafts:[
    {type:'WORK_TASK',text:'合成：修理家里漏水',domain:'daily',planDate:'2026-10-01'},
    {type:'WORK_TASK',text:'合成：买菜',domain:'daily',planDate:'2026-10-02'},
    {type:'WORK_NOTE',text:'合成：家庭维修记录',domain:'daily',businessDate:'2026-10-01'},
    {type:'SITE_ISSUE',text:'合成：外架安全网破损',domain:'work',category:'安全',planDate:'2026-10-01'}
  ]},'dni-r1-seed')`)
  if(!seed.ok)throw new Error(JSON.stringify(seed))
  writeFileSync(`${evidence}/${phase}-seed.json`,JSON.stringify(seed,null,2))
  console.log(JSON.stringify({seeded:seed.value.items.length}))
}finally{app.close()}
