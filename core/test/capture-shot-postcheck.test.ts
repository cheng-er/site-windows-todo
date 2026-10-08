import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {runInNewContext} from 'node:vm'
import {pathToFileURL} from 'node:url'
import * as control from '../../build/capture-p2e-control.mjs'
const c=control as any
const template=path.resolve(import.meta.dirname,'fixtures/p2e-r7')
const sha=createHash('sha256').update('fixture').digest('hex')
test('E-r11-R10RI3 两份模板共享模块导入在Windows Node中有效，仅导入纯控制模块',async()=>{
 for(const name of ['postcheck-r7.mjs','supervise-once-r7.mjs']){
  const source=readFileSync(path.join(template,name),'utf8')
  const specifier=source.match(/import \{[^}]*parsePowerShellRows[^}]*\} from '([^']+)'/)?.[1]
  assert.ok(specifier)
  const module=await import(new URL(specifier, pathToFileURL(path.join(template,name))).href)
  assert.deepEqual(module.parsePowerShellRows('{"ProcessId":1}'),[{ProcessId:1}])
 }
})
// 执行实际postcheck脚本；文件和PowerShell边界均为内存fixture，不启动进程或读取实机。
function postcheck(rows:unknown,residue:unknown,finalCount=0){
 const output=new Map<string,string>(),process={argv:['node','postcheck','D:/fixture/outer'],exitCode:0}
 const fixtures:Record<string,unknown>={
  'outer-timing-r7.json':{newEvidence:['evidence-1'],processSnapshots:[{rows}],launcherPid:40,elapsedToClearMs:1000},
  'results.json':{helper:{pid:39},plan:{dir:'D:/fixture/iso-1'},windowChecks:[],seed:{itemCount:0},cleanup:{helperExited:true,watchdogExited:true,isolatedDirRemoved:true,itemCount:{seed:0,final:finalCount,unchanged:finalCount===0}}},
  'outer-before.json':{windows:[]},'outer-after.json':{windows:[],productCount:0,helperCount:0,nodeCount:0},
  'verify-build-r7.json':{exe:{sha256:sha},asarSha256:sha},
 }
 const fs={readFileSync:(p:string)=>fixtures[path.basename(p)]?JSON.stringify(fixtures[path.basename(p)]):Buffer.from('fixture'),readdirSync:()=>[],existsSync:()=>false,writeFileSync:(p:string,v:string)=>output.set(path.basename(p),v)}
 const source=readFileSync(path.join(template,'postcheck-r7.mjs'),'utf8').replace(/^import .*\r?\n/gm,'')
 runInNewContext(source,{fs,path,createHash,execFileSync:()=>residue===undefined?'':JSON.stringify(residue),process,console:{log:()=>{}},...control})
 return {result:JSON.parse(output.get('postcheck-r7.json')!),exitCode:process.exitCode}
}
for(const [name,rows,ids] of [['单个对象',{ProcessId:41},[41]],['数组',[{ProcessId:41},{ProcessId:42}],[41,42]],['空',null,[]]] as const)test(`E-r11-R10RI3 postcheck快照${name}不崩且结论正确`,()=>{
 const clear=postcheck(rows,null);assert.equal(clear.exitCode,0);assert.equal(clear.result.pass,true)
 assert.deepEqual(clear.result.pidsChecked,[39,...ids,40]);assert.deepEqual(clear.result.processes,[])
 const left=postcheck(rows,{ProcessId:41,Name:'node.exe'});assert.equal(left.exitCode,1);assert.equal(left.result.pass,false);assert.equal(left.result.processes.length,1)
 const array=postcheck(rows,[{ProcessId:41}]);assert.equal(array.result.pass,false)
 const empty=postcheck(rows,undefined);assert.equal(empty.result.pass,true)
})
test('E-r11-R10RI2 postcheck事项数增加不能判收尾通过',()=>{
 const result=postcheck([],[],1)
 assert.equal(result.result.pass,false);assert.equal(result.exitCode,1)
})
test('E-r11-R10RI3 supervisor和postcheck统一规范化，空输出、BOM、数组和对象，坏JSON不可当清场',()=>{
 assert.equal(typeof c.parsePowerShellRows,'function')
 for(const raw of ['', '  ', 'null', '[]'])assert.deepEqual(c.parsePowerShellRows(raw),[])
 for(const raw of ['{"ProcessId":41}', '[{"ProcessId":41}]', '\uFEFF{"ProcessId":41}'])assert.deepEqual(c.parsePowerShellRows(raw),[{ProcessId:41}])
 assert.throws(()=>c.parsePowerShellRows('{'))
 assert.throws(()=>c.processSnapshotPids([{rows:[],parseError:'坏JSON'}]))
 assert.throws(()=>c.processSnapshotPids([{rows:[],error:'查询进程启动失败',code:null}]))
 const source=readFileSync(path.join(template,'supervise-once-r7.mjs'),'utf8')
 assert.ok(source.includes('parsePowerShellRows(o.stdout)'));assert.ok(source.includes('[Console]::OutputEncoding'))
})
