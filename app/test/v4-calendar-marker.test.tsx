import { cleanup, render } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest'
import { MydayIndex } from '../src/components/IndexPane'
import { MonthGrid } from '../src/components/DatePanel'
import { setToday } from '../src/lib/date'
import { cs, declared, injectAppCss } from './css-cascade'
import glyphs from './calendar-glyph-metrics.json'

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

afterEach(() => { cleanup(); setToday(null); delete document.documentElement.dataset.theme })

const states = [
  ['普通有事', '2026-10-03', '.d.r:not(.t):not(.on)'],
  ['选中有事', '2026-10-01', '.d.r.on:not(.t)'],
  ['今天有事', '2026-10-01', '.d.r.t:not(.on)'],
  ['今天且选中有事', '2026-10-02', '.d.r.t.on'],
] as const

test.each(['light', 'dark'].flatMap(theme => states.map(state => [theme, ...state])))(
  '%s / %s：侧栏圆点外接框距圆边和居中数字字形至少 1px', (theme, _name, day, selector) => {
  document.documentElement.dataset.theme = theme
  setToday('2026-10-02')
  const { container } = render(<div className="side-ctx">
    <MydayIndex day={day} marked={new Set(['2026-10-01', '2026-10-02'])}
      journal={[]} onDay={() => {}} />
  </div>)
  const button = container.querySelector(selector)!
  const circle = button.querySelector('span')!
  const cellStyle = cs(button)
  const circleStyle = cs(circle)
  // 支持圆点相对于日期格或日期圆定位；旧的贴底定位必须被几何断言抓住。
  const innerDot = cs(circle, '::after')
  const dotInCircle = innerDot.position === 'absolute'
  const dot = dotInCircle ? innerDot : cs(button, '::after')
  expect(dot.content).toMatch(/^(['"])\1$/)
  expect(dot.position).toBe('absolute')
  expect(dot.left).toBe('50%')
  expect(circleStyle.boxSizing).toBe('border-box')
  expect(cellStyle.placeItems).toBe('center')
  expect(circleStyle.alignContent).toBe('center')
  if (dotInCircle) expect(circleStyle.position).toBe('relative')
  expect(px(cellStyle.height)).toBe(28)
  const diameter = px(circleStyle.height)
  expect(px(circleStyle.width)).toBe(diameter)
  const radius = diameter / 2
  const parentHeight = dotInCircle ? diameter : px(cellStyle.height)
  const bottom = parentHeight / 2 - px(dot.bottom)
  const top = bottom - px(dot.height)
  const left = px(dot.marginLeft)
  const right = left + px(dot.width)
  const farthestCorner = Math.max(...[left, right].flatMap(x =>
    [top, bottom].map(y => Math.hypot(x, y))))
  expect(radius - farthestCorner, '侧栏圆点到圆边的安全距离').toBeGreaterThanOrEqual(1)
  // jsdom 不渲染字体：使用本机打包 Chromium 实测的字形，而不是把行框当字形。
  // 字面裁剪后基线更靠上；用未裁剪字体行框的基线作字形底部的保守上界。
  // 所有 1～31、普通/600 字重都检查；交付时再检查真实截图像素，不能只靠 measureText。
  expect(declared(document.documentElement, '--sans').split(',').map(font => font.trim()))
    .toEqual(glyphs.fontFamily.split(',').map(font => font.trim()))
  expect(px(cs(container.querySelector('.mg')!).fontSize)).toBe(glyphs.fontSize)
  const baseline = diameter / 2
    + (glyphs.fontBox.ascent - glyphs.fontBox.descent) / 2 + glyphs.rasterBaselineOffset
  const dotTop = radius + top
  for (const sample of glyphs.samples[button.classList.contains('t') ? '600' : '400']) {
    expect(dotTop - (baseline + sample.descent), `${sample.text} 的字形与圆点间距`).toBeGreaterThanOrEqual(1)
  }
})

test.each(['light', 'dark'].flatMap(theme => [false, true].map(todayDue => [theme, todayDue] as const)))(
  '%s / 今天截止=%s：面板圆点外接框距圆边、今天描圈内沿至少 1px', (theme, todayDue) => {
  document.documentElement.dataset.theme = theme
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
