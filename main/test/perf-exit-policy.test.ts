// @vitest-environment node
import { expect, test } from 'vitest'
// @ts-expect-error Benchmark JavaScript deliberately has no declaration file.
import { classifyRuntimeExit, summarizeRuntimeExits } from '../../build/perf-exit-policy.mjs'

const known = { code: 2147483651, verdict: 'pass', log: 'PostQueuedCompletionStatus: (6)', timedOut: false }
test('只有场景 pass、0x80000003 和原生错误签名同时存在才接纳已知退出异常', () => {
  expect(classifyRuntimeExit(known).status).toBe('knownRuntimeExitAnomaly')
  expect(classifyRuntimeExit({ ...known, code: 0, log: '' }).status).toBe('pass')
})
test.each([
  { verdict: 'fail' }, { verdict: undefined }, { code: 1 }, { code: null },
  { log: 'another native error' }, { timedOut: true },
])('已知异常必要条件缺失或进程超时，必须失败：%j', patch => {
  expect(classifyRuntimeExit({ ...known, ...patch }).status).toBe('fail')
})
test('已知异常严格执行 2% 上限，其他异常一例即失败；预热等所有进程进入分母', () => {
  const normal = classifyRuntimeExit({ code: 0, verdict: 'pass', log: '' })
  const anomaly = classifyRuntimeExit(known)
  expect(summarizeRuntimeExits([anomaly, ...Array(49).fill(normal)]))
    .toMatchObject({ passed: true, total: 50, knownRuntimeExitAnomaly: 1, ratePercent: 2 })
  expect(summarizeRuntimeExits([anomaly, ...Array(48).fill(normal)]).passed).toBe(false)
  expect(summarizeRuntimeExits([classifyRuntimeExit({ ...known, code: 2 }), ...Array(100).fill(normal)]).passed).toBe(false)
  expect(summarizeRuntimeExits([]).passed).toBe(false)
})
