// @vitest-environment node
import { afterEach, expect, test, vi } from 'vitest'
import { scheduleStartupWork } from '../src/startup-work.ts'

afterEach(() => vi.useRealTimers())
function setup() {
  vi.useFakeTimers()
  const background = vi.fn(), check = vi.fn(), idle = vi.fn(() => true)
  const work = scheduleStartupWork({ background, check, idle })
  return { ...work, background, check, idle }
}
test('首屏之后一秒才初始化后台，重复埋点不重复启动', () => {
  const s = setup()
  s.ready(true); vi.advanceTimersByTime(200); s.painted()
  vi.advanceTimersByTime(999); expect(s.background).not.toHaveBeenCalled()
  vi.advanceTimersByTime(51); expect(s.background).toHaveBeenCalledOnce()
  s.painted(); vi.advanceTimersByTime(5000); expect(s.background).toHaveBeenCalledOnce()
})
test('开机自启隐藏、收不到首屏信号：1.5 秒兜底仍起托盘等后台', () => {
  const s = setup(); s.ready(true)
  vi.advanceTimersByTime(1499); expect(s.background).not.toHaveBeenCalled()
  vi.advanceTimersByTime(1); expect(s.background).toHaveBeenCalledOnce()
})
test.each(['拒开', '升级前旧库', '阻止标记', '启动失败'])('%s不启动任何后台服务', () => {
  const s = setup(); s.painted(); s.ready(false)
  vi.advanceTimersByTime(60_000); expect(s.background).not.toHaveBeenCalled()
})
test('慢开库完成前兜底不抢跑；就绪后只执行一次', () => {
  const s = setup(); vi.advanceTimersByTime(2000)
  expect(s.background).not.toHaveBeenCalled(); s.ready(true)
  expect(s.background).toHaveBeenCalledOnce()
})
test('版本自检等待首屏至少30秒且空闲；关闭取消未执行的工作', () => {
  const s = setup(); s.ready(true); s.painted(); s.idle.mockReturnValue(false)
  vi.advanceTimersByTime(30_000); expect(s.check).not.toHaveBeenCalled()
  s.idle.mockReturnValue(true); vi.advanceTimersByTime(1000); expect(s.check).toHaveBeenCalledOnce()
  const cancelled = setup(); cancelled.ready(true); cancelled.painted(); cancelled.dispose()
  vi.advanceTimersByTime(60_000); expect(cancelled.background).not.toHaveBeenCalled(); expect(cancelled.check).not.toHaveBeenCalled()
})
