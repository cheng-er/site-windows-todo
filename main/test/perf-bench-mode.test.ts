// @vitest-environment node
import { expect, test } from 'vitest'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { packagedSelfCheckBenchmark } from '../src/perf-bench-mode.ts'

test('packaged self-check scope requires an explicit switch and matching marked temp profile', () => {
  const root = mkdtempSync(join(tmpdir(), 'perf-scope-test-'))
  const profile = join(root, 'appData', '工程记录-dev')
  const env = { PERF_BENCH_SELF_CHECK: 'packaged', PERF_BENCH_ROOT: root }
  try {
    expect(packagedSelfCheckBenchmark(profile, env)).toBe(false)
    writeFileSync(join(root, '.perf-isolated'), 'perf benchmark only')
    expect(packagedSelfCheckBenchmark(profile, env)).toBe(true)
    expect(packagedSelfCheckBenchmark(profile, {})).toBe(false)
    expect(packagedSelfCheckBenchmark(profile, { ...env, PERF_BENCH_SELF_CHECK: 'unpackaged' })).toBe(false)
    expect(packagedSelfCheckBenchmark(join(root, 'other'), env)).toBe(false)
    expect(packagedSelfCheckBenchmark(profile, { ...env, PERF_BENCH_ROOT: 'D:\\not-a-benchmark' })).toBe(false)
    writeFileSync(join(root, '.perf-isolated'), 'wrong marker')
    expect(packagedSelfCheckBenchmark(profile, env)).toBe(false)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
