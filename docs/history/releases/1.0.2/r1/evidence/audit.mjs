import {readFileSync,readdirSync,writeFileSync,copyFileSync,statSync} from 'node:fs'
import {join,relative} from 'node:path'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
const root='D:/CCSwitch/claude/site-windows-todo-dni'
const runner=join(process.cwd(),'runner')
const out=join(root,'docs/history/releases/1.0.2/r1/evidence')
const decode=file=>{const b=readFileSync(file);return (b[0]===255&&b[1]===254?b.subarray(2).toString('utf16le'):b.toString('utf8')).replace(/\x1b\[[\d;]*m/g,'')}
const hash=file=>createHash('sha256').update(readFileSync(file)).digest('hex')
const coreCount=name=>{const s=decode(name);const tests=Number(s.match(/ℹ tests (\d+)/)?.[1]);const pass=Number(s.match(/ℹ pass (\d+)/)?.[1]);const fail=Number(s.match(/ℹ fail (\d+)/)?.[1]);return {tests,pass,fail}}
const appCount=name=>{const s=decode(name);return {pass:Number(s.match(/Tests\s+(\d+) passed/)?.[1]),fail:Number(s.match(/Tests.*?(\d+) failed/)?.[1]??0)}}
const repeats=[]
for(let round=1;round<=30;round++){
  const core=coreCount(`repeat-core-${round}.log`),app=appCount(`repeat-app-${round}.log`)
  assert.deepEqual(core,{tests:7,pass:7,fail:0});assert.deepEqual(app,{pass:14,fail:0})
  repeats.push({round,core,app})
}
const builds=['build-1.log','build-2.log'].map(name=>{
  const core=coreCount(name),app=appCount(name);assert.deepEqual(core,{tests:916,pass:916,fail:0});assert.deepEqual(app,{pass:725,fail:0});assert.match(decode(name),/built in \d+/)
  return {name,core,app}
})
const lintText=decode('lint.log');const lint={warnings: [...lintText.matchAll(/: warning /g)].length,errors:[...lintText.matchAll(/: error /g)].length}
assert.deepEqual(lint,{warnings:65,errors:0})
const artifacts=['gongcheng-jilu-1.0.2-x64-setup.exe','gongcheng-jilu-1.0.2-x64-portable.zip'].map(name=>({name,bytes:statSync(join(root,'release/1.0.2',name)).size,sha256:hash(join(root,'release/1.0.2',name))}))
const sums=readFileSync(join(root,'release/1.0.2/SHA256SUMS.txt'),'utf8')
for(const a of artifacts)assert.ok(sums.includes(`${a.sha256}  ${a.name}`))
const files=dir=>readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?files(join(dir,e.name)):[join(dir,e.name)])
const compared=[]
for(const folder of ['app/src','app/test','core/src','core/test','core/schema','core/import','core/migrate','main','build'])for(const file of files(join(root,folder))){const path=relative(root,file);assert.equal(hash(file),hash(join(runner,path)),`runner copy differs: ${path}`);compared.push(path)}
for(const file of ['package.json','package-lock.json','vitest.config.ts','vite.config.ts','tsconfig.json','CHANGELOG.md','electron-builder.yml'])assert.equal(hash(join(root,file)),hash(join(runner,file)),file)
const old='D:/CCSwitch/claude/agent-tmp/dni-final/runner'
const delta=[]
for(const folder of ['app/src','app/test','core/src','core/test','main','build','core/schema'])for(const file of files(join(root,folder))){const path=relative(root,file);let prior;try{prior=hash(join(old,path))}catch{prior=null};if(prior!==hash(file))delta.push({path,prior,sha256:hash(file)})}
assert.equal(delta.length,9,'r1 changes must be 7 source and 2 new test files')
const before=JSON.parse(readFileSync(join(out,'before-ui-observations.json'),'utf8'))
const after=JSON.parse(readFileSync(join(out,'after-ui-observations.json'),'utf8'))
assert.equal(before.length,2);assert.equal(after.length,4)
for(const b of before)assert.equal(b.tempDaily.rows.length,0)
for(const a of after){assert.equal(a.tempDaily.rows.length,3);assert.deepEqual(a.tempDaily.labels,[]);assert.equal(a.savedDaily.rows.length,3);assert.deepEqual(a.savedBefore,a.savedAfter);assert.equal(a.mixed.rows.length,2)}
const startup=JSON.parse(readFileSync(join(out,'runtime-startup-check.json'),'utf8'));assert.ok(startup.ok);assert.ok(startup.checks.every(c=>c.ok));assert.equal(startup.env.packaged,'true')
const exceptions=JSON.parse(readFileSync(join(out,'after-runtime-exceptions.json'),'utf8'));assert.deepEqual(exceptions,[])
const logs=readdirSync(process.cwd()).filter(name=>/\.log$/.test(name));for(const name of logs)copyFileSync(name,join(out,name))
for(const name of ['live.mjs','ui-cases.mjs','seed.mjs','version-check.mjs','interactions.mjs','audit.mjs'])copyFileSync(name,join(out,name))
const summary={version:'1.0.2',newR1Tests:9,repeatRounds:30,r1Executions:270,totalRepeatExecutions:630,repeats,builds,release:{core:coreCount('release.log'),app:appCount('release.log')},lint,artifacts,sourceCompared:compared.length,sourceRunnerMatch:true,r1Delta:delta,uiCases:{before:before.length,after:after.length,allPreservedSavedFilters:true,runtimeExceptions:exceptions.length},startupChecks:startup.checks.length,acceptanceReportSha256:hash(join(root,'docs/history/releases/1.0.2/日常不出现问题类型-终验.md'))}
writeFileSync(join(out,'validation-summary.json'),JSON.stringify(summary,null,2))
writeFileSync(join(out,'artifacts.json'),JSON.stringify(artifacts,null,2))
const screenshots=files(join(root,'docs/history/releases/1.0.2/r1/screenshots')).map(file=>({name:relative(join(root,'docs/history/releases/1.0.2/r1'),file),bytes:statSync(file).size,sha256:hash(file)}))
writeFileSync(join(out,'screenshots.json'),JSON.stringify(screenshots,null,2))
console.log(JSON.stringify({builds,lint,rounds:repeats.length,artifacts,sourceCompared:compared.length,r1Delta:delta.map(d=>d.path),startupChecks:startup.checks.length,screenshots:screenshots.length},null,2))
