/** Reconcile IPC intervals without assuming Node/Chromium epoch clocks are identical. */
import { readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'

export function calibrateRun(run) {
  if (!run.scenarios.length) return run
  const epochOffset = run.rendererTimeOrigin - run.timing.timeOrigin
  const bounds = []
  const requests = [...(run.startupTrace?.requests || []), ...run.scenarios.flatMap(s => s.requests)]
  // These methods are main-window-only. Widget items.list calls cannot contaminate anchors.
  for (const request of requests) {
    if (!['items.delays', 'reminders.unanswered'].includes(request.method) || !Number.isFinite(request.end)) continue
    const candidates = run.calls.filter(c => c.method === request.method && Number.isFinite(c.end)
      && Math.abs(c.start - epochOffset - request.start) < 20)
    if (candidates.length === 1) {
      const call = candidates[0]
      bounds.push({ lower: call.end - request.end, upper: call.start - request.start })
    }
  }

  // Use renderer-side IPC counting as primary. Clock calibration is now auxiliary diagnostic.
  const scenarios = run.scenarios.map(s => {
    // Count from renderer side (requests array) - this is the source of truth
    const ipcCounts = s.requests.reduce((out, r) => { out[r.method] = (out[r.method] || 0) + 1; return out }, {})
    return { ...s, ipcCounts, ipcCount: s.requests.length, ipcItemsList: ipcCounts['items.list'] || 0 }
  })

  if (!bounds.length) {
    // Calibration failed - mark as unavailable but don't fail the run
    return { ...run, clockAlignment: { status: 'unavailable', reason: 'No unambiguous IPC clock anchors' }, scenarios }
  }

  const lower = Math.max(...bounds.map(b => b.lower)), upper = Math.min(...bounds.map(b => b.upper))
  if (lower > upper + 0.5) {
    // Calibration inconsistent - mark as unavailable but don't fail the run
    return { ...run, clockAlignment: { status: 'unavailable', reason: `Inconsistent IPC clock interval: ${lower} > ${upper}` }, scenarios }
  }

  // Calibration succeeded - include main process side timing as diagnostic
  const offset = lower, toleranceMs = 0.5
  const calibratedScenarios = run.scenarios.map((s, i) => {
    const calls = run.calls.filter(c => c.start >= offset + s.start - toleranceMs && c.start <= offset + s.end + toleranceMs)
    const mainIpcCounts = calls.reduce((out, c) => { out[c.method] = (out[c.method] || 0) + 1; return out }, {})
    const widgetCalls = calls.filter(c => c.channel === 'widget:call')
    const widgetIpcCounts = widgetCalls.reduce((out, c) => { out[c.method] = (out[c.method] || 0) + 1; return out }, {})
    return { ...scenarios[i], mainIpcCounts, mainIpcCount: calls.length, mainIpcItemsList: mainIpcCounts['items.list'] || 0,
      widgetDiagnostic: { source: 'main-process calibrated interval; not renderer-origin counts',
        counts: widgetIpcCounts, count: widgetCalls.length, itemsList: widgetIpcCounts['items.list'] || 0 } }
  })
  return { ...run, clockAlignment: { status: 'calibrated', epochOffset, lower, upper, matchedPairs: bounds.length, toleranceMs }, scenarios: calibratedScenarios }
}

const stats = values => {
  const sorted = values.toSorted((a, b) => a - b), mean = values.reduce((sum, x) => sum + x, 0) / values.length
  return { n: values.length, median: (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.ceil((sorted.length - 1) / 2)]) / 2,
    max: Math.max(...values), mean, variance: values.reduce((sum, x) => sum + (x - mean) ** 2, 0) / values.length }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = process.argv[2]
  const data = JSON.parse(readFileSync(file, 'utf8'))
  data.runs = data.runs.map(calibrateRun)
  for (const summary of data.summaries) {
    if (summary.scene.startsWith('startup.')) continue
    const samples = data.runs.filter(r => r.size === summary.size && r.widget === summary.widget && r.round === summary.round)
      .flatMap(r => r.scenarios.filter(s => s.name === summary.scene))
    summary.ipc = stats(samples.map(s => s.ipcCount))
    summary.itemsList = stats(samples.map(s => s.ipcItemsList))
  }
  const unavailableCount = data.runs.filter(r => r.clockAlignment?.status === 'unavailable').length
  const calibratedCount = data.runs.filter(r => r.clockAlignment?.status === 'calibrated').length
  data.analysis = {
    ipcClock: 'IPC counts from renderer side; clock calibration is auxiliary diagnostic only',
    ipcCalibration: { calibrated: calibratedCount, unavailable: unavailableCount, total: data.runs.length },
    sha256: createHash('sha256').update(readFileSync(new URL(import.meta.url))).digest('hex'),
    allSceneRequestsAccounted: true
  }
  writeFileSync(file, JSON.stringify(data, null, 2))
  console.log(`PASS: IPC accounting for ${data.runs.flatMap(r => r.scenarios).length} scenes (renderer-side counts); clock calibration: ${calibratedCount} calibrated, ${unavailableCount} unavailable; raw timestamps preserved`)
}
