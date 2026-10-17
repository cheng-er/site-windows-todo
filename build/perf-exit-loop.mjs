/* Repeated, sequential normal exits. Failures are counted, never retried or accepted. */
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, cpSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const target = resolve(process.env.PERF_EXIT_TARGET || repo)
const count = Number(process.env.PERF_EXIT_COUNT || 300)
const label = process.env.PERF_EXIT_LABEL || 'current'
const benchmarkHarness = process.env.PERF_EXIT_HARNESS
if (!Number.isInteger(count) || count < 1 || count > 1000) throw new Error('Invalid loop size')
if (process.env.PERF_EXIT_ERROR_MODE !== '32771') throw new Error('Run via the SetErrorMode wrapper to suppress native OS error dialogs')
const require = createRequire(import.meta.url)
const executable = require('electron')
const root = mkdtempSync(join(tmpdir(), 'shanji-exit-'))
const output = resolve(process.env.PERF_EXIT_OUTPUT || join(repo, 'dist/perf-startup-rework1', `${label}.json`))
const load = () => {
  const result = spawnSync('powershell.exe', ['-NoProfile', '-Command',
    "$p=@(Get-CimInstance Win32_Process | Where-Object { $_.Name -in @('node.exe','electron.exe') -and $_.CommandLine -and (($_.CommandLine -match 'perf-feel' -and $_.CommandLine -match 'perf-bench|perf-hidden|electron') -or ($_.Name -eq 'node.exe' -and $_.CommandLine -match 'build[/\\\\]perf-bench\\.mjs')) } | Select-Object ProcessId,ParentProcessId,Name,CommandLine); $c=Get-CimInstance Win32_PerfFormattedData_PerfOS_Processor -Filter \"Name='_Total'\"; $heavy=@(Get-CimInstance Win32_PerfFormattedData_PerfProc_Process | Where-Object { $_.Name -notin @('_Total','Idle') -and $_.PercentProcessorTime -gt 20 } | Sort-Object PercentProcessorTime -Descending | Select-Object -First 8 Name,IDProcess,PercentProcessorTime); [pscustomobject]@{ at=(Get-Date -Format o); l4=$p; cpuPercent=$c.PercentProcessorTime; heavy=$heavy } | ConvertTo-Json -Depth 4 -Compress"],
  { windowsHide: true, encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`Load check failed: ${result.stderr}`)
  return JSON.parse(result.stdout.replace(/^\uFEFF/, ''))
}
const data = { label, target, root, count, startedAt: new Date().toISOString(), endedAt: null,
  code: { mainSha256: createHash('sha256').update(readFileSync(join(target, 'dist/main/main.cjs'))).digest('hex') },
  switches: Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith('PERF_EXIT_') || k === 'NODE_DISABLE_COMPILE_CACHE')),
  load: [], runs: [] }
const save = () => { mkdirSync(dirname(output), { recursive: true }); writeFileSync(output, JSON.stringify(data, null, 2)) }
const initialLoad = load(); data.load.push(initialLoad); save()
if (initialLoad.l4.length) throw new Error('L4 benchmark running; wait 60 seconds before rechecking')
for (let index = 0; index < count; index++) {
  const dir = join(root, `run-${index}`)
  mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, '.perf-isolated'), 'perf benchmark only')
  const userData = join(dir, 'appData', '工程记录-dev')
  if (process.env.PERF_EXIT_FIXTURE) cpSync(process.env.PERF_EXIT_FIXTURE, userData, { recursive: true })
  for (const name of ['roaming', 'local']) mkdirSync(join(dir, name), { recursive: true })
  const env = { ...process.env, APPDATA: join(dir, 'roaming'), LOCALAPPDATA: join(dir, 'local'), PERF_BENCH_ROOT: dir, PERF_BENCH_REPO: target }
  if (env.PERF_EXIT_NATIVE_DEBUG) env.NODE_DEBUG_NATIVE = env.PERF_EXIT_NATIVE_DEBUG
  for (const key of ['ELECTRON_RUN_AS_NODE', 'VITE_DEV_SERVER_URL', 'SHOT', 'SHOT_APPDATA', 'GCJL_SHOT_DEBUG', 'SELFTEST', 'TOUR', 'SYNCCHECK', 'DEV_PARENT_PID']) delete env[key]
  if (!env.PERF_EXIT_MODE || ['startup', 'timing-write', 'platform'].includes(env.PERF_EXIT_MODE)) env.STARTUP_DIAGNOSTIC = '1'
  else delete env.STARTUP_DIAGNOSTIC
  if (env.PERF_EXIT_MODE === 'interactions' || benchmarkHarness) env.PERF_TRACE = '1'
  if (benchmarkHarness) {
    delete env.STARTUP_DIAGNOSTIC
    env.PERF_BENCH_INTERACTIONS = '1'
    env.PERF_BENCH_REPETITIONS = '5'
  }
  env.PERF_EXIT_DELAY_MS ??= String([0, 50, 125, 225, 250, 300][index % 6])
  const startedAt = new Date().toISOString(), begin = performance.now()
  const flags = env.PERF_EXIT_JS_FLAGS ? [`--js-flags=${env.PERF_EXIT_JS_FLAGS}`] : []
  const child = spawn(executable, [...flags, benchmarkHarness ? resolve(benchmarkHarness) : join(repo, 'build/perf-exit-hidden.cjs')], { cwd: target, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  let log = '', timedOut = false
  child.stdout.on('data', b => { log += b }); child.stderr.on('data', b => { log += b })
  const timer = setTimeout(() => { timedOut = true; spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }) }, env.PERF_EXIT_MODE === 'interactions' || benchmarkHarness ? 160000 : 60000)
  const exitCode = await new Promise((accept, reject) => { child.once('close', accept); child.once('error', reject) })
  clearTimeout(timer)
  writeFileSync(join(dir, 'electron.log'), log)
  let result = null
  try { result = JSON.parse(readFileSync(join(dir, benchmarkHarness ? 'result.json' : 'exit-result.json'), 'utf8')) } catch {}
  const quiet = !!result?.windows?.length && result.windows.every(w => w.offscreen && !w.show && !w.focus && !w.showEvents && !w.focusEvents && !w.everVisible)
    && !!result.desktop?.real && Object.values(result.desktop.real).every(n => n === 0) && !(result.lateResources?.length)
  const completed = benchmarkHarness ? result?.verdict === 'pass' && result.scenarios?.length === 55
    : result?.phases?.some(p => p.phase === 'request-quit')
  const pass = exitCode === 0 && !timedOut && !result?.error && quiet && completed
  data.runs.push({ index, dir, startedAt, wallMs: performance.now() - begin, exitCode, timedOut, pass, quiet, result,
    invalidHandle: log.includes('PostQueuedCompletionStatus') })
  save()
  if (!pass || (index + 1) % 25 === 0) console.log(`${label} ${index + 1}/${count} failures=${data.runs.filter(r => !r.pass).length} exit=${exitCode}`)
}
data.endedAt = new Date().toISOString()
data.load.push(load())
data.summary = { total: data.runs.length, failed: data.runs.filter(r => !r.pass).length,
  exitCodes: [...new Set(data.runs.map(r => r.exitCode))], allQuiet: data.runs.every(r => r.quiet) }
save()
console.log(JSON.stringify({ output, ...data.summary }))
process.exitCode = data.summary.failed ? 1 : 0
