import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {expect,test} from 'vitest'
import * as control from '../../build/capture-p2e-control.mjs'
const c=control as any
const focus={stage:'input-focus',windowId:1,selectionStart:9,selectionEnd:9,valueLength:9,activeElementIsInput:true}
test('E-r11-R10RI1 驱动只用完整DOM记录判末尾，UIA假阴性作为参考',()=>{
 expect(typeof c.shotFocusVerdict).toBe('function')
 expect(c.shotFocusVerdict(true,focus,{caretAtEnd:false})).toBe('通过')
 for(const patch of [{selectionStart:undefined},{selectionStart:8},{selectionEnd:8},{valueLength:10},{activeElementIsInput:false},{valueLength:-1},{selectionStart:'9'}])expect(c.shotFocusVerdict(true,{...focus,...patch},{caretAtEnd:true})).toBe('不通过')
 expect(c.shotFocusVerdict(true,null,{caretAtEnd:true})).toBe('需判读')
 expect(c.shotFocusVerdict(false,focus)).toBe('不通过')
})
test('E-r11-R10RI2 读回步骤没有Enter，核对自动规则草稿后Esc不保存并核对原话',()=>{
 expect(typeof c.readbackSteps).toBe('function')
 const steps=c.readbackSteps()
 expect(steps).toEqual([{op:'uia',check:'rule-draft'},{op:'key',key:'ESC'},{op:'uia',check:'original-retained'}])
 expect(steps.some((s:any)=>s.key==='ENTER')).toBe(false)
 const source=readFileSync(join(__dirname,'../../build/capture-p2e-drive.mjs'),'utf8')
 expect(source).toContain('for(const action of readbackSteps())')
 expect(source).not.toContain("key: 'ENTER'")
 expect(source).toContain('readIsolatedItemCount(plan)')
 expect(source).toContain('itemCountVerdict(R.seed.itemCount')
 expect(source.indexOf('readIsolatedItemCount(plan)')).toBeLessThan(source.indexOf('cleanupDriveIsolation({watchdog:'))
})
test('E-r11-R10RI2 草稿必须有标题和保存控件、原话精确换行追加且没有AI文本请求',()=>{
 expect(typeof c.ruleDraftVerdict).toBe('function')
 const uia={found:true,draftTitleCount:3,draftSaveCount:1,value:'预置\n读回1\n读回2',readOnly:false}
 expect(c.ruleDraftVerdict({uia,seedText:'预置',ocrText:'读回1\n读回2',textRequests:[]})).toBe(true)
 for(const patch of [{draftTitleCount:0},{draftSaveCount:0},{found:false},{value:'读回1\n读回2'},{value:'预置读回1\n读回2'}])expect(c.ruleDraftVerdict({uia:{...uia,...patch},seedText:'预置',ocrText:'读回1\n读回2',textRequests:[]})).toBe(false)
 expect(c.ruleDraftVerdict({uia,seedText:'预置',ocrText:'读回1\n读回2',textRequests:[{}]})).toBe(false)
})
test('E-r11-R10RI2 事项数必须与seed相等，新增、缺失或无统计都失败',()=>{
 expect(typeof c.itemCountVerdict).toBe('function')
 expect(c.itemCountVerdict(0,0)).toBe(true);expect(c.itemCountVerdict(2,2)).toBe(true)
 for(const value of [undefined,null,1,-1,'0'])expect(c.itemCountVerdict(0,value)).toBe(false)
})
test('E-r12-R11RI1 发往本机假服务的文字请求不挡住草稿，发往别处不通过',()=>{
 const seed=readFileSync(join(__dirname,'../../build/capture-p2e-seed.mjs'),'utf8')
 expect(seed).toContain('baseUrl: `http://127.0.0.1:${port}`')
 const serviceUrl='http://127.0.0.1:2224'
 const uia={found:true,draftTitleCount:3,draftSaveCount:1,value:'预置\n读回1\n读回2',readOnly:false}
 const hit={url:`${serviceUrl}/chat/completions`}
 expect(c.ruleDraftVerdict({uia,seedText:'预置',ocrText:'读回1\n读回2',textRequests:[hit,{...hit,lines:3}],serviceUrl})).toBe(true)
 expect(c.ruleDraftVerdict({uia,seedText:'预置',ocrText:'读回1\n读回2',textRequests:[hit,{url:'https://api.openai.com/v1/chat/completions'}],serviceUrl})).toBe(false)
 expect(c.ruleDraftVerdict({uia,seedText:'预置',ocrText:'读回1\n读回2',textRequests:[{url:'https://api.openai.com/v1/chat/completions'}],serviceUrl:'https://api.openai.com'})).toBe(false)
 for(const patch of [{draftTitleCount:0},{draftSaveCount:0},{draftSaveCount:2},{found:false},{value:'读回1\n读回2'},{value:'预置读回1\n读回2'},{readOnly:true}])expect(c.ruleDraftVerdict({uia:{...uia,...patch},seedText:'预置',ocrText:'读回1\n读回2',textRequests:[hit,hit],serviceUrl})).toBe(false)
 const drive=readFileSync(join(__dirname,'../../build/capture-p2e-drive.mjs'),'utf8')
 expect(drive).toContain('serviceUrl:R.seed.urls[0]')
})
test('E-r12-R11RI1 不保存退出后原话保留不看文字请求条数',()=>{
 const drive=readFileSync(join(__dirname,'../../build/capture-p2e-drive.mjs'),'utf8')
 expect(drive).not.toContain('R.text.length')
 expect(drive).toContain('originalRetainedVerdict(')
 expect(drive).toContain('itemCountVerdict(R.seed.itemCount')
 const expected='预置原话\n读回文字'
 const uia={found:true,value:expected,shotCenter:[8,9]}
 expect(c.originalRetainedVerdict({uia,expectedText:expected,textRequests:[{url:'http://127.0.0.1:2224/a'},{url:'http://127.0.0.1:2224/b'}]})).toBe(true)
 expect(c.originalRetainedVerdict({uia:{...uia,shotCenter:null},expectedText:expected,textRequests:[]})).toBe(false)
 expect(c.originalRetainedVerdict({uia:{...uia,shotCenter:[]},expectedText:expected,textRequests:[]})).toBe(false)
 expect(c.originalRetainedVerdict({uia:{...uia,value:'预置原话读回文字'},expectedText:expected,textRequests:[]})).toBe(false)
 expect(c.originalRetainedVerdict({uia:{...uia,found:false},expectedText:expected,textRequests:[]})).toBe(false)
})
test('E-r12-R11RN1 异常处理只追加error，已有domFocus和uia仍在',()=>{
 const drive=readFileSync(join(__dirname,'../../build/capture-p2e-drive.mjs'),'utf8')
 expect(drive).toContain('applyGuardError(R.items,key,e)')
 expect(drive).not.toContain("item(key, R.items[key]?.verdict ?? '未测', { error: e.message })")
 const domFocus={selectionStart:25,selectionEnd:25,valueLength:25,activeElementIsInput:true}
 const uia={found:true,value:'预置\nOCR读回第一行\nOCR读回第二行'}
 const items={'完整框选读回':{verdict:'通过',domFocus,uia,ocr:{width:600,height:300},stages:['end']}}
 c.applyGuardError(items,'完整框选读回',Error('自动草稿核对失败'))
 expect(items['完整框选读回']).toEqual({verdict:'通过',domFocus,uia,ocr:{width:600,height:300},stages:['end'],error:'自动草稿核对失败'})
})
