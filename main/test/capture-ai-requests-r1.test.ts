import { expect, test, vi } from 'vitest'
import { captureSignal } from '@core/capture/request-signal.ts'
import { CaptureAiRequests } from '../src/capture-ai-requests'

function held() {
  let signal!: AbortSignal, finish!: () => void
  const action = vi.fn(() => { signal = captureSignal()!; return new Promise<void>(resolve => { finish = resolve }) })
  return { action, signal: () => signal, finish: () => finish() }
}

for (const methods of [['ask.run', 'capture.recognize'], ['capture.recognize', 'ask.run']]) {
  test(`R2M01-${methods[0]} 同窗跨方法同编号拒绝后来者，原请求继续`, async () => {
    const requests = new CaptureAiRequests(), first = held(), rejected = vi.fn()
    const pending = requests.run(1, 'same', first.action, methods[0]!); await Promise.resolve()
    await expect(requests.run(1, 'same', rejected, methods[1]!)).rejects.toMatchObject({ code: 'BAD_PARAMS' })
    expect(rejected).not.toHaveBeenCalled(); expect(first.signal().aborted).toBe(false)
    await requests.run(2, 'same', () => 42, methods[1]!)
    expect(first.signal().aborted).toBe(false); first.finish(); await pending
  })
}
test('R2M02 冲突拒绝不能中止新方法原来正在运行的请求', async () => {
  const requests = new CaptureAiRequests(), a = held(), b = held()
  const first = requests.run(1, 'a', a.action, 'ask.run'); await Promise.resolve()
  const second = requests.run(1, 'b', b.action, 'capture.recognize'); await Promise.resolve()
  await expect(requests.run(1, 'b', vi.fn(), 'ask.run')).rejects.toMatchObject({ code: 'BAD_PARAMS' })
  expect([a.signal().aborted, b.signal().aborted]).toEqual([false, false])
  a.finish(); b.finish(); await Promise.all([first, second])
})
test('R2M03 同方法同编号仍可替换，跨窗同编号仍可并行', async () => {
  const requests = new CaptureAiRequests(), a = held(), b = held(), c = held()
  const first = requests.run(1, 'same', a.action, 'ask.run'); await Promise.resolve()
  const second = requests.run(1, 'same', b.action, 'ask.run')
  const replaced = second.then(() => ({ ok: true }), error => ({ ok: false, error })); await Promise.resolve()
  const other = requests.run(2, 'same', c.action, 'capture.recognize'); await Promise.resolve()
  expect(b.action).toHaveBeenCalledTimes(1)
  expect([a.signal().aborted, b.signal().aborted, c.signal().aborted]).toEqual([true, false, false])
  a.finish(); await first; requests.cancel(1, 'same')
  expect([b.signal().aborted, c.signal().aborted]).toEqual([true, false])
  b.finish(); c.finish(); expect(await replaced).toEqual({ ok: true }); await other
})
test('R2M04 取消即释放编号，永不完成的请求也不阻塞另一方法', async () => {
  const requests = new CaptureAiRequests(), old = held()
  void requests.run(1, 'same', old.action, 'ask.run'); await Promise.resolve()
  requests.cancel(1, 'missing'); expect(old.signal().aborted).toBe(false)
  requests.cancel(1, 'same'); expect(old.signal().aborted).toBe(true)
  await expect(requests.run(1, 'same', () => 42, 'capture.recognize')).resolves.toBe(42)
})
test('R2M05 整窗取消立即释放所有登记，十个永不完成请求不阻塞复用', async () => {
  const requests = new CaptureAiRequests(), jobs = Array.from({ length: 10 }, held), other = held()
  const otherPending = requests.run(99, 'a', other.action, 'ask.run'); await Promise.resolve()
  for (let windowId = 1; windowId <= 5; windowId++) {
    void requests.run(windowId, 'a', jobs[(windowId - 1) * 2]!.action, 'ask.run')
    void requests.run(windowId, 'b', jobs[(windowId - 1) * 2 + 1]!.action, 'capture.recognize')
    await Promise.resolve(); requests.cancel(windowId)
    await expect(requests.run(windowId, 'a', () => 1, 'capture.recognize')).resolves.toBe(1)
    await expect(requests.run(windowId, 'b', () => 2, 'ask.run')).resolves.toBe(2)
  }
  expect(jobs.every(job => job.signal().aborted)).toBe(true); expect(other.signal().aborted).toBe(false)
  other.finish(); await otherPending
})
test('R2M06 取消旧请求迟到 finally 不删除复用编号的新请求', async () => {
  const requests = new CaptureAiRequests(), old = held(), fresh = held()
  const first = requests.run(1, 'same', old.action, 'ask.run'); await Promise.resolve()
  requests.cancel(1, 'same')
  const second = requests.run(1, 'same', fresh.action, 'capture.recognize')
  const resolved = second.then(() => ({ ok: true }), error => ({ ok: false, error })); await Promise.resolve()
  old.finish(); await first; expect(fresh.signal().aborted).toBe(false)
  requests.cancel(1, 'same'); expect(fresh.signal().aborted).toBe(true); fresh.finish(); expect(await resolved).toEqual({ ok: true })
})
test('R2M07 在 abort 回调复用编号时，登记已经清理', async () => {
  const requests = new CaptureAiRequests(), old = held()
  const first = requests.run(1, 'same', old.action, 'ask.run'); await Promise.resolve()
  let fresh!: Promise<number>
  old.signal().addEventListener('abort', () => { fresh = requests.run(1, 'same', () => 42, 'capture.recognize') })
  requests.cancel(1, 'same'); await expect(fresh).resolves.toBe(42); old.finish(); await first
})
test('R2M08 取消十个不结束的请求后，方法登记和窗口登记立即归零', async () => {
  const requests = new CaptureAiRequests(), tables: Map<unknown, unknown>[] = [], originalSet = Map.prototype.set
  // 只观察登记表的引用，不给生产类增加测试接口，也不等待任务 finally。
  const spy = vi.spyOn(Map.prototype, 'set').mockImplementation(function (this: Map<unknown, unknown>, key, value) {
    if (typeof key === 'number' && key >= 900001 && key <= 900005 && value instanceof Map) tables.push(this, value)
    return originalSet.call(this, key, value)
  })
  try {
    for (let id = 900001; id <= 900005; id++) {
      void requests.run(id, 'a', () => new Promise<void>(() => {}), 'ask.run')
      void requests.run(id, 'b', () => new Promise<void>(() => {}), 'capture.recognize')
    }
  } finally { spy.mockRestore() }
  await Promise.resolve(); expect(tables.length).toBeGreaterThan(0)
  for (let id = 900001; id <= 900005; id++) requests.cancel(id)
  expect(tables.every(table => table.size === 0)).toBe(true)
})
