// @vitest-environment node
import { expect, test } from 'vitest'
// @ts-expect-error Disposable Node benchmark script has no declaration file.
import { calibrateRun } from '../../build/perf-clock.mjs'

test('IPC round-trip bounds recover an early call and include widget traffic without changing clocks', () => {
  const run = {
    rendererTimeOrigin: 1230, timing: { timeOrigin: 1000 }, startupTrace: { requests: [] },
    calls: [{ channel: 'app:rpc', method: 'items.list', start: 326, end: 327 }, { channel: 'widget:call', method: 'items.list', start: 327, end: 328 },
      { method: 'items.delays', start: 328, end: 328.1 }],
    scenarios: [{ name: 'tray-focus', start: 100, end: 250, itemsList: 1,
      requests: [{ method: 'items.list', start: 100, end: 104 }, { method: 'items.delays', start: 100, end: 105 }] }],
  }
  const result = calibrateRun(run)
  // Renderer-side counting: 1 items.list request
  expect(result.scenarios[0].ipcItemsList).toBe(1)
  expect(result.scenarios[0].ipcCount).toBe(2)
  expect(result.calls).toEqual(run.calls)
  expect(result.rendererTimeOrigin).toBe(1230)
  expect(result.clockAlignment.status).toBe('calibrated')
  expect(result.clockAlignment.matchedPairs).toBe(1)
  // Main process side is available as diagnostic
  expect(result.scenarios[0].mainIpcItemsList).toBe(2)
  expect(result.scenarios[0].mainIpcCount).toBe(3)
  expect(result.scenarios[0].widgetDiagnostic.counts).toEqual({ 'items.list': 1 })
  expect(result.scenarios[0].widgetDiagnostic.count).toBe(1)
})

test('Calibration failure marks as unavailable but does not throw; renderer-side counts still work', () => {
  const run = {
    rendererTimeOrigin: 1230, timing: { timeOrigin: 1000 }, startupTrace: { requests: [] },
    calls: [],
    scenarios: [{ name: 'tray-focus', start: 100, end: 250, itemsList: 1,
      requests: [{ method: 'items.list', start: 100, end: 104 }, { method: 'items.delays', start: 100, end: 105 }] }],
  }
  const result = calibrateRun(run)
  expect(result.scenarios[0].ipcItemsList).toBe(1)
  expect(result.scenarios[0].ipcCount).toBe(2)
  expect(result.clockAlignment.status).toBe('unavailable')
  expect(result.clockAlignment.reason).toBe('No unambiguous IPC clock anchors')
  expect(result.scenarios[0]).not.toHaveProperty('widgetDiagnostic')
})
