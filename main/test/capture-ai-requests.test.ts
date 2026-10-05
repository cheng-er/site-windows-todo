import { expect, test } from 'vitest'
import { CaptureAiRequests } from '../src/capture-ai-requests'
import { captureSignal } from '@core/capture/request-signal.ts'

test('M01 取消只影响同窗口同请求，信号贯穿异步 complete；结束后无残留', async () => {
  const requests = new CaptureAiRequests()
  const signals: AbortSignal[] = []
  let finish!: () => void
  const first = requests.run(1, 'same', async () => {
    signals.push(captureSignal()!); await new Promise<void>(r => { finish = r }); expect(captureSignal()).toBe(signals[0])
  }, 'capture.recognize')
  await Promise.resolve()
  const second = requests.run(2, 'same', () => { signals.push(captureSignal()!) }, 'capture.recognize')
  await second
  requests.cancel(2, 'same'); expect(signals[0]!.aborted).toBe(false)
  requests.cancel(1, 'other'); expect(signals[0]!.aborted).toBe(false)
  requests.cancel(1, 'same'); expect(signals[0]!.aborted).toBe(true); expect(signals[1]!.aborted).toBe(false)
  finish(); await first; expect(captureSignal()).toBeUndefined()
})
test('M02 窗口关闭取消全部在途请求，同步异常也清理上下文', async () => {
  const requests = new CaptureAiRequests(); let signal!: AbortSignal; let finish!: () => void
  const job = requests.run(1, 'one', () => { signal = captureSignal()!; return new Promise<void>(r => { finish = r }) }, 'capture.recognize')
  await Promise.resolve(); requests.cancel(1); expect(signal.aborted).toBe(true); finish(); await job
  await expect(requests.run(1, 'bad', () => { throw new Error('test') }, 'capture.recognize')).rejects.toThrow('test')
  expect(captureSignal()).toBeUndefined()
})

test('m2 Q3 旧同ID请求结束后，新表仍可取消', async () => {
  const req = new CaptureAiRequests(), signals: Record<string, AbortSignal> = {}, ends: Record<string, () => void> = {}
  const hold = (key: string) => () => { signals[key] = captureSignal()!; return new Promise<void>(r => { ends[key] = r }) }
  const a = req.run(1, 'X', hold('a'), 'capture.recognize'); await Promise.resolve()
  const b = req.run(1, 'X', hold('b'), 'capture.recognize'); await Promise.resolve(); ends.b!(); await b
  const c = req.run(1, 'Y', hold('c'), 'capture.recognize'); await Promise.resolve(); ends.a!(); await a
  req.cancel(1, 'Y'); expect(signals.c!.aborted).toBe(true); ends.c!(); await c
})
test('m3 每个窗口同方法仅一个在途，不同ID新请求中止旧请求', async () => {
  const req = new CaptureAiRequests(); let first!: AbortSignal; let finish!: () => void
  const a = req.run(1, 'a', () => { first = captureSignal()!; return new Promise<void>(r => { finish = r }) }, 'capture.recognize'); await Promise.resolve()
  await req.run(1, 'b', () => expect(captureSignal()!.aborted).toBe(false), 'capture.recognize')
  expect(first.aborted).toBe(true); finish(); await a
})

for (const methods of [['capture.recognize', 'ask.run'], ['ask.run', 'capture.recognize']]) {
  test(`A2M01-${methods[0]} 同窗两方法互不取消，按请求取消不影响另一方法`, async () => {
    const req = new CaptureAiRequests(), signals: AbortSignal[] = [], ends: (() => void)[] = []
    const hold = () => { signals.push(captureSignal()!); return new Promise<void>(r => ends.push(r)) }
    const a = req.run(1, 'a', hold, methods[0]!); await Promise.resolve()
    const b = req.run(1, 'b', hold, methods[1]!); await Promise.resolve()
    expect(signals.map(s => s.aborted)).toEqual([false, false])
    req.cancel(1, 'a'); expect(signals.map(s => s.aborted)).toEqual([true, false])
    ends.forEach(end => end()); await Promise.all([a, b])
  })
}
for (const method of ['capture.recognize', 'ask.run']) {
  test(`A2M02-${method} 同方法替换中止旧请求，迟到清理不移除新请求`, async () => {
    const req = new CaptureAiRequests(), signals: AbortSignal[] = [], ends: (() => void)[] = []
    const hold = () => { signals.push(captureSignal()!); return new Promise<void>(r => ends.push(r)) }
    const a = req.run(1, 'a', hold, method); await Promise.resolve()
    const b = req.run(1, 'b', hold, method); await Promise.resolve()
    expect(signals.map(s => s.aborted)).toEqual([true, false])
    ends[0]!(); await a; req.cancel(1, 'b'); expect(signals[1]!.aborted).toBe(true)
    ends[1]!(); await b
  })
}
test('A2M03 关窗中止该窗口所有方法，另一窗口仍继续，清理后无残留', async () => {
  const req = new CaptureAiRequests(), signals: AbortSignal[] = [], ends: (() => void)[] = []
  const hold = () => { signals.push(captureSignal()!); return new Promise<void>(r => ends.push(r)) }
  const a = req.run(1, 'a', hold, 'capture.recognize'); await Promise.resolve()
  const b = req.run(1, 'b', hold, 'ask.run'); await Promise.resolve()
  const c = req.run(2, 'c', hold, 'ask.run'); await Promise.resolve()
  expect(signals.map(s => s.aborted)).toEqual([false, false, false])
  req.cancel(1); expect(signals.map(s => s.aborted)).toEqual([true, true, false])
  ends.forEach(end => end()); await Promise.all([a, b, c])
  req.cancel(2); expect(signals[2]!.aborted).toBe(false); expect(captureSignal()).toBeUndefined()
})
