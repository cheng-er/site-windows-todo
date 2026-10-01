import {readFileSync,writeFileSync,copyFileSync,existsSync} from 'node:fs'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
const repo='D:/CCSwitch/claude/site-windows-todo-dni'
const dir=`${repo}/docs/history/releases/1.0.2`
const evidence=`${dir}/r1/evidence`
const summary=JSON.parse(readFileSync(`${evidence}/validation-summary.json`,'utf8'))
const hash=file=>createHash('sha256').update(readFileSync(file)).digest('hex')
const decode=file=>{const b=readFileSync(file);return b[0]===255&&b[1]===254?b.subarray(2).toString('utf16le'):b.toString('utf8')}
const docs=decode(`${evidence}/docs-check.log`)
assert.match(docs,/断链: 0/)
const docsStats=docs.match(/Markdown: (\d+); 本地链接: (\d+); 外部\/绝对路径\/页内链接: (\d+); 断链: (\d+)/)
summary.docsCheck={markdown:Number(docsStats[1]),localLinks:Number(docsStats[2]),external:Number(docsStats[3]),broken:Number(docsStats[4]),exitCode:0}
summary.cleanup=JSON.parse(readFileSync(`${evidence}/cleanup-status.json`,'utf8'))
assert.equal(hash(`${dir}/日常不出现问题类型-终验.md`),summary.acceptanceReportSha256)
const original=readFileSync('D:/CCSwitch/claude/agent-tmp/dni-final/runner/docs/history/releases/1.0.2/日常不出现问题类型-交付说明.md','utf8')
const final=readFileSync(`${dir}/日常不出现问题类型-交付说明.md`,'utf8')
assert.ok(final.startsWith(original),'Original delivery content must remain unchanged')
assert.equal(final.match(/^## 返工 r1$/gm).length,1)
assert.equal(JSON.parse(readFileSync(`${repo}/package.json`,'utf8')).version,'1.0.2')
assert.equal(JSON.parse(readFileSync(`${repo}/package-lock.json`,'utf8')).version,'1.0.2')
assert.match(readFileSync(`${repo}/CHANGELOG.md`,'utf8'),/## \[1\.0\.2\] - 2026-10-01[\s\S]*日常一边不再出现问题类型（随手记与主窗口）/)
for(const a of summary.artifacts)assert.equal(hash(`${repo}/release/1.0.2/${a.name}`),a.sha256)
for(const shot of JSON.parse(readFileSync(`${evidence}/screenshots.json`,'utf8')))assert.equal(hash(`${dir}/r1/${shot.name}`),shot.sha256)
assert.equal(JSON.parse(readFileSync(`${evidence}/keyboard-interactions.json`,'utf8')).results.length,2)
assert.equal(JSON.parse(readFileSync(`${evidence}/portable-version.json`,'utf8')).db.value.dbPath,'D:\\CCSwitch\\claude\\agent-tmp\\dni\\r1\\runtime-20261001\\data.db')
assert.ok(existsSync(summary.cleanup.retainedDirectories[0]));assert.ok(existsSync(summary.cleanup.retainedDirectories[1]))
writeFileSync(`${evidence}/validation-summary.json`,JSON.stringify(summary,null,2))
copyFileSync('audit.log',`${evidence}/audit.log`)
copyFileSync('docs-runner-initial.log',`${evidence}/docs-runner-initial.log`)
console.log(JSON.stringify({version:summary.version,builds:summary.builds.map(b=>({core:b.core.pass,app:b.app.pass})),newTestRounds:summary.repeatRounds,lint:summary.lint,docsCheck:summary.docsCheck,sourceRunnerMatch:summary.sourceRunnerMatch,originalDeliveryRetained:true,acceptanceReportUnchanged:true,artifactsVerified:true,screenshotsVerified:35,cleanup:summary.cleanup.cleanup},null,2))
