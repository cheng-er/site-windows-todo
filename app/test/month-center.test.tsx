import { render, cleanup } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest'
import { MydayIndex } from '../src/components/IndexPane'
import { MonthGrid } from '../src/components/DatePanel'
import { CalendarView } from '../src/components/CalendarView'
import { setToday } from '../src/lib/date'
import { cs, injectAppCss } from './css-cascade'

let removeCss: () => void
beforeAll(() => { removeCss = injectAppCss() })
afterAll(() => removeCss())
afterEach(() => { cleanup(); setToday(null); delete document.documentElement.dataset.theme })

test.each(['light', 'dark'].flatMap(theme => ['sidebar', 'panel', 'calendar'].map(surface => [theme, surface])))(
  '%s / %s：月历数字不通过内边距让位，所有状态的行框保持居中', (theme, surface) => {
  document.documentElement.dataset.theme = theme
  setToday('2026-10-02')
  const { container } = render(<>
    <div className="side-ctx"><MydayIndex day="2026-10-03" marked={new Set(['2026-10-02', '2026-10-03'])} journal={[]} onDay={() => {}} /></div>
    <MonthGrid value="2026-10-03" planDate="2026-10-03" dueAt="2026-10-04" autoFocus={false} onPick={() => {}} />
    <CalendarView items={[]} selectedId={null} onSelect={() => {}} />
  </>)
  const selectors = surface === 'sidebar'
    ? ['.d.t.r span', '.d.on.r span', '.d.o span', '.d:not(.r):not(.t):not(.on):not(.o) span']
    : surface === 'panel'
      ? ['.cal-day.today span', '.cal-day.plan span', '.cal-day.due span', '.cal-day:not(.today):not(.plan):not(.due) span']
      : ['.calview .cd.t .dn span']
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
