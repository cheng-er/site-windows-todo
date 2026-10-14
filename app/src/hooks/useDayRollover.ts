import { useEffect, type RefObject } from 'react'
import type { AppClient } from '@core/client.ts'
import { businessToday, msToNextBusinessDay } from '../widget/logic'

export interface DayRolloverInput {
  /** 换日复用主进程的变更广播；client 一换就重挂（与 App 原 effect 的依赖相同）。 */
  client: Pick<AppClient, 'subscribe'> | null | undefined
  /** 「今天」被人为钉过（DevPanel / 测试注入）。由 App 初始化、DevPanel 改写；本 hook 只读。 */
  manualToday: RefObject<boolean>
  /** 当前业务日的镜像。由 App 在 render 期间与 syncToday 同一拍写入；本 hook 只读。 */
  todayRef: RefObject<string>
  /** 业务日变了才调（App 传 setTodayOverride）。 */
  onDayChange: (day: string) => void
}

/** 日切校准（1.4.3 修复B，1.4.5 改为本机时区）：业务日跟着本机墙上时间走。
 * 以下时机重新算业务日，变了才 onDayChange（不重复触发渲染）：
 *   · 到下一个本机零点的定时器（按夏令时日的实际间隔）；
 *   · 30s 兜底轮询——睡眠/休眠会把零点定时器整段漏跑；
 *   · visibilitychange 变可见、window focus——恢复时立即校准，不等轮询。
 *   · 主进程换日复用变更广播——隐藏时也立即校准，并按新时区重挂零点定时器。
 * manualToday 钉住的「今天」不动：DevPanel/测试注入优先于墙上时间。
 * 手动选过的 myDaySel 也不在日切时改——「跟随今天」是 myDaySel===null
 * 的派生，用户点过的日期在另一个 state 里，跨零点天然不挪。
 *
 * 从 App 原样搬出：manualToday / todayRef / setTodayOverride 都是稳定引用，
 * 进依赖表不改变重挂时机——仍然只随 client 变化重挂。 */
export function useDayRollover({ client, manualToday, todayRef, onDayChange }: DayRolloverInput): void {
  useEffect(() => {
    if (manualToday.current) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const calibrate = (): void => {
      if (manualToday.current) return
      const t = businessToday()
      if (t !== todayRef.current) onDayChange(t)
    }
    const arm = (): void => {
      timer = setTimeout(() => { calibrate(); arm() }, msToNextBusinessDay(Date.now()))
    }
    const onVis = (): void => { if (document.visibilityState !== 'hidden') calibrate() }
    const onFocus = (): void => calibrate()
    arm()
    const poll = setInterval(calibrate, 30_000)
    const offChange = client?.subscribe(() => {
      calibrate()
      if (timer !== undefined) clearTimeout(timer)
      arm()
    })
    document.addEventListener('visibilitychange', onVis)
    window.addEventListener('focus', onFocus)
    return () => {
      if (timer !== undefined) clearTimeout(timer)
      clearInterval(poll)
      offChange?.()
      document.removeEventListener('visibilitychange', onVis)
      window.removeEventListener('focus', onFocus)
    }
  }, [client, manualToday, todayRef, onDayChange])
}
