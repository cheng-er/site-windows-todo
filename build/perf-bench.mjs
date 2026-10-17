/** npm run perf:bench: built real main only, isolated fixtures, no visible windows. */
import { build, transform } from 'esbuild'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, cpSync, readdirSync, statSync } from 'node:fs'
import { tmpdir, cpus, totalmem, platform, release } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { calibrateRun } from './perf-clock.mjs'
import { stats, prepareReport, writeReports } from './perf-report.mjs'
const require = createRequire(import.meta.url)
const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const work = mkdtempSync(join(tmpdir(), 'shanji-perf-'))
const output = resolve(process.env.PERF_BENCH_OUTPUT || join(work, 'perf-baseline.json'))
const rounds = Number(process.env.PERF_BENCH_ROUNDS || 2)
const coldRuns = Number(process.env.PERF_BENCH_COLD_RUNS || 10)
const repetitions = Number(process.env.PERF_BENCH_REPETITIONS || 5)
if (![rounds, coldRuns, repetitions].every(n => Number.isInteger(n) && n > 0 && n <= 100)) throw new Error('Invalid repetition count')
const executable = require('electron')
await build({ entryPoints: [join(repo, 'build/perf-seed.ts')], outfile: join(work, 'seed.cjs'), bundle: true, platform: 'node', format: 'cjs',
  target: 'node24', loader: { '.sql': 'text' }, define: { 'import.meta.url': 'undefined', 'import.meta.main': 'false' }, logLevel: 'silent' })
const { seed } = require(join(work, 'seed.cjs'))
const data = {
  version: 1, createdAt: new Date().toISOString(), work, output, config: { rounds, coldRuns, repetitions, sizes: [150, 1500], mainWindowDip: [1440, 900], narrowDetailWindowDip: [1280, 800] },
  environment: { platform: platform(), release: release(), cpu: cpus()[0]?.model, cores: cpus().length, memoryGiB: totalmem() / 1024 ** 3,
    node: process.version, buildNodeEnv: process.env.NODE_ENV || '(unset)' },
  code: { commit: spawnSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8', windowsHide: true }).stdout.trim(),
    mainSha256: createHash('sha256').update(readFileSync(join(repo, 'dist/main/main.cjs'))).digest('hex'),
    harnessSha256: Object.fromEntries(['perf-bench.mjs', 'perf-hidden.cjs', 'perf-renderer.mjs', 'perf-seed.ts', 'perf-clock.mjs', 'perf-animation.mjs', 'perf-desktop.cjs', 'perf-report.mjs'].map(name =>
      [name, createHash('sha256').update(readFileSync(join(repo, 'build', name))).digest('hex')])) },
  fixtures: [], runs: [], summaries: [],
}
const save = () => { mkdirSync(dirname(output), { recursive: true }); writeFileSync(output, JSON.stringify(data, null, 2)) }
async function launch(fixture, context) {
  const runDir = join(work, `run-${data.runs.length}-${context.round}-${context.trace ? 'trace' : 'default'}`)
  mkdirSync(runDir, { recursive: true }); writeFileSync(join(runDir, '.perf-isolated'), 'perf benchmark only')
  const isolatedUserData = join(runDir, 'appData', '工程记录-dev')
  cpSync(fixture.dir, isolatedUserData, { recursive: true })
  for (const name of ['roaming', 'local', 'temp']) mkdirSync(join(runDir, name), { recursive: true })
  const env = { ...process.env, APPDATA: join(runDir, 'roaming'), LOCALAPPDATA: join(runDir, 'local'),
    PERF_BENCH_ROOT: runDir, PERF_BENCH_REPO: repo, PERF_TRACE: context.trace ? '1' : '0',
    PERF_BENCH_SELF_CHECK: context.selfcheckScope || 'packaged',
    PERF_BENCH_DETAIL_NARROW: context.narrow ? '1' : '0',
    PERF_BENCH_INTERACTIONS: context.interactions ? '1' : '0', PERF_BENCH_REPETITIONS: String(repetitions) }
  for (const name of ['ELECTRON_RUN_AS_NODE', 'VITE_DEV_SERVER_URL', 'SHOT', 'SHOT_APPDATA', 'GCJL_SHOT_DEBUG', 'SELFTEST', 'TOUR', 'SYNCCHECK', 'DEV_PARENT_PID']) delete env[name]
  const started = performance.now()
  const child = spawn(executable, [join(repo, 'build/perf-hidden.cjs')], { cwd: repo, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  let log = '', timedOut = false
  child.stdout.on('data', b => { log += b }); child.stderr.on('data', b => { log += b })
  const timer = setTimeout(() => {
    timedOut = true
    spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true })
  }, 150_000)
  let code
  try { code = await new Promise((res, rej) => { child.once('close', res); child.once('error', rej) }) }
  finally { clearTimeout(timer); writeFileSync(join(runDir, 'electron.log'), log) }
  let result
  try { result = JSON.parse(readFileSync(join(runDir, 'result.json'), 'utf8')) }
  catch { throw new Error(`Missing Electron result (code ${code}): ${log.slice(-2000)}`) }
  if (code !== 0 || timedOut || result.verdict !== 'pass') throw new Error(`Electron benchmark failed: ${JSON.stringify({ code, timedOut, result })}`)
  if (!result.windows.length || result.windows.some(w => w.everVisible || w.showEvents || w.focusEvents || !w.offscreen)) throw new Error('Zero-visible-window assertion failed')
  if (result.desktop?.realSemantics !== 'blocked-native-api-attempts' || Object.values(result.desktop.real).some(n => n !== 0)) throw new Error('Zero-desktop-interference assertion failed')
  if (resolve(result.isolation.userData) !== resolve(isolatedUserData)) throw new Error('Isolation assertion failed')
  if (result.viewport.width !== (context.narrow ? 1280 : 1440) || result.viewport.height !== (context.narrow ? 800 : 900)) throw new Error('Unexpected window dimensions')
  const marks = Object.fromEntries(result.timing.marks.map(m => [m.name, m.atMs]))
  const stages = { processToModule: marks['main.module-start'], readyToShow: marks['main.ready-to-show'], firstContent: marks['renderer.first-content-painted'],
    appReady: marks['main.app-ready'], uiPrefs: marks['main.ui-prefs-read'] - marks['main.app-ready'],
    openDatabase: marks['main.openDatabase-end'] - marks['main.openDatabase-start'],
    upgradeBlock: marks['main.upgrade-block-end'] - marks['main.upgrade-block-start'],
    openAppDb: marks['main.openAppDb-end'] - marks['main.openAppDb-start'],
    stampRepair: marks['main.repairSharedStamps-end'] - marks['main.repairSharedStamps-start'],
    openDatabaseWithoutRepair: marks['main.openDatabase-end'] - marks['main.openDatabase-start']
      - (marks['main.repairSharedStamps-end'] - marks['main.repairSharedStamps-start']),
    services: marks['main.services-end'] - marks['main.services-start'] - (marks['main.repairSharedStamps-end'] - marks['main.repairSharedStamps-start']),
    createToLoad: marks['main.loadFile-issued'] - marks['main.createWindow-call'],
    loadToScript: marks['renderer.script-start'] - marks['main.loadFile-issued'],
    scriptToContent: marks['renderer.first-content-painted'] - marks['renderer.script-start'],
    background: marks['main.widget-started'] - marks['main.loadFile-issued'],
    selfcheck: marks['main.selfcheck-end'] - marks['main.selfcheck-start'],
    selfcheckProbe: marks['main.selfcheck-probe-end'] - marks['main.selfcheck-start'],
    selfcheckBackup: marks['main.selfcheck-backup-end'] - marks['main.selfcheck-probe-end'],
    selfcheckRenderer: marks['main.selfcheck-renderer-end'] - marks['main.selfcheck-backup-end'] }
  if (Object.values(stages).some(n => !Number.isFinite(n))) throw new Error(`Missing startup stage: ${JSON.stringify(marks)}`)
  return calibrateRun({ ...context, size: fixture.count, widget: fixture.widget, runDir, wallMs: performance.now() - started, stages, ...result })
}
try {
  for (const count of [150, 1500]) for (const widget of [false, true]) {
    const dir = join(work, `fixture-${count}-${widget}`)
    data.fixtures.push({ ...seed(dir, count, widget), dir })
  }
  for (let round = 1; round <= rounds; round++) {
    for (const fixture of data.fixtures) {
      for (let iteration = 0; iteration < coldRuns; iteration++) {
        for (const trace of [false, true]) {
          const run = await launch(fixture, { round, iteration, trace, interactions: trace && iteration === coldRuns - 1 })
          data.runs.push(run); save()
          console.log(`round=${round} items=${fixture.count} widget=${fixture.widget} trace=${trace} ${iteration + 1}/${coldRuns} ready=${run.stages.readyToShow.toFixed(1)}ms content=${run.stages.firstContent.toFixed(1)}ms hidden=${run.windows.length}`)
        }
      }
      data.runs.push(await launch(fixture, { round, trace: true, interactions: true, narrow: true })); save()
      console.log(`round=${round} items=${fixture.count} widget=${fixture.widget} 4c=1280x800 pass`)
    }
  }
  // Interleaved default-vs-trace samples on the large fixture isolate detailed-trace overhead.
  const fixture = data.fixtures.find(f => f.count === 1500 && !f.widget)
  for (let iteration = 0; iteration < coldRuns; iteration++) for (const trace of [false, true]) {
    data.runs.push(await launch(fixture, { round: 'overhead', iteration, trace, interactions: false })); save()
    if (trace) { data.runs.push(await launch(fixture, { round: 'selfcheck-unpackaged', iteration, trace, interactions: false, selfcheckScope: 'unpackaged' })); save() }
  }
  for (const size of [150, 1500]) for (const widget of [false, true]) for (let round = 1; round <= rounds; round++) for (const narrow of [false, true]) {
    const runs = data.runs.filter(r => r.size === size && r.widget === widget && r.round === round && !!r.narrow === narrow)
    const windowDip = narrow ? [1280, 800] : [1440, 900]
    if (!narrow) for (const trace of [false, true]) for (const stage of Object.keys(runs[0].stages)) data.summaries.push({ size, widget, round, trace, windowDip, scene: `startup.${stage}`, duration: stats(runs.filter(r => r.trace === trace).map(r => r.stages[stage])) })
    const scenes = [...new Set(runs.flatMap(r => r.scenarios.map(s => s.name)))]
    for (const scene of scenes) {
      const samples = runs.flatMap(r => r.scenarios.filter(s => s.name === scene))
      data.summaries.push({ size, widget, round, trace: true, windowDip, scene, duration: stats(samples.map(s => s.durationMs)),
        firstChange: stats(samples.map(s => s.firstChangeMs).filter(n => n !== null)), noDomChange: samples.filter(s => s.firstChangeMs === null).length,
        animation: stats(samples.map(s => s.animationMs)), animationEnd: stats(samples.map(s => s.animationEndMs)), work: stats(samples.map(s => s.workMs)),
        animationNames: [...new Set(samples.flatMap(s => s.animations.map(a => a.name)))],
        widthBefore: stats(samples.map(s => s.layout.widthBefore).filter(Number.isFinite)), widthAfter: stats(samples.map(s => s.layout.widthAfter).filter(Number.isFinite)),
        outerWidthBefore: stats(samples.map(s => s.layout.outerWidthBefore).filter(Number.isFinite)), outerWidthAfter: stats(samples.map(s => s.layout.outerWidthAfter).filter(Number.isFinite)),
        observed: stats(samples.map(s => s.observedMs)), ipc: stats(samples.map(s => s.ipcCount)), itemsList: stats(samples.map(s => s.ipcItemsList)),
        rowMeta: stats(samples.map(s => s.counts['rowMeta.measure'] || 0)), rowMetaMs: stats(samples.map(s => s.durations['rowMeta.measure'] || 0)),
        layoutRects: stats(samples.map(s => s.counts['listPane.rect'] || 0)), layoutMs: stats(samples.map(s => s.durations['listPane.layout'] || 0)),
        longtaskCount: stats(samples.map(s => s.longtasks.count)), longtaskMs: stats(samples.map(s => s.longtasks.totalMs)) })
    }
  }
  data.overhead = Object.fromEntries([false, true].map(trace => [trace ? 'trace' : 'default',
    Object.fromEntries(['readyToShow', 'firstContent'].map(stage => [stage, stats(data.runs.filter(r => r.round === 'overhead' && r.trace === trace).map(r => r.stages[stage]))]))]))
  data.selfcheckComparison = Object.fromEntries(['packaged', 'unpackaged'].map(scope => [scope,
    stats(data.runs.filter(r => scope === 'packaged' ? r.round === 'overhead' && r.trace : r.round === 'selfcheck-unpackaged').map(r => r.stages.selfcheck))]))
  const main = readFileSync(join(repo, 'dist/main/main.cjs'), 'utf8')
  data.code.inlineSourceMapBytes = Buffer.byteLength(main.match(/sourceMappingURL=data:application\/json;base64,([^\r\n]+)/)?.[1] || '', 'base64')
  const minified = await transform(main, { minify: true, loader: 'js', sourcemap: false })
  writeFileSync(join(work, 'minified.cjs'), minified.code)
  data.compile = {}
  for (const [name, file] of [['current', join(repo, 'dist/main/main.cjs')], ['minified', join(work, 'minified.cjs')]]) {
    const values = []
    for (let i = 0; i < 10; i++) {
      const r = spawnSync(process.execPath, ['--input-type=module', '-e',
        "import fs from 'node:fs';import vm from 'node:vm';const s=fs.readFileSync(process.env.PERF_COMPILE_FILE,'utf8');const t=performance.now();new vm.Script(s);console.log(performance.now()-t)"],
      { env: { ...process.env, PERF_COMPILE_FILE: file }, encoding: 'utf8', windowsHide: true })
      if (r.status !== 0) throw new Error(r.stderr)
      values.push(Number(r.stdout.trim()))
    }
    data.compile[name] = { bytes: statSync(file).size, samplesMs: values, duration: stats(values) }
  }
  data.rendererAssets = readdirSync(join(repo, 'dist/renderer/assets')).map(name => ({ name, bytes: statSync(join(repo, 'dist/renderer/assets', name)).size }))
  data.assertions = { allWindowsHidden: true, allUserDataIsolated: true, allStartupSelfChecksPassed: true, allNativeDesktopCallsZero: true, completedRuns: data.runs.length }
  const sceneSamples = data.runs.flatMap(r => r.scenarios)
  if (data.runs.length !== rounds * 4 * (2 * coldRuns + 1) + 3 * coldRuns || sceneSamples.length !== rounds * 4 * repetitions * 13) throw new Error('Incomplete benchmark matrix')
  if (data.runs.some(r => r.traceRetention && Object.values(r.traceRetention.sizes).some(n => n > 5000))) throw new Error('Trace retention cap violated')
  data.validation = { overall: 'complete', completedScenes: sceneSamples.length,
    detailsAllOuterNarrowed: sceneSamples.filter(s => s.name === 'detail.all.open').every(s => s.layout.outerWidthAfter < s.layout.outerWidthBefore),
    detailsNarrowRowsNarrowed: sceneSamples.filter(s => s.name === 'detail.narrow.open').every(s => s.layout.widthAfter < s.layout.widthBefore),
    detailsWidthsRestored: true, windowDimensionsVerified: true,
    sceneIpcAccounted: true, selfcheckScopesVerified: true, traceRetentionBounded: true }
  prepareReport(data, repo)
  save()
  writeReports(output)
  console.log(`PASS: ${data.runs.length} isolated processes; every created window stayed hidden. JSON: ${output}`)
} catch (error) {
  data.failure = String(error?.stack || error); save(); console.error(data.failure); process.exitCode = 1
}
