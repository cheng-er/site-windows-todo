import { existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'

/** This switch can only change the self-check scope inside the benchmark's marked temp profile. */
export function packagedSelfCheckBenchmark(userData: string, env: NodeJS.ProcessEnv): boolean {
  if (env['PERF_BENCH_SELF_CHECK'] !== 'packaged' || !env['PERF_BENCH_ROOT']) return false
  const root = resolve(env['PERF_BENCH_ROOT'])
  const rel = relative(resolve(tmpdir()), root)
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return false
  if (resolve(userData) !== join(root, 'appData', '工程记录-dev')) return false
  const marker = join(root, '.perf-isolated')
  try { return existsSync(marker) && readFileSync(marker, 'utf8') === 'perf benchmark only' }
  catch { return false }
}
