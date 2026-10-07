/* r1 回归变异：每项必须断言变红，finally 原字节恢复并核对 SHA256。 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const logs = 'D:/CCSwitch/claude/agent-tmp/p142/r1-mutations'
mkdirSync(logs, { recursive: true })
const cases = [
  ['I1', 'main/src/db-upgrade-exit-guard.ts', 'now = () => performance.now()', 'now = Date.now',
    'npm run test:renderer -- --run main/test/upgrade-r1.test.ts -t r1-I1'],
  ['I2', 'main/src/db-upgrade.ts',
    'result.message = `数据库${state}第 ${result.schemaVersion} 版，但升级报告没能写完；没有自动重启，请退出后重新打开闪记。`',
    'void state', 'npm run test:renderer -- --run main/test/upgrade-r1.test.ts app/test/startup-migration.test.tsx -t r1-I2'],
]
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const report = []
for (const [id, file, from, to, command] of cases) {
  const path = join(root, file), original = readFileSync(path), before = sha(original)
  assert.equal(original.toString('utf8').split(from).length, 2, `${id} 目标必须唯一`)
  let result
  try {
    writeFileSync(path, original.toString('utf8').replace(from, to))
    result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `${command}; exit $LASTEXITCODE`],
      { cwd: root, windowsHide: true, encoding: 'utf8', timeout: 90000, maxBuffer: 8 * 1024 * 1024 })
    writeFileSync(join(logs, `${id}.log`), `${result.stdout}\n${result.stderr}`)
  } finally {
    writeFileSync(path, original)
    assert.equal(sha(readFileSync(path)), before, `${id} 恢复 SHA256 不一致`)
  }
  const output = `${result.stdout}\n${result.stderr}`
  assert.equal(result.error, undefined)
  assert.notEqual(result.status, 0, `${id} 变异存活`)
  assert.match(output, /AssertionError|ERR_ASSERTION|expected .* to /i)
  assert.doesNotMatch(output, /SyntaxError|Failed to resolve import|Cannot find module/)
  report.push({ id, file, exitCode: result.status, assertionRed: true,
    beforeSHA256: before, restoredSHA256: sha(readFileSync(path)) })
  writeFileSync(join(logs, 'report.json'), JSON.stringify(report, null, 2) + '\n')
  console.log(`PASS ${id}: 断言变红，恢复 SHA256 ${before}`)
}
console.log(`PASS ${report.length}/2；全部原字节恢复、SHA256 相同`)
