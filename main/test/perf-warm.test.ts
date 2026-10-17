// @vitest-environment node
import { expect, test } from 'vitest'
// @ts-expect-error Benchmark JavaScript deliberately has no declaration file.
import { coldRuns, warmRuns } from '../../build/perf-startup-compare.mjs'
test('热启动不混进冷启动主表，预热首轮不混进热启动统计', () => {
  const cold = { round: 1, trace: false }, warmup = { round: 'warm', warmup: true }, warm = { round: 'warm', warmup: false }
  const data = { runs: [cold, warmup, warm, { round: 1, trace: true }, { round: 1, narrow: true }, { round: 'overhead' }] }
  expect(coldRuns(data)).toEqual([cold])
  expect(warmRuns(data)).toEqual([warm])
})
