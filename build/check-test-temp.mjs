/* node build/check-test-temp.mjs [test|build]：在 PowerShell 跑门槛，前后只读核对本项目测试前缀。 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createWriteStream, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const TEST_TEMP_PREFIXES = [
  'archive-dir-', 'archive-import-', 'cutover-import-', 'dryrun-', 'gj-appdb-',
  'gj-dbfail-', 'gj-migrate-dryrun-', 'gj-migrate-r1-', 'gj-migrate-test-',
  'gj-schema-v2-', 'gj-schemaerr-', 'gj-导入-', 'p4-db-immutable-', 'p4-force-',
  'p4-v3-', 'p141-startup-', 'p141-upgrade-', 'photo-cache-', 'remote-',
  'site-windows-backup-', 'ui-state-test-', 'v4-myday-prefs-', 'win-geom-',
  'soak-import-', 'shanji-temp-owner-', 'shanji-capture-seed-', 'gongcheng-jilu-vitest',
]

export function snapshotTestTemp() {
  return readdirSync(tmpdir(), { withFileTypes: true })
    .filter(entry => entry.isDirectory() && TEST_TEMP_PREFIXES.some(prefix => entry.name.startsWith(prefix)))
    .map(entry => ({ name: entry.name, createdAt: statSync(join(tmpdir(), entry.name)).birthtimeMs }))
    .toSorted((a, b) => a.name.localeCompare(b.name))
}

export function newTestDirectories(before, after, startedAt) {
  const previous = new Set(before.map(entry => entry.name))
  return after.filter(entry => !previous.has(entry.name) && entry.createdAt >= startedAt
    && TEST_TEMP_PREFIXES.some(prefix => entry.name.startsWith(prefix)))
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const gate = process.argv[2] ?? 'test'
  assert.ok(['test', 'build'].includes(gate), '仅允许 test 或 build')
  const logDir = 'D:/CCSwitch/claude/agent-tmp/p142'
  mkdirSync(logDir, { recursive: true })
  const before = snapshotTestTemp(), startedAt = Date.now()
  const log = createWriteStream(join(logDir, `gate-${gate}.log`))
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    gate === 'test' ? 'npm test; exit $LASTEXITCODE' : 'npm run build; exit $LASTEXITCODE'],
  { cwd: resolve(dirname(fileURLToPath(import.meta.url)), '..'), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  child.stdout.pipe(log, { end: false }); child.stderr.pipe(log, { end: false })
  const exitCode = await new Promise((yes, no) => { child.once('error', no); child.once('close', yes) })
  await new Promise(yes => log.end(yes))
  const after = snapshotTestTemp(), added = newTestDirectories(before, after, startedAt)
  const report = { gate, exitCode, startedAt, beforeCount: before.length, afterCount: after.length,
    growth: after.length - before.length, newDirectories: added, before, after }
  writeFileSync(join(logDir, `temp-${gate}.json`), JSON.stringify(report, null, 2) + '\n')
  console.log(`npm ${gate === 'test' ? 'test' : 'run build'} EXIT=${exitCode}；TEMP 前=${before.length} 后=${after.length} 增长=${report.growth} 本次残留=${added.length}`)
  assert.equal(exitCode, 0, `门槛失败，见 gate-${gate}.log 结尾`)
  assert.ok(report.growth <= 0, '本项目测试目录数增长')
  assert.deepEqual(added, [], '本次运行留有新建目录；脚本不会删除任何目录')
}
