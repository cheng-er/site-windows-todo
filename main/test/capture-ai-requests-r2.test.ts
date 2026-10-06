import { expect, test, vi } from 'vitest'
import { CaptureAiRequests } from '../src/capture-ai-requests'
import { captureSignal } from '@core/capture/request-signal.ts'

function held() {
  let signal!: AbortSignal, finish: (() => void) | undefined
  const action = vi.fn(() => { signal = captureSignal()!; return new Promise<void>(resolve => { finish = resolve }) })
  return { action, signal: () => signal, finish: () => finish?.() }
}
async function tick() { await Promise.resolve(); await Promise.resolve() }

for (const [method, otherMethod] of [['ask.run', 'capture.recognize'], ['capture.recognize', 'ask.run']]) {
  test(`R3M01-IPC-X-${method} 旧 abort 回调清理旧编号，替换请求仍受整窗取消`, async () => {
    const r = new CaptureAiRequests(), old = held(), fresh = held()
    const a = r.run(99001, 'old', old.action, method!); await tick()
    old.signal().addEventListener('abort', () => r.cancel(99001, 'old'), { once: true })
    const b = r.run(99001, 'new', fresh.action, method!); await tick()
    try {
      expect(fresh.action).toHaveBeenCalledTimes(1)
      expect([old.signal().aborted, fresh.signal().aborted]).toEqual([true, false])
      r.cancel(99001); expect(fresh.signal().aborted).toBe(true)
    } finally { old.finish(); fresh.finish(); await Promise.allSettled([a, b]) }
  })
  test(`R3M02-IPC-X2-${method} 替换先占编号，旧 abort 回调跨方法撞号拒绝`, async () => {
    const r = new CaptureAiRequests(), old = held(), fresh = held(), rejected = held()
    const a = r.run(99002, 'old', old.action, method!); await tick()
    let reentrant!: Promise<unknown>
    old.signal().addEventListener('abort', () => {
      reentrant = r.run(99002, 'shared', rejected.action, otherMethod!).then(() => ({ ok: true }), e => ({ ok: false, code: e.code }))
    }, { once: true })
    const b = r.run(99002, 'shared', fresh.action, method!); await tick()
    try {
      expect(old.action.mock.calls.length + fresh.action.mock.calls.length + rejected.action.mock.calls.length).toBe(2)
      expect(rejected.action).not.toHaveBeenCalled(); expect(await reentrant).toEqual({ ok: false, code: 'BAD_PARAMS' })
      expect(fresh.signal().aborted).toBe(false); r.cancel(99002); expect(fresh.signal().aborted).toBe(true)
    } finally { old.finish(); fresh.finish(); rejected.finish(); await Promise.allSettled([a, b, reentrant]) }
  })
  test(`R3M03-${method} 旧 abort 回调整窗取消，外层不能重新挂回已取消请求`, async () => {
    const r = new CaptureAiRequests(), old = held(), fresh = held()
    const a = r.run(99003, 'old', old.action, method!); await tick()
    old.signal().addEventListener('abort', () => r.cancel(99003), { once: true })
    const b = r.run(99003, 'new', fresh.action, method!); await tick()
    try {
      expect(fresh.action).toHaveBeenCalledTimes(1); expect(fresh.signal().aborted).toBe(true)
      await expect(r.run(99003, 'new', () => 42, otherMethod!)).resolves.toBe(42)
    } finally { old.finish(); fresh.finish(); await Promise.allSettled([a, b]) }
  })
  test(`R3M04-${method} 旧 abort 回调再次替换，最新控制器不被外层覆盖或旧 finally 删除`, async () => {
    const r = new CaptureAiRequests(), old = held(), middle = held(), latest = held()
    const a = r.run(99004, 'old', old.action, method!); await tick()
    let c!: Promise<void>
    old.signal().addEventListener('abort', () => { c = r.run(99004, 'latest', latest.action, method!) }, { once: true })
    const b = r.run(99004, 'middle', middle.action, method!); await tick()
    try {
      expect([old.signal().aborted, middle.signal().aborted, latest.signal().aborted]).toEqual([true, true, false])
      old.finish(); await a; middle.finish(); await b
      r.cancel(99004, 'middle'); expect(latest.signal().aborted).toBe(false)
      r.cancel(99004); expect(latest.signal().aborted).toBe(true)
    } finally { old.finish(); middle.finish(); latest.finish(); await Promise.allSettled([a, b, c]) }
  })
  test(`R3M05-${method} 整窗取消时两方法 abort 回调新发的请求也已中止，另一窗继续`, async () => {
    const r = new CaptureAiRequests(), a = held(), b = held(), c = held(), d = held(), other = held()
    const jobs = [r.run(99005, 'a', a.action, method!), r.run(99005, 'b', b.action, otherMethod!), r.run(99006, 'other', other.action, method!)]
    await tick()
    a.signal().addEventListener('abort', () => { jobs.push(r.run(99005, 'c', c.action, method!)) }, { once: true })
    b.signal().addEventListener('abort', () => { jobs.push(r.run(99005, 'd', d.action, otherMethod!)) }, { once: true })
    r.cancel(99005); await tick()
    try {
      expect([a.signal().aborted, b.signal().aborted, c.signal().aborted, d.signal().aborted, other.signal().aborted]).toEqual([true, true, true, true, false])
      await expect(r.run(99005, 'c', () => 1, otherMethod!)).resolves.toBe(1)
      await expect(r.run(99005, 'd', () => 2, method!)).resolves.toBe(2)
    } finally { [a, b, c, d, other].forEach(job => job.finish()); await Promise.allSettled(jobs) }
  })
}
test('R3M06 定向取消期间新发另一方法仍正常登记，并受随后整窗取消', async () => {
  const r = new CaptureAiRequests(), old = held(), fresh = held()
  const a = r.run(99007, 'same', old.action, 'ask.run'); await tick()
  let b!: Promise<void>
  old.signal().addEventListener('abort', () => { b = r.run(99007, 'same', fresh.action, 'capture.recognize') }, { once: true })
  r.cancel(99007, 'same'); await tick()
  try {
    expect(fresh.signal().aborted).toBe(false); r.cancel(99007); expect(fresh.signal().aborted).toBe(true)
  } finally { old.finish(); fresh.finish(); await Promise.allSettled([a, b]) }
})
