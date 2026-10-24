/* 定向变异：只在当前副本短暂改源码，finally 按原始字节恢复并核对 SHA256。
 * 日志写入调用方指定目录；不做 Git 操作，不触碰真实 userData。
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const out = resolve(process.argv[2] ?? 'D:/CCSwitch/claude/agent-tmp/p141')
assert.equal(process.cwd(), root, '只能在当前副本执行')
mkdirSync(out, { recursive: true })
const service = 'main/src/db-upgrade.ts', ipc = 'main/src/ipc.ts'
const marker = 'main/src/db-upgrade-block.ts', exitGuard = 'main/src/db-upgrade-exit-guard.ts'
const mutations = [
  { name: 'backup-overwrite', file: service, from: 'if (!existsSync(usual)) return usual',
    to: "if (existsSync(usual)) writeFileSync(usual, 'mutation overwrite'); if (!existsSync(usual)) return usual",
    tests: ['main/test/db-upgrade.test.ts'], pattern: '备份名冲突' },
  { name: 'skip-v1', file: service, from: 'if (result.schemaVersion === 1) {', to: 'if (false) {',
    tests: ['main/test/db-upgrade.test.ts'], pattern: '一键升级' },
  { name: 'sidecar-check', file: service,
    from: 'const sidecars = () => SIDECAR_SUFFIXES.filter(s => existsSync(dbPath + s))', to: 'const sidecars = () => []',
    tests: ['main/test/db-upgrade.test.ts'], pattern: '伴随文件' },
  { name: 'reentry-guard', file: service, from: 'if (inFlight) return inFlight', to: '// 变异：取消防重入',
    tests: ['main/test/db-upgrade.test.ts'], pattern: '连点' },
  { name: 'success-ipc-allowed', file: ipc,
    from: 'if (opts.rpc || !canUpgradeDatabase(opts.startup.status()) || !opts.startup.upgradeDatabase)',
    to: 'if (!opts.startup.upgradeDatabase)', tests: ['main/test/startup-failure.test.ts'], pattern: '成功态|业务 RPC' },
  { name: 'blocked-retry', file: service, from: 'if (blockedResult) return Promise.resolve(blockedResult)',
    to: '// 变异：取消进程内不可重试', tests: ['main/test/db-upgrade.test.ts'], pattern: '第一步提交后对拍' },
  { name: 'marker-check', file: service, from: 'const priorBlock = readDatabaseUpgradeBlock(dbPath)',
    to: 'const priorBlock = undefined', tests: ['main/test/db-upgrade.test.ts'], pattern: '第一步提交后对拍|损坏的持久标记' },
  { name: 'marker-hash', file: marker, from: 'marker.dbSha256 === currentHash', to: 'true',
    tests: ['main/test/db-upgrade.test.ts'], pattern: '第一步提交后对拍' },
  { name: 'v2-message', file: service, from: 'stuckAtStep && startVersion !== null && startVersion < stepFrom', to: 'stuckAtStep && true',
    tests: ['main/test/db-upgrade.test.ts'], pattern: '原本 v2|原本 v3' },
  { name: 'skip-v3-to-v4', file: service, from: 'await fileStep(3, options.migrateV3 ?? migrateV3File)', to: '// 变异：跳过 3→4',
    tests: ['main/test/db-upgrade.test.ts'], pattern: '一键升级' },
  { name: 'skip-v4-to-v5', file: service, from: 'await fileStep(4, options.migrateV4 ?? migrateV4File)', to: '// 变异：跳过 4→5',
    tests: ['main/test/db-upgrade.test.ts'], pattern: '一键升级' },
  { name: 'skip-v5-to-v6', file: service, from: 'await fileStep(5, options.migrateV5 ?? migrateV5File)', to: '// 变异：跳过 5→6',
    tests: ['main/test/db-upgrade.test.ts'], pattern: '一键升级' },
  { name: 'exit-intercept', file: exitGuard, from: 'if (forced || running === 0) return false', to: 'if (true) return false',
    tests: ['main/test/db-upgrade-exit-guard.test.ts'], pattern: 'S1' },
  { name: 'timestamp-sequence', file: service, from: 'while (existsSync(candidate)) candidate = `${stem}-${++n}.db`',
    to: '// 变异：取消同时间戳序号', tests: ['main/test/db-upgrade.test.ts'], pattern: 'R2 固定时间戳' },
  { name: 'renderer-sync-guard', file: 'app/src/App.tsx', from: 'if (!window.api || busyRef.current) return',
    to: 'if (!window.api) return', tests: ['app/test/startup-migration.test.tsx'], pattern: 'R11' },
  { name: 'startup-version-gate', file: marker,
    from: 'if (version === EXPECTED_SCHEMA_VERSION || (Number.isInteger(version) && version > EXPECTED_SCHEMA_VERSION)) return undefined',
    to: '// 变异：取消启动版本前置判断', tests: ['main/test/startup-db-upgrade-block.test.ts'], pattern: 'r2 v6' },
]
const originals = new Map([...new Set(mutations.map(m => m.file))].map(file => [file, readFileSync(join(root, file))]))
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const summary = []
for (const mutation of mutations) {
  const path = join(root, mutation.file), original = originals.get(mutation.file)
  const text = original.toString('utf8')
  assert.equal(text.split(mutation.from).length, 2, '变异锚点须且仅出现一次')
  const scratch = mkdtempSync(join(tmpdir(), 'p141-mutation-'))
  let run
  try {
    writeFileSync(path, text.replace(mutation.from, mutation.to))
    run = spawnSync(process.execPath, [join(root, 'node_modules/vitest/vitest.mjs'), 'run', '--config', 'vitest.config.ts',
      ...mutation.tests, '-t', mutation.pattern], {
      cwd: root, encoding: 'utf8', timeout: 60000, env: { ...process.env, TEMP: scratch, TMP: scratch },
    })
    writeFileSync(join(out, `mutation-${mutation.name}.log`), `${run.stdout ?? ''}\n${run.stderr ?? ''}`)
  } finally {
    writeFileSync(path, original)
    const part = relative(tmpdir(), scratch)
    assert.ok(part && !isAbsolute(part) && part !== '..' && !part.startsWith(`..${sep}`))
    rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
    assert.equal(existsSync(scratch), false)
    for (const [file, bytes] of originals) assert.equal(sha(readFileSync(join(root, file))), sha(bytes), `${file} 恢复 SHA256 不符`)
  }
  assert.ok(!run.error, run.error?.message)
  assert.notEqual(run.status, 0, `${mutation.name} 变异存活`)
  assert.match(run.stdout, /Tests\s+.*failed/, '必须是断言变红，不能以导入或语法错误冒充')
  const item = { mutation: mutation.name, exit: run.status, restoredSha256: sha(original) }
  summary.push(item)
  console.log(`RED ${mutation.name}; exit=${run.status}; restored SHA256=${item.restoredSha256}`)
}
writeFileSync(join(out, 'mutation-summary.json'), JSON.stringify(summary, null, 2) + '\n')
console.log(`${mutations.length}/${mutations.length} 变异断言变红；全部源码按原字节恢复；临时库已清理`)
