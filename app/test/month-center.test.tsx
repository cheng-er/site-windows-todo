import { render, cleanup } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest'
import { MonthGrid } from '../src/components/DatePanel'
import { CalendarView } from '../src/components/CalendarView'
import { setToday } from '../src/lib/date'
import { cs, injectAppCss } from './css-cascade'

let removeCss: () => void
beforeAll(() => { removeCss = injectAppCss() })
afterAll(() => removeCss())
afterEach(() => { cleanup(); setToday(null) })

/* 1.4.4 起只有浅色一套：原来按两种主题各跑一遍，现在每个面只跑一遍。
 * 1.4.4 B3：侧栏月历撤掉，sidebar 面删除；日历页日期数字改成可点的按钮（calendar-go 面），同一套居中 */
test.each(['panel', 'calendar', 'calendar-go'])(
  '%s：月历数字不通过内边距让位，所有状态的行框保持居中', surface => {
  setToday('2026-10-02')
  const { container } = render(<>
    <MonthGrid value="2026-10-03" planDate="2026-10-03" dueAt="2026-10-04" autoFocus={false} onPick={() => {}} />
    <CalendarView items={[]} selectedId={null} onSelect={() => {}}
      onOpenDay={surface === 'calendar-go' ? () => {} : undefined} />
  </>)
  const selectors = surface === 'panel'
    ? ['.cal-day.today span', '.cal-day.plan span', '.cal-day.due span', '.cal-day:not(.today):not(.plan):not(.due) span']
    : surface === 'calendar'
      ? ['.calview .cd.t .dn span']
      : ['.calview .cd.t .dn-go span', '.calview .cd:not(.t):not(.o) .dn-go span', '.calview .cd.o .dn-go span']
  for (const selector of selectors) {
    const circle = container.querySelector(selector)!
    expect(circle, selector).not.toBeNull()
    const style = cs(circle)
    expect(style.paddingBottom || '0', selector).toMatch(/^0(?:px)?$/)
    expect(style.paddingTop || '0', selector).toMatch(/^0(?:px)?$/)
    expect(style.lineHeight, selector).toBe('1')
    expect(style.display, selector).toBe('block')
    expect(style.textAlign, selector).toBe('center')
    expect(style.alignContent, selector).toBe('center')
    expect(style.textBoxTrim, selector).toBe('trim-both')
    expect(style.textBoxEdge, selector).toBe('cap alphabetic')
    expect(style.textIndent, selector).toBe('var(--month-text-indent)')
  }
})
