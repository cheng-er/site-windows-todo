/** Host-approved exception for Electron 43.4.1's Windows shutdown race (fixed upstream in 43.5.0, #53013; 1.5.2 ships 43.8.0 — kept so old-runtime baselines stay comparable). */
export const runtimeExitEvidence = {
  upstream: 'https://github.com/electron/electron/pull/53013',
  release: 'https://releases.electronjs.org/release/v43.5.0',
  baselineProof: 'dist/perf-startup-rework1/popover-baseline-proof.json',
  baselineCrash: 'dist/perf-startup-evidence/test-2.log:4651',
  baselineLoop: 'dist/perf-startup-rework1/baseline-300.json',
}

export function classifyRuntimeExit({ code, verdict, log, timedOut = false }) {
  const signature = typeof log === 'string' && log.includes('PostQueuedCompletionStatus')
  const status = timedOut || verdict !== 'pass' ? 'fail'
    : code === 0 ? 'pass'
    : code === 2147483651 && signature ? 'knownRuntimeExitAnomaly' : 'fail'
  return { status, code, verdict: verdict ?? null, timedOut, signature }
}

export function summarizeRuntimeExits(exits) {
  const total = exits.length
  const knownRuntimeExitAnomaly = exits.filter(e => e.status === 'knownRuntimeExitAnomaly').length
  const failed = exits.filter(e => e.status !== 'pass' && e.status !== 'knownRuntimeExitAnomaly').length
  const ratePercent = total ? knownRuntimeExitAnomaly / total * 100 : 0
  return { total, knownRuntimeExitAnomaly, failed, ratePercent, limitPercent: 2,
    passed: total > 0 && failed === 0 && knownRuntimeExitAnomaly * 100 <= total * 2,
    evidence: runtimeExitEvidence }
}
