/* 整理批 T2-1：useDayRollover（换日校准，从 App 搬出）。
 * 假时钟 + 固定业务日：零点定时器、30s 兜底、聚焦/可见、主进程广播、manualToday 钉住、卸载退订。
 * 时区由 vitest.config 固定为东八区（外部设 TZ 时以外部为准，localInstant 按同一时区取值）。 */
import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { localInstant } from '@core/domain/date.ts'
import { useDayRollover } from '../src/hooks/useDayRollover'

const DAY = '2026-03-10'
const NEXT = '2026-03-11'

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(localInstant(DAY, 23, 59, 50))
})
afterEach(() => { vi.useRealTimers() })

function setup(opts: { manual?: boolean; client?: { subscribe: (cb: () => void) => () => void } | null } = {}) {
  const manualToday = { current: opts.manual ?? false }
  const todayRef = { current: DAY }
  /* App 里 setTodayOverride 触发重渲染、render 期间同步 todayRef；这里直接模拟那一拍 */
  const onDayChange = vi.fn((d: string) => { todayRef.current = d })
  const r = renderHook(() => useDayRollover({ client: opts.client ?? null, manualToday, todayRef, onDayChange }))
  return { ...r, manualToday, todayRef, onDayChange }
}

describe('useDayRollover', () => {
  test('零点定时器到点报新业务日一次；之后兜底轮询同一天不重复报', () => {
    const { onDayChange } = setup()
    vi.advanceTimersByTime(9_000)
    expect(onDayChange).not.toHaveBeenCalled()
    vi.advanceTimersByTime(2_000)
    expect(onDayChange).toHaveBeenCalledTimes(1)
    expect(onDayChange).toHaveBeenCalledWith(NEXT)
    vi.advanceTimersByTime(65_000)
    expect(onDayChange).toHaveBeenCalledTimes(1)
  })

  test('睡眠漏跑零点：30s 兜底轮询补上', () => {
    vi.setSystemTime(localInstant(DAY, 12, 0))
    const { onDayChange } = setup()
    /* 只拨墙上时钟、不推定时器（零点定时器还按 12 小时的旧间隔挂着），再推到轮询点 */
    vi.setSystemTime(localInstant(NEXT, 8, 0))
    vi.advanceTimersByTime(29_000)
    expect(onDayChange).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1_000)
    expect(onDayChange).toHaveBeenCalledTimes(1)
    expect(onDayChange).toHaveBeenCalledWith(NEXT)
  })

  test('窗口聚焦、变可见时立即校准', () => {
    const { onDayChange, todayRef } = setup()
    vi.setSystemTime(localInstant(NEXT, 8, 0))
    window.dispatchEvent(new Event('focus'))
    expect(onDayChange).toHaveBeenCalledTimes(1)
    expect(todayRef.current).toBe(NEXT)
    vi.setSystemTime(localInstant('2026-03-12', 8, 0))
    document.dispatchEvent(new Event('visibilitychange'))
    expect(onDayChange).toHaveBeenLastCalledWith('2026-03-12')
  })

  test('主进程变更广播：立即校准；卸载时退订并移除监听', () => {
    let cb: (() => void) | null = null
    const off = vi.fn()
    const client = { subscribe: vi.fn((f: () => void) => { cb = f; return off }) }
    const { onDayChange, unmount } = setup({ client })
    expect(client.subscribe).toHaveBeenCalledTimes(1)
    vi.setSystemTime(localInstant(NEXT, 8, 0))
    cb!()
    expect(onDayChange).toHaveBeenCalledWith(NEXT)
    unmount()
    expect(off).toHaveBeenCalledTimes(1)
    vi.setSystemTime(localInstant('2026-03-12', 8, 0))
    window.dispatchEvent(new Event('focus'))
    vi.advanceTimersByTime(120_000)
    expect(onDayChange).toHaveBeenCalledTimes(1)
  })

  test('manualToday 钉住：挂载时就钉住的什么都不挂；挂载后才钉住的也不再报', () => {
    const pinned = setup({ manual: true })
    vi.setSystemTime(localInstant(NEXT, 8, 0))
    window.dispatchEvent(new Event('focus'))
    vi.advanceTimersByTime(120_000)
    expect(pinned.onDayChange).not.toHaveBeenCalled()
    pinned.unmount()

    vi.setSystemTime(localInstant(DAY, 12, 0))
    const later = setup()
    later.manualToday.current = true
    vi.setSystemTime(localInstant(NEXT, 8, 0))
    window.dispatchEvent(new Event('focus'))
    vi.advanceTimersByTime(120_000)
    expect(later.onDayChange).not.toHaveBeenCalled()
  })
})
