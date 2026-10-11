import { cleanup, render } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest'
import { MonthGrid } from '../src/components/DatePanel'
import { setToday } from '../src/lib/date'
import { cs, declared, injectAppCss } from './css-cascade'

let removeCss: () => void
beforeAll(() => { removeCss = injectAppCss() })
afterAll(() => removeCss())

function px(value: string): number {
  if (value.startsWith('var(')) {
    value = declared(document.documentElement, value.slice(4, -1))
  }
  expect(value).toMatch(/^(?:0|\d+(?:\.\d+)?px|-\d+(?:\.\d+)?px)$/)
  return Number.parseFloat(value)
}

afterEach(() => { cleanup(); setToday(null) })

/* 1.4.4 B3：侧栏迷你月历（MydayIndex）撤掉，「侧栏圆点外接框」四个状态的用例随之删除；
 * 日期面板的月历圆点仍按原几何断言检查。 */

test.each([false, true])(
  '今天截止=%s：面板圆点外接框距圆边、今天描圈内沿至少 1px', todayDue => {
  setToday('2026-10-02')
  const { container } = render(<MonthGrid value="2026-10-03" planDate="2026-10-03"
    dueAt={todayDue ? '2026-10-02' : '2026-10-04'} autoFocus={false} onPick={() => {}} />)
  const button = container.querySelector('.cal-day.due:not(.plan)')!
  expect(button.classList.contains('today')).toBe(todayDue)
  const circle = button.querySelector('span')!
  const style = cs(circle)
  const dot = cs(circle, '::after')
  expect(style.position).toBe('relative')
  expect(dot.position).toBe('absolute')
  expect(dot.display).not.toBe('none')
  expect(dot.left).toBe('50%')
  expect(dot.background).toBe('var(--red)')
  const radius = px(style.height) / 2
  expect(px(style.width)).toBe(radius * 2)
  const bottom = radius - px(dot.bottom)
  const top = bottom - px(dot.height)
  const left = px(dot.marginLeft)
  const right = left + px(dot.width)
  const farthestCorner = Math.max(...[left, right].flatMap(x =>
    [top, bottom].map(y => Math.hypot(x, y))))
  expect(radius - farthestCorner, '面板圆点到圆边的安全距离').toBeGreaterThanOrEqual(1)
  if (todayDue) {
    // 读取今天 inset 描圈实际的扩展半径，不把圆外边缘当作描圈内沿。
    const shadow = style.boxShadow.match(/^inset 0 0 0 (\d+(?:\.\d+)?px) /)
    expect(shadow, '今天描圈必须仍在圆内').not.toBeNull()
    expect(radius - px(shadow![1]!) - farthestCorner, '圆点到今天描圈内沿的安全距离')
      .toBeGreaterThanOrEqual(1)
  }
})
