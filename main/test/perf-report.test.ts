// @vitest-environment node
import { expect, test } from 'vitest'
import { fileURLToPath } from 'node:url'
// @ts-expect-error Node benchmark script has no declaration file.
import { stats, buildReport, buildComparison, renderReport, auditReport, verifyReport, sceneTiming } from '../../build/perf-report.mjs'
// @ts-expect-error Node benchmark script has no declaration file.
import { summarizeRuntimeExits } from '../../build/perf-exit-policy.mjs'

const repo = fileURLToPath(new URL('../..', import.meta.url))
const names = ['tray-focus', 'page.all', 'page.quad', 'page.calendar', 'page.myday',
  'detail.all.open', 'detail.all.close', 'detail.myday.open', 'detail.myday.close',
  'detail.narrow.open', 'detail.narrow.close', 'write.complete', 'write.undo']
function fixture() {
  const fixtures = [150, 1500].flatMap(count => [false, true].map(widget => ({ count, widget,
    stampRepairMarked: false, statuses: [{ status: 'DONE', count: 4 }], timeline: count, editLog: count })))
  const run = (size: number, widget: boolean, round: number | string, trace: boolean) => ({
    size, widget, round, trace, stages: { readyToShow: trace ? 900 : round === 1 ? 10 : 30,
      firstContent: trace ? 1000 : round === 1 ? 20 : 40, openDatabase: 7, stampRepair: 4,
      openDatabaseWithoutRepair: 3, background: 6, selfcheck: 9, selfcheckProbe: 4,
      selfcheckBackup: 2, selfcheckRenderer: 3, loadToScript: 2 },
    timing: { marks: ['main.selfcheck-start', 'main.selfcheck-probe-end', 'renderer.script-start',
      'renderer.query.items.list.send', 'renderer.first-content-painted', 'main.selfcheck-end',
      'renderer.query.items.list.return'].map((name, i) => ({ name, atMs: i + 1, details: { count: size, bytes: size * 10 } })) },
    scenarios: trace && typeof round === 'number' ? names.map(name => ({ name, durationMs: round === 1 ? 2 : 8,
      firstChangeMs: 1, animationMs: 1, animationEndMs: 1, workMs: round === 1 ? 1 : 7, animations: [],
      requests: [{ method: 'items.list' }, { method: 'items.list' }], ipcCount: 2, ipcItemsList: 2,
      ipcCounts: { 'items.list': 2 }, counts: {}, durations: {}, longtasks: { count: 1, totalMs: 55 },
      layout: { outerWidthBefore: 1200, outerWidthAfter: 800, widthBefore: 696, widthAfter: 570 },
      ...(round === 1 ? { widgetDiagnostic: { counts: { 'items.list': 1 }, count: 1 } } : {}),
    })) : [],
    clockAlignment: { status: round === 1 ? 'calibrated' : 'unavailable' },
    desktop: { real: { notification: 0, tray: 0, shortcut: 0 }, stub: { 'tray.create': 1 } },
    selfcheckSteps: [{ name: '开库', durationMs: 4 }], windows: [{}], nodeCompileCache: false,
  })
  const runs = fixtures.flatMap(f => [1, 2].flatMap(round => [false, true].map(trace => run(f.count, f.widget, round, trace))))
  runs.push(run(1500, false, 'overhead', true), run(1500, false, 'selfcheck-unpackaged', true))
  return { fixtures, runs, environment: { node: 'test' }, code: { inlineSourceMapBytes: 12 }, rendererAssets: [],
    compile: { current: { bytes: 10, duration: stats([4, 8]) }, minified: { bytes: 5, duration: stats([2, 4]) } }, report: undefined as ReturnType<typeof buildReport> }
}

test('statistics pool raw samples instead of averaging group medians; variance is population variance', () => {
  expect(stats([1, 2, 3, 100])).toMatchObject({ n: 4, median: 2.5, max: 100, variance: 1801.25 })
  expect(stats([])).toBeNull()
  expect(() => stats([NaN])).toThrow(/Non-finite/)
})

test('report separates trace, pools both rounds, retains all geometry groups and unavailable calibration', () => {
  const data = fixture()
  const report = buildReport(data, repo)
  const section = (title: string) => report.sections.find((s: { title: string }) => s.title === title)
  expect(section('冷启动主表').rows[0]).toEqual([150, '关', 'readyToShow', 2, 20, 30, 100, '关', '是', '1、2', 10, 30, 20, 200])
  expect(section('详情几何与 IPC 校准').rows).toHaveLength(24)
  expect(section('详情几何与 IPC 校准').rows.every((r: unknown[]) => r.at(-1) === '含 unavailable')).toBe(true)
  expect(section('交互场景').rows[0].slice(12, 16)).toEqual([1, 1, 55, 55])
  expect(section('附录疑点逐条判定（按工作残差或直接区间中位降序）').rows).toHaveLength(11)
})

test('stable allowance excludes its overlap with animations instead of subtracting both twice', () => {
  expect(sceneTiming({ durationMs: 100, animationMs: 0, animations: [] }).allowanceMs).toBeCloseTo(1000 / 30)
  const timing = sceneTiming({ durationMs: 100, animationMs: 80, animations: [
    { startMs: 0, endMs: 80 }, { startMs: 20, endMs: 70 },
  ] })
  expect(timing.allowanceMs).toBeCloseTo(20)
  expect(timing.workMs).toBeCloseTo(0)
  // A separate non-animation gap remains work; only the final allowance is removed.
  const gap = sceneTiming({ durationMs: 140, animationMs: 60, animations: [
    { startMs: 0, endMs: 20 }, { startMs: 60, endMs: 100 },
  ] })
  expect(gap.workMs).toBeCloseTo(140 - 60 - 1000 / 30)
})

test('appendix ranks corrected residuals and reports per-round interaction medians from samples', () => {
  const data = fixture()
  for (const run of data.runs) for (const s of run.scenarios) {
    s.durationMs = run.round === 1 ? 100 : 140
    s.animationMs = 0
    if (s.name.startsWith('write.')) {
      s.durationMs = 1000
      s.animationMs = 990
      Object.assign(s, { animations: [{ startMs: 0, endMs: 990 }] })
    }
  }
  const report = buildReport(data, repo)
  const appendix = report.sections.find((s: { title: string }) => s.title.startsWith('附录疑点'))
  const write = appendix.rows.find((r: unknown[]) => r[0] === 11)
  const value = (column: string) => write[appendix.columns.indexOf(column)]
  expect(value('动画时长中位')).toBe(990)
  expect(value('判定余量中位（非动画部分）')).toBeCloseTo(10)
  expect(value('工作残差或直接区间中位（排序）')).toBeCloseTo(0)
  expect(appendix.rows[0][0]).not.toBe(11)
  const scenes = report.sections.find((s: { title: string }) => s.title === '交互场景')
  expect(scenes.rows[0][scenes.columns.indexOf('轮次 1 中位')]).toBe(100)
  expect(scenes.rows[0][scenes.columns.indexOf('轮次 2 中位')]).toBe(140)
  expect(scenes.rows[0][scenes.columns.indexOf('偏差 %')]).toBe(40)
  expect(report.limitations).toContain('AI 侧栏开启')
})

test('audit rejects edited report text and independently detects stored-statistics tampering', () => {
  const data = fixture()
  data.report = buildReport(data, repo)
  const text = renderReport(data)
  expect(auditReport(data, text).status).toBe('pass')
  expect(() => auditReport(data, text + '\n999999')).toThrow(/differs/)
  expect(() => verifyReport(data, text, repo)).not.toThrow()
  data.report.sections[0].rows[0][4] = 999999
  expect(() => verifyReport(data, renderReport(data), repo)).toThrow(/raw runs/)
})

test('报告独立列出已知运行时退出异常次数、比例和上游及基线证据', () => {
  const data = Object.assign(fixture(), { runtimeExits: summarizeRuntimeExits([
    { status: 'knownRuntimeExitAnomaly' }, ...Array.from({ length: 49 }, () => ({ status: 'pass' })),
  ]) })
  data.report = buildReport(data, repo)
  const section = data.report.sections.find((s: { title: string }) => s.title === '已知运行时退出异常')
  expect(section.rows).toEqual([[50, 1, 2, 2, 0, true]])
  expect(section.prose).toContain('electron/electron/pull/53013')
  expect(section.prose).toContain('popover-baseline-proof.json')
  expect(auditReport(data, renderReport(data)).status).toBe('pass')
})

test('focus verdict follows measured ordinary-focus reads, with recovery conditions explicitly outside that scene', () => {
  const data = fixture()
  const focus = () => buildReport(data, repo).sections.find((s: { title: string }) => s.title.startsWith('附录疑点')).rows.find((r: unknown[]) => r[0] === 8)
  expect(focus()[2]).toBe('证实')
  const samples = data.runs.flatMap(r => r.scenarios.filter(s => s.name === 'tray-focus'))
  samples[0]!.ipcCounts['items.list'] = 0
  expect(focus()[2]).toBe('部分证实')
  for (const sample of samples) sample.ipcCounts['items.list'] = 0
  expect(focus()[2]).toBe('证伪')
  expect(focus().at(-1)).toContain('跳号和重连立即对账')
  for (const run of data.runs) run.scenarios = run.scenarios.filter(s => s.name !== 'tray-focus')
  expect(focus()[2]).toBe('测不到')
})

test('comparison pools raw rounds, includes timings and IPC, preserves null first-change and viewport scopes', () => {
  const before = fixture(), after = fixture()
  for (const data of [before, after]) for (const run of data.runs) Object.assign(run, { viewport: { width: 1440, height: 900 } })
  for (const run of after.runs) for (const scene of run.scenarios) {
    scene.durationMs /= 2
    scene.ipcItemsList = scene.name === 'tray-focus' ? 0 : 1
    if (scene.name === 'tray-focus') Object.assign(scene, { firstChangeMs: null })
  }
  const report = buildComparison(before, after)
  const rows = report.sections[0].rows as unknown[][]
  expect(rows).toHaveLength(4 * names.length * 7)
  const row = (metric: string) => rows.find(r => r[0] === 150 && r[1] === '关' && r[5] === 'tray-focus' && r[6] === metric)!
  expect(row('稳定 ms')).toEqual([150, '关', 1440, 900, '开', 'tray-focus', '稳定 ms', 2, 2, 5, 2.5, -2.5, 8, 4])
  expect(row('首次变化 ms').slice(7)).toEqual([2, 0, 1, null, null, 1, null])
  expect(row('主窗 items.list 次数').slice(9)).toEqual([2, 0, -2, 2, 0])
  expect(row('工作残差 ms')).toBeDefined()
  expect(row('动画占用 ms')).toBeDefined()
  expect(renderReport({ report })).toContain('屏外夹具')
  Object.assign(after.runs.find(r => r.scenarios.length)!, { viewport: { width: 1280, height: 800 } })
  expect(() => buildComparison(before, after)).toThrow(/matrix differs/)
})
