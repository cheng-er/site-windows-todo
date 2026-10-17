import { hoverValue, expectHoverMotion } from './hover-motion'
/* 1.4.4 F2 · 上屏验证次要项的样式回归（次要-5、6、7）
 *
 *   · 次要-5：停靠时详情 ✕ 离窗口控制区（WCO）至少 16px；抽屉不受影响
 *   · 次要-6：日期面板选中值 = --sel 实底 + 墨色字；今天只留细圈；今天被选中只显示实底
 *   · 次要-7：批量条的命中区盖住可见边缘；列表底部留白 = 栏占的高度 + 外扩命中区
 * 随手记底栏（次要-1）在 capture-window，识别括号（次要-2）在 core/test/capture-parse，
 * 步骤拖动（次要-10）在 p144-b2-steps。 */
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { DetailPane } from '../src/components/DetailPane'
import { DatePanel } from '../src/components/DatePanel'
import { BatchBar } from '../src/components/BatchBar'
import { addDays, setToday } from '../src/lib/date'
import type { Item } from '../src/types'
import { declared, injectAppCss } from './css-cascade'

const DAY = '2026-10-14'
const noop = () => {}
let removeCss: () => void
beforeEach(() => { setToday(DAY); removeCss = injectAppCss() })
afterEach(() => { cleanup(); removeCss(); vi.restoreAllMocks() })

const px = (value: string): number => {
  const m = /^(-?\d+(?:\.\d+)?)(?:px)?$/.exec(value.trim())
  if (!m) throw new Error(`不是像素值：${value}`)
  return Number(m[1])
}

describe('次要-5：详情 ✕ 与窗口控制区的间距', () => {
  const item = {
    id: 'f2', type: 'WORK_TASK', status: 'OPEN', text: '复核三层顶板混凝土浇筑记录', businessDate: DAY,
    createdBy: 'pc', createdAtMs: 1, updatedAtMs: 1, statusUpdatedAtMs: 1,
    photos: [], tags: [], timeline: [], steps: [], domain: 'work',
  } as unknown as Item
  const pane = (host: 'inline' | 'drawer') => render(<div className={`detail-host ${host}`}>
    <DetailPane item={item} drafts={new Map()} onPatch={async () => true} onToggle={noop} onStatus={noop}
      onPlanDate={noop} onDomain={noop} onDelete={noop} onOpenPhoto={noop} onClose={noop} onMenu={noop} />
  </div>)

  test('停靠：头部右侧仍让出 --wco-r 之外 ≥16px；收起挪到最左、最右是更多操作', () => {
    const { container } = pane('inline')
    const head = container.querySelector('.detail-head')!
    const close = screen.getByRole('button', { name: '收起详情' })
    /* 收起在头部最左（设计准则修正 ③），右侧最末仍是 .detail-head-actions——
       头部右内边距就是它和系统按钮之间的空隙 */
    expect(head.firstElementChild).toBe(close)
    expect(head.lastElementChild).toHaveClass('detail-head-actions')
    const right = declared(head, 'padding-right')
    const m = /^calc\((\d+)px \+ var\(--wco-r\)\)$/.exec(right)
    expect(m, right).not.toBeNull()
    expect(Number(m![1])).toBeGreaterThanOrEqual(16)
    /* 收起本身照旧（.ib 28px 图标按钮），没换样式 */
    expect(declared(close, 'width')).toBe('28px')
  })

  test('抽屉：不让 WCO、不加大，右内边距仍是 8px', () => {
    const { container } = pane('drawer')
    expect(declared(container.querySelector('.detail-head')!, 'padding-right')).toBe('8px')
  })
})

describe('次要-6：日期面板的选中、今天', () => {
  const cell = (container: HTMLElement, day: string) => container.querySelector<HTMLElement>(`.cal-day[data-day="${day}"]`)!
  const span = (container: HTMLElement, day: string) => cell(container, day).querySelector('span')!

  test('截止模式：选中的截止日用 --sel 实底圆 + 墨色字 600，红点照画；今天只留细圈', () => {
    const due = addDays(DAY, 3)
    const { container } = render(<DatePanel item={{ dueAt: due }} initialMode="due" onCommit={noop} onCancel={noop} />)
    expect(cell(container, due)).toHaveAttribute('aria-selected', 'true')
    const sel = span(container, due)
    expect(declared(sel, 'background')).toBe('var(--sel)')
    expect(declared(sel, 'color')).toBe('var(--ink)')
    expect(declared(sel, 'font-weight')).toBe('600')
    expect(declared(sel, 'box-shadow')).toBe('none')
    expect(declared(sel, 'background', '::after')).toBe('var(--red)')
    /* 今天没被选中：只有细圈，没有实底 */
    expect(cell(container, DAY)).toHaveAttribute('aria-selected', 'false')
    const today = span(container, DAY)
    expect(declared(today, 'box-shadow')).toBe('inset 0 0 0 1px var(--ink3)')
    expect(declared(today, 'background')).not.toBe('var(--sel)')
    /* 其他日子既无底也无圈 */
    const plain = span(container, addDays(DAY, 1))
    expect(hoverValue(plain, 'background')).toBe('transparent')
    expectHoverMotion(plain, '--hover-background')
    expectHoverMotion(sel, '--hover-background')
    expect(declared(plain, 'box-shadow')).toBe('')
  })

  test('今天被选中：只显示实底，不叠细圈（同 B6 M2 组件月历）', () => {
    const { container } = render(<DatePanel item={{ dueAt: DAY }} initialMode="due" onCommit={noop} onCancel={noop} />)
    expect(cell(container, DAY)).toHaveAttribute('aria-selected', 'true')
    const today = span(container, DAY)
    expect(declared(today, 'background')).toBe('var(--sel)')
    expect(declared(today, 'color')).toBe('var(--ink)')
    expect(declared(today, 'box-shadow')).toBe('none')
  })

  test('过去的日子被选中也是墨色字（不是 ink3）', () => {
    const past = addDays(DAY, -2)
    const { container } = render(<DatePanel item={{ dueAt: past }} initialMode="due" onCommit={noop} onCancel={noop} />)
    expect(cell(container, past)).toHaveClass('past')
    expect(declared(span(container, past), 'color')).toBe('var(--ink)')
  })

  test('哪天做的墨色实心圆不被选中样式盖掉：哪天做模式下选中即哪天做，截止模式下也保持实心', () => {
    const plan = addDays(DAY, 2)
    const a = render(<DatePanel item={{ myDayDate: plan }} onCommit={noop} onCancel={noop} />)
    expect(cell(a.container, plan)).toHaveAttribute('aria-selected', 'true')
    expect(declared(span(a.container, plan), 'background')).toBe('var(--btn)')
    expect(declared(span(a.container, plan), 'color')).toBe('var(--btnfg)')
    a.unmount()
    const due = addDays(DAY, 5)
    const b = render(<DatePanel item={{ myDayDate: plan, dueAt: due }} initialMode="due" onCommit={noop} onCancel={noop} />)
    expect(declared(span(b.container, plan), 'background')).toBe('var(--btn)')
    expect(declared(span(b.container, due), 'background')).toBe('var(--sel)')
  })
})

describe('次要-7：批量条的命中区与列表留白', () => {
  const props = { count: 2, allDone: false, kinds: { task: 2, issue: 0 }, onStatus: noop, onPriority: noop,
    onMyDay: noop, onDelete: noop, onClear: noop, onSaveTemplate: noop }

  test('::before 透明层把命中区向外扩，盖住阴影浅环；压在栏内容下面', () => {
    const { container } = render(<div className="sheet"><section className="listpane"><BatchBar {...props} /></section></div>)
    const bar = container.querySelector('.bbar')!
    expect(declared(bar, 'position')).toBe('fixed')   /* ::before 的定位参照就是栏本身 */
    expect(declared(bar, 'content', '::before')).toMatch(/^(''|"")$/)
    expect(declared(bar, 'position', '::before')).toBe('absolute')
    const inset = px(declared(bar, 'inset', '::before'))
    expect(inset).toBeLessThanOrEqual(-1)               /* 至少盖住 --shadow 的 1px 浅环 */
    expect(declared(bar, 'z-index', '::before')).toBe('-1')
    expect(declared(bar, 'background', '::before')).toBe('')
    expect(declared(bar, 'pointer-events', '::before')).toBe('')
  })

  test('列表底部留白 = 栏底距 + 栏高 + 外扩命中区：滚到底时最后一行整行在批量条上方', () => {
    const { container } = render(<div className="sheet"><section className="listpane"><BatchBar {...props} /></section></div>)
    const bar = container.querySelector('.bbar')!
    const spacer = px(declared(container.querySelector('.listpane')!, 'padding-bottom'))
    const footprint = px(declared(bar, 'bottom')) + px(declared(bar, 'height')) - px(declared(bar, 'inset', '::before'))
    expect(spacer).toBeGreaterThanOrEqual(footprint)
  })
})
