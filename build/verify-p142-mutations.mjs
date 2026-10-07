/* 逐项变异、断言变红、finally 原字节恢复，核对 SHA256；不提交、不触碰依赖。 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const logs = 'D:/CCSwitch/claude/agent-tmp/p142/mutations'
mkdirSync(logs, { recursive: true })
const renderer = files => `npm run test:renderer -- --run ${files}`
const service = renderer('main/test/db-upgrade.test.ts')
const wiring = renderer('main/test/db-upgrade-wiring.test.ts')
const cases = [
  ['A', 'main/src/db-upgrade.ts', '      lifecycle.relaunch()', '', service],
  ['B2', 'main/src/db-upgrade-exit-guard.ts', 'now() - startedAt > UPGRADE_FORCE_EXIT_MS', 'true', wiring],
  ['B3', 'main/src/db-upgrade.ts', '本次升级已提交，但后续处理出现异常', '上次升级已提交但未通过核验', service],
  ['E2', 'app/src/lib/assist.ts', 'order: ids ?? []', 'order: []', renderer('app/test/assist-order-sync.test.ts')],
  ['F', 'core/test/temp-dirs.ts', 'rmSync(path, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })', 'void path', 'node --test core/test/temp-dirs.test.ts'],
  ['R7', 'main/src/db-upgrade.ts', "if (result.schemaVersion !== 2) throw new Error('第 1→2 步返回后版本复查不符，请查看迁移报告。')", '', service],
  ['V4', 'main/src/db-upgrade.ts', 'v1VerifyFailed || (result.completedVersion !== null && result.schemaVersion !== null && result.completedVersion < result.schemaVersion)', 'v1VerifyFailed', service],
  ['V9', 'main/src/db-upgrade-wiring.ts', '    if (guard.intercept(event)) return', '', wiring],
  ['V10', 'main/src/db-upgrade-wiring.ts', '  if (block) throw new Error(block.message)', '', wiring],
  ['V11', 'main/src/db-upgrade-wiring.ts', 'return upgradeAndRelaunch(() => guard.run(async () => {', 'return upgradeAndRelaunch(() => (async () => {', wiring, '}), lifecycle)', '})(), lifecycle)'],
  ['main-V9', 'main/src/main.ts', 'installUpgradeCloseGuard(win, upgradeExitGuard, e => {', "win.on('close', e => {", wiring],
  ['main-V10', 'main/src/main.ts', 'openWithUpgradeBlock(upgradeBlocked, () => openAppDb(dbPath))', 'openAppDb(dbPath)', wiring],
  ['main-V11', 'main/src/main.ts', 'wireDatabaseUpgrade(runUpgrade, upgradeExitGuard,', 'wireDatabaseUpgrade(runUpgrade, { ...upgradeExitGuard, run: action => action() },', wiring],
]
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const report = []
for (const [id, file, from, to, command, from2, to2] of cases) {
  const path = join(root, file), original = readFileSync(path), before = sha(original)
  const startedAt = Date.now(), previous = new Set(readdirSync(tmpdir()))
  let mutated = original.toString('utf8')
  assert.equal(mutated.split(from).length, 2, `${id} 变异目标必须唯一`)
  mutated = mutated.replace(from, to)
  if (from2) { assert.equal(mutated.split(from2).length, 2); mutated = mutated.replace(from2, to2) }
  let result
  try {
    writeFileSync(path, mutated)
    result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `${command}; exit $LASTEXITCODE`],
      { cwd: root, windowsHide: true, encoding: 'utf8', timeout: 90000, maxBuffer: 8 * 1024 * 1024 })
    writeFileSync(join(logs, `${id}.log`), `${result.stdout}\n${result.stderr}`)
  } finally {
    writeFileSync(path, original)
    assert.equal(sha(readFileSync(path)), before, `${id} 恢复 SHA256 不一致`)
    // F 故意删掉清理动作；只收回本项测试在这次子进程新建的精确前缀目录。
    if (id === 'F') for (const name of readdirSync(tmpdir())) {
      if (previous.has(name) || !name.startsWith('shanji-temp-owner-')) continue
      const owned = resolve(tmpdir(), name)
      assert.equal(dirname(owned), resolve(tmpdir()))
      if (statSync(owned).birthtimeMs >= startedAt) rmSync(owned, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
      assert.equal(existsSync(owned), false)
    }
  }
  const output = `${result.stdout}\n${result.stderr}`
  assert.equal(result.error, undefined, `${id} 子进程运行失败`)
  assert.notEqual(result.status, 0, `${id} 变异存活`)
  assert.match(output, /AssertionError|ERR_ASSERTION|expected .* to /i, `${id} 必须由断言变红`)
  assert.doesNotMatch(output, /SyntaxError|Failed to resolve import|Cannot find module/)
  report.push({ id, file, exitCode: result.status, assertionRed: true, beforeSHA256: before, restoredSHA256: sha(readFileSync(path)) })
  writeFileSync(join(logs, 'report.json'), JSON.stringify(report, null, 2) + '\n')
  console.log(`PASS ${id}: 断言变红，原字节恢复，SHA256 ${before}`)
}
console.log(`PASS ${report.length}/${cases.length}；全部恢复且 SHA256 相同`)
