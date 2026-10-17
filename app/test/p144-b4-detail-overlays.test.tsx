import { hoverValue, expectHoverMotion } from './hover-motion'
/* 1.4.4 B4 · 详情、弹层与对话框
 *
 * 任务单「测试」一节要求给新行为补的回归：
 *   · 详情属性「标签 + 值」两列、不画分隔线、没有分段控件；点值弹出单选，焦点落在当前值，↑↓ 换项
 *   · 截止日行常驻（没设显示「添加截止日」），只有逾期赭红；提醒 / 例外是「哪天做」下面一行小字
 *   · 详情标题 20 + --lh-tight；行高令牌 1.25 / 1.5
 *   · 删除：底栏灰色图标；确认框只留一句
 *   · 对话框、延期框、行菜单、筛选、日期面板的瘦身
 *   · 「之前安排、还没做完的」细线框（opt M8）；date-panel.css 死选择器已删
 *   · B3 复验 r2 遗留：日历混合月的灰点说明（R4）、四象限体检区游走焦点与整页 Tab 停靠（R3） */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { DetailPane } from '../src/components/DetailPane'
import { DelayDialog } from '../src/components/DelayDialog'
import { DatePanel } from '../src/components/DatePanel'
import { FilterPopover } from '../src/components/FilterPopover'
import { ItemMenu } from '../src/components/ItemMenu'
import { CalendarView } from '../src/components/CalendarView'
import { QuadView } from '../src/components/QuadView'
import { addDays, setToday } from '../src/lib/date'
import type { Item } from '../src/types'
import { cs, cssSource, declared, injectAppCss } from './css-cascade'

const DAY = '2026-10-14'
const noop = () => {}
let removeCss: () => void
beforeEach(() => { setToday(DAY); removeCss = injectAppCss() })
afterEach(() => { cleanup(); removeCss(); vi.restoreAllMocks() })

const mk = (patch: Partial<Item> = {}): Item => ({
  id: 'b4', type: 'WORK_TASK', status: 'OPEN', text: '复核三层顶板混凝土浇筑记录', businessDate: DAY,
  createdBy: 'pc', createdAtMs: 1, updatedAtMs: 1, statusUpdatedAtMs: 1,
  photos: [], tags: [], timeline: [], steps: [], domain: 'work', ...patch,
} as Item)

function detail(item: Item, over: Record<string, unknown> = {}) {
  const props = {
    onPatch: vi.fn(async () => true), onToggle: vi.fn(), onStatus: vi.fn(), onPlanDate: vi.fn(), onDomain: vi.fn(),
    onDelete: vi.fn(), onOpenPhoto: vi.fn(), onClose: vi.fn(), onMenu: vi.fn(), drafts: new Map<string, string>(), ...over,
  }
  const view = render(<div className="detail-host inline"><DetailPane item={item} {...props} /></div>)
  return { ...view, props }
}
const labels = (root: ParentNode) => [...root.querySelectorAll('.props .pr .k')].map(k => k.textContent)
const valueOf = (label: string) => screen.getByRole('button', { name: new RegExp(`^${label}：`) })

describe('返工 r1：详情头部、照片与属性弹层', () => {
  test('头部为归属 · 类型纯文字，更多操作交给现有行菜单，收起用面板图标、排在最左', () => {
    const { container, props } = detail(mk())
    const crumb = container.querySelector('.crumb')!
    expect(crumb.textContent).toBe('工程 · 待办')
    expect(crumb.querySelector('svg, b')).toBeNull()
    const more = screen.getByRole('button', { name: '详情更多操作' })
    expect(more).toHaveAttribute('aria-haspopup', 'menu')
    more.focus()
    fireEvent.click(more)
    expect(props.onMenu).toHaveBeenCalledWith(more)
    const close = screen.getByRole('button', { name: '收起详情' })
    /* 收起挪到详情头最左、面包屑之前，图标换成「收起面板」，不再是 × */
    expect(container.querySelector('.detail-head')!.firstElementChild).toBe(close)
    expect(close).toHaveAttribute('title', '收起详情（Esc）')
    expect(close.querySelector('rect')).toHaveAttribute('width', '17')
    expect(close.querySelector('path')).toHaveAttribute('d', 'M14.5 4.5v15')
    close.focus()
    expect(close).toHaveFocus()
    fireEvent.click(close)
    expect(props.onClose).toHaveBeenCalledTimes(1)
  })

  test('问题详情照片在备注前，查看照片仍传原索引', () => {
    const { container, props } = detail(mk({ type: 'SITE_ISSUE', photos: ['one.jpg', 'two.jpg'] }))
    expect([...container.querySelectorAll('.dsec h4')].map(e => e.textContent)).toEqual(['照片· 2', '备注'])
    fireEvent.click(screen.getByRole('button', { name: '查看第 2 张照片' }))
    expect(props.onOpenPhoto).toHaveBeenCalledWith(1)
  })

  test('单选目标 200 且级联最小宽度 200；共享类的重复弹层保留 224', () => {
    detail(mk())
    fireEvent.click(valueOf('状态'))
    const choice = screen.getByRole('dialog')
    expect(choice.style.width).toBe('200px')
    expect(declared(choice, 'min-width')).toBe('200px')
    fireEvent.keyDown(document.body, { key: 'Escape' })
    fireEvent.click(valueOf('重复'))
    const repeat = screen.getByRole('dialog')
    expect(repeat.style.width).toBe('224px')
    expect(declared(repeat, 'min-width')).toBe('200px')
  })
})

describe('详情属性：标签 + 值两列，点值弹出选择', () => {
  test('待办 / 问题的属性顺序照 N01 / N09；没有分段控件、没有行首图标、不画分隔线', () => {
    const { container } = detail(mk())
    expect(labels(container)).toEqual(['状态', '哪天做', '截止日', '优先级', '重复', '归属'])
    const props = container.querySelector('.props')!
    expect(props).toHaveClass('after-steps')
    expect(props.querySelector('.segment')).toBeNull()
    expect(props.querySelector('.pr > svg')).toBeNull()
    expect(cs(props).borderTop).toBe('')
    const row = props.querySelector('.pr')!
    expect(cs(row).display).toBe('grid')
    expect(cs(row).gridTemplateColumns).toBe('72px minmax(0, 1fr)')
    expect(cs(row).borderBottom).toBe('')
    expect(cs(row.querySelector('.k')!).color).toBe('var(--ink3)')
    expect(cs(props).gap).toBe('10px')
    expect(cs(props).marginTop).toBe('20px')
    cleanup()
    const issue = detail(mk({ type: 'SITE_ISSUE', category: '安全', severity: 'high' }))
    expect(labels(issue.container)).toEqual(['状态', '分类', '严重度', '哪天做', '截止日', '优先级', '归属'])
    /* 问题的归属仍是不可点的文字 */
    const domainRow = [...issue.container.querySelectorAll('.pr')].find(r => r.querySelector('.k')!.textContent === '归属')!
    expect(domainRow.querySelector('button')).toBeNull()
    expect(domainRow.textContent).toContain('问题一律归工程')
    /* 记录：只有记录日期和归属，属性区不贴步骤的间距 */
    cleanup()
    const note = detail(mk({ type: 'WORK_NOTE' }))
    expect(labels(note.container)).toEqual(['记录日期', '归属'])
    expect(cs(note.container.querySelector('.props')!).marginTop).toBe('24px')
  })

  test('状态：点值弹出单选，焦点落在当前值，↓ 换项，选定才改状态并收起', () => {
    const { props } = detail(mk({ status: 'OPEN' }))
    const value = valueOf('状态')
    expect(value).toHaveTextContent('未处理')
    expect(value).toHaveAttribute('aria-haspopup', 'dialog')
    fireEvent.click(value)
    expect(value).toHaveAttribute('aria-expanded', 'true')
    const list = screen.getByRole('group', { name: '状态选项' })
    const opts = within(list).getAllByRole('button')
    expect(opts.map(b => b.textContent)).toEqual(['未处理', '跟进中', '已完成'])
    expect(opts[0]).toHaveAttribute('aria-pressed', 'true')
    expect(opts[0]).toHaveFocus()
    expect(props.onStatus).not.toHaveBeenCalled()
    fireEvent.keyDown(opts[0]!, { key: 'ArrowDown' })
    expect(opts[1]).toHaveFocus()
    fireEvent.keyDown(opts[1]!, { key: 'End' })
    expect(opts[2]).toHaveFocus()
    fireEvent.click(opts[1]!)
    expect(props.onStatus).toHaveBeenCalledWith('FOLLOW_UP')
    expect(screen.queryByRole('group', { name: '状态选项' })).toBeNull()
  })

  test('优先级、归属、分类、严重度都走同一个单选弹层，写入口不变', () => {
    const task = detail(mk())
    fireEvent.click(valueOf('优先级'))
    fireEvent.click(within(screen.getByRole('group', { name: '优先级选项' })).getByRole('button', { name: '高' }))
    expect(task.props.onPatch).toHaveBeenCalledWith({ priority: 'high' }, '修改优先级')
    fireEvent.click(valueOf('归属'))
    fireEvent.click(within(screen.getByRole('group', { name: '归属选项' })).getByRole('button', { name: '日常' }))
    expect(task.props.onDomain).toHaveBeenCalledWith('daily')
    cleanup()
    const issue = detail(mk({ type: 'SITE_ISSUE', category: '安全', severity: 'high' }))
    expect(valueOf('严重度').querySelector('.sev-dot.high')).toBeTruthy()
    fireEvent.click(valueOf('严重度'))
    const sev = screen.getByRole('group', { name: '严重度选项' })
    expect(within(sev).getByRole('button', { name: '高' })).toHaveFocus()
    fireEvent.click(within(sev).getByRole('button', { name: '低' }))
    expect(issue.props.onPatch).toHaveBeenCalledWith({ severity: 'low' }, '修改严重度')
    fireEvent.click(valueOf('分类'))
    fireEvent.click(within(screen.getByRole('group', { name: '分类选项' })).getByRole('button', { name: '质量' }))
    expect(issue.props.onPatch).toHaveBeenCalledWith({ category: '质量' }, '修改分类')
  })

  test('截止日行常驻：没设显示灰色「添加截止日」；只有逾期赭红，今天到期不红', () => {
    detail(mk())
    expect(valueOf('截止日')).toHaveTextContent('添加截止日')
    expect(valueOf('截止日')).toHaveClass('mute')
    fireEvent.click(valueOf('截止日'))
    expect(screen.getByRole('dialog', { name: '截止日' })).toBeInTheDocument()
    cleanup()
    detail(mk({ dueAt: DAY }))
    expect(valueOf('截止日')).not.toHaveClass('red')
    cleanup()
    detail(mk({ dueAt: addDays(DAY, -2) }))
    expect(valueOf('截止日')).toHaveClass('red')
    expect(cs(valueOf('截止日')).color).toBe('var(--red)')
  })

  test('提醒、没回应、例外都是「哪天做」下面的一行小字；例外的动作是文字链', () => {
    const { container } = detail(mk({ myDayDate: DAY, remindAt: `${DAY}T09:00:00+08:00` }), { unanswered: true })
    const sub = container.querySelector('.pr .pv small.pr-sub')!
    expect(sub).toHaveTextContent('09:00 提醒，提醒没回应')
    expect(cs(sub).fontSize).toBe('var(--fs-xs)')
    expect(cs(sub).color).toBe('var(--ink3)')
    cleanup()
    const x = detail(mk({ myDayDate: DAY, remindAt: `${addDays(DAY, 1)}T08:00:00+08:00` }))
    const line = x.container.querySelector('small.pr-x')!
    expect(line).toHaveAttribute('role', 'status')
    expect(line.closest('.pr')!.querySelector('.k')).toHaveTextContent('哪天做')
    expect(line).toHaveTextContent('不在这天。')
    const align = within(line as HTMLElement).getByRole('button', { name: '对齐到这天' })
    expect(align).not.toHaveClass('b')
    expect(line.querySelector('svg')).toBeNull()
  })

  test('标题 20 + --lh-tight；行高令牌 1.25 / 1.5；小节 32 间距、小标题 ink3', () => {
    const { container } = detail(mk({ photos: ['a.jpg'] }))
    expect(cs(container.querySelector('.detail-title textarea')!).font).toBe('600 var(--fs-xl)/var(--lh-tight) var(--sans)')
    expect(declared(document.documentElement, '--fs-xl')).toBe('20px')
    expect(declared(document.documentElement, '--lh-tight')).toBe('1.25')
    expect(declared(document.documentElement, '--lh-read')).toBe('1.5')
    const sec = container.querySelector('.dsec')!
    expect(cs(sec).marginTop).toBe('32px')
    expect(cs(sec.querySelector('h4')!).color).toBe('var(--ink3)')
    expect(screen.getByText('照片').closest('h4')).toHaveTextContent('照片· 1')
  })

  test('删除：底栏是灰色图标按钮；确认框只留一句，按钮「取消 | 删除」', () => {
    const { container, props } = detail(mk())
    const del = screen.getByRole('button', { name: '删除' })
    expect(del).toHaveClass('ib', 'detail-del')
    expect(del.textContent).toBe('')
    expect(cs(del).color).toBe('var(--ink3)')
    expect(cs(container.querySelector('.detail-foot')!).borderTop).toBe('0px')
    fireEvent.click(del)
    const dlg = screen.getByRole('alertdialog', { name: '删除这一条？' })
    expect(dlg.querySelector('.sub')!.textContent).toBe('删除后无法撤销，手机端也会同步删除。')
    expect(within(dlg).getAllByRole('button').map(b => b.textContent)).toEqual(['取消', '删除'])
    fireEvent.click(within(dlg).getByRole('button', { name: '删除' }))
    expect(props.onDelete).toHaveBeenCalledTimes(1)
  })
})

describe('弹层与对话框瘦身', () => {
  test('延期框：去掉「1 / 2」编号小节，宽 420；原因门槛不变', () => {
    render(<DelayDialog item={mk({ dueAt: DAY })} req={{ id: 'b4', newDue: addDays(DAY, 3) }} onCancel={noop} onConfirm={noop} />)
    const dlg = screen.getByRole('alertdialog', { name: '往后挪截止日' })
    expect([...dlg.querySelectorAll('.fl b')].map(b => b.textContent)).toEqual(['原因', '挪到哪天'])
    expect(dlg.textContent).not.toMatch(/[12]　/)
    expect(cs(dlg).width).toBe('min(420px, 100% - 48px)')
    expect(dlg.querySelector('.step2')).toHaveAttribute('inert')
    expect(screen.getByRole('button', { name: '确定延期' })).toBeDisabled()
    fireEvent.click(within(dlg).getByRole('button', { name: '天气' }))
    expect(dlg.querySelector('.step2')).not.toHaveAttribute('inert')
    expect(cs(within(dlg).getByRole('button', { name: '天气' })).border).toBe('0px')
    expect(within(dlg).getAllByRole('button').slice(-2).map(b => b.textContent)).toEqual(['取消', '确定延期'])
  })

  test('行菜单：首行不再重复标题，名字只进 aria-label；删除不常驻赭红', () => {
    render(<ItemMenu x={100} y={100} title="复核三层顶板混凝土浇筑记录" onClose={noop}
      actions={[{ key: 'open', label: '查看详情', run: noop }, { key: 'del', label: '删除…', danger: true, run: noop }]} />)
    const menu = screen.getByRole('menu', { name: '复核三层顶板混凝土浇筑记录' })
    expect(menu.querySelector('.ctx-title')).toBeNull()
    expect(menu.textContent).not.toContain('复核三层顶板')
    expect(cs(screen.getByRole('menuitem', { name: '删除…' })).color).toBe('var(--ink)')
  })

  test('筛选：严重度不带彩点、组间不画线、底部说明不垫灰底', () => {
    const { container } = render(<FilterPopover filter={{}} tags={[]} onChange={noop} onSave={noop} onClear={noop} />)
    expect(container.querySelector('.sev-dot')).toBeNull()
    expect(cs(container.querySelector('.filter-group')!).borderBottom).toBe('')
    const note = container.querySelector('.picker-note')!
    expect(cs(note).background).toBe('')
    expect(cs(note).borderTop).toBe('')
  })

  test('日期面板：不画分隔线、快捷格不描边、提示无图标；截止说明只留一句，去掉「切回去」', () => {
    const { container } = render(<DatePanel item={{ myDayDate: DAY, remindAt: `${addDays(DAY, 1)}T08:00:00+08:00` }} onCommit={noop} onCancel={noop} />)
    expect(container.querySelector('.dp-rem svg')).toBeNull()
    expect(cs(container.querySelector('.dp-rem')!).borderTop).toBe('')
    expect(cs(container.querySelector('.dp-foot')!).borderTop).toBe('')
    const quick = container.querySelector('.dp-quick button:not([aria-pressed="true"])')!
    expect(hoverValue(quick, 'background')).toBe('transparent')
    expectHoverMotion(quick, '--hover-background')
    const warn = container.querySelector('.dp-warn.amber')!
    expect(warn.querySelector('svg')).toBeNull()
    expect(cs(warn).background).toBe('')
    expect(screen.getByRole('button', { name: '对齐到这天' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '添加截止日' }).querySelector('svg')).toBeTruthy()
    cleanup()
    const due = render(<DatePanel item={{ myDayDate: DAY, dueAt: addDays(DAY, 3) }} initialMode="due" onCommit={noop} onCancel={noop} />)
    expect(due.container.querySelector('.dp-note')!.textContent).toBe('往后挪或清除截止日，要写延期说明。')
    expect(due.container.textContent).not.toContain('切回去')
    expect(due.container.textContent).not.toContain('自动列进')
    cleanup()
    const fresh = render(<DatePanel item={{}} initialMode="due" onCommit={noop} onCancel={noop} />)
    expect(fresh.container.querySelector('.dp-note')).toBeNull()
  })

  test('死选择器 .side-ctx .mg .d span 已删；「之前安排、还没做完的」收成可展开组头：默认收起、圆点、组头右侧按钮', () => {
    expect(cssSource('date-panel.css')).not.toContain('.side-ctx .mg')
    const { container } = render(<div className="sheet"><section className="carry-grp">
      <h2 className="h2row"><button type="button" className="carry-tog" aria-expanded="false"><svg className="i xs" />之前安排、还没做完的<small className="num">1</small></button>
        <span className="r"><button type="button" className="tbb tool carry-all">都挪到今天</button></span></h2>
      <div className="si"><span className="bx" /><button type="button" className="si-t si-open">旧安排</button></div>
    </section></div>)
    const grp = container.querySelector('.carry-grp')!
    expect(cs(grp).marginTop).toBe('16px')
    const tog = grp.querySelector('.carry-tog')!
    expect(cs(tog).font).toBe('inherit')
    expect(cs(tog).color).toBe('inherit')
    /* 展开箭头：展开态转 90°；组头右侧按钮常规字重 */
    expect(cssSource('v3.css')).toContain('.sheet .carry-tog[aria-expanded="true"] svg.i { transform: rotate(90deg); }')
    expect(cs(grp.querySelector('.carry-all')!).fontWeight).toBe('400')
    expect(cs(grp.querySelector('.bx')!).borderRadius).toBe('50%')
  })
})

describe('B3 复验 r2 · R4：日历的安排灰点说明', () => {
  const hint = '灰点表示有安排，点日期查看当天事项'
  test('混合月（有截止条目又有本月灰点）：单独一行说明', () => {
    const { container } = render(<CalendarView items={[mk({ id: 'd', dueAt: addDays(DAY, 2) }), mk({ id: 'p', myDayDate: addDays(DAY, 4) })]} selectedId={null} onSelect={noop} />)
    expect(container.querySelector('.cal-empty')).toBeNull()
    expect(container.querySelector('.cal-hint')).toHaveTextContent(hint)
  })
  test('只有月外格有灰点：不出说明', () => {
    /* 2026-10 月历从 9/28 周一开格，9/29 是月外格 */
    const { container } = render(<CalendarView items={[mk({ id: 'd', dueAt: addDays(DAY, 2) }), mk({ id: 'p', myDayDate: '2026-09-29' })]} selectedId={null} onSelect={noop} />)
    expect(container.querySelector('.cd.o.pl')).toBeTruthy()
    expect(container.textContent).not.toContain(hint)
  })
  test('空月有灰点：说明在空态里，不重复', () => {
    const { container } = render(<CalendarView items={[mk({ id: 'p', myDayDate: addDays(DAY, 4) })]} selectedId={null} onSelect={noop} />)
    expect(container.querySelector('.cal-empty')).toHaveTextContent(hint)
    expect(container.querySelector('.cal-hint')).toBeNull()
  })
  test('有截止条目、没有灰点：不出说明', () => {
    const { container } = render(<CalendarView items={[mk({ id: 'd', dueAt: addDays(DAY, 2) })]} selectedId={null} onSelect={noop} />)
    expect(container.textContent).not.toContain(hint)
  })
})

describe('B3 复验 r2 · R3：四象限体检建议区游走焦点，整页 Tab 停靠不随条数增长', { timeout: 20_000 }, () => {
  const tabStops = (root: Element) => [...root.querySelectorAll<HTMLElement>('button, [tabindex], input, a[href]')]
    .filter(el => el.tabIndex >= 0 && !(el as HTMLButtonElement).disabled)
  const quadProps = { viewDay: DAY, domain: 'work' as const, pendingIds: new Set<string>(), onSelect: noop, onNavigate: noop,
    onToggle: noop, onMenu: noop, onPriority: noop, onPlan: noop, toast: noop, client: null }
  /* 逾期没排进今天 → 体检「加到今天」；一半是重要、一周内截止、没定哪天做 → 「设哪天做」 */
  const many = (n: number) => Array.from({ length: n }, (_, i) => i % 2
    ? mk({ id: `o${i}`, text: `逾期第 ${i} 条`, dueAt: addDays(DAY, -1 - i) })
    : mk({ id: `u${i}`, text: `重要第 ${i} 条`, priority: 'high', dueAt: addDays(DAY, 3) }))
  const page = (n: number) => render(<div className="sheet"><QuadView items={many(n)} selectedId={null} {...quadProps} /></div>)

  test('收起态与展开态：3 条和 12 条的整页停靠数相同；展开后建议区只有一个当前建议和它的按钮', () => {
    const totals: { closed: number; open: number; chk: number }[] = []
    for (const n of [3, 12]) {
      const { container, unmount } = page(n)
      const root = container.querySelector('.quad-view')!
      const closed = tabStops(root).length
      fireEvent.click(screen.getByRole('button', { name: /看体检/ }))
      const rows = [...container.querySelectorAll<HTMLElement>('.chk-row')]
      expect(rows).toHaveLength(n)
      expect(rows.filter(r => r.tabIndex === 0)).toHaveLength(1)
      const inChk = tabStops(root).filter(el => el.closest('.chk-row'))
      expect(new Set(inChk.map(el => el.closest('.chk-row'))).size).toBe(1)
      totals.push({ closed, open: tabStops(root).length, chk: inChk.length })
      unmount()
    }
    expect(totals[0]).toEqual(totals[1])
    /* 当前建议 = 行入口 + 「设哪天做」+「不用」 */
    expect(totals[0]!.chk).toBe(3)
  })

  test('↑/↓/Home/End 换建议，Tab 入口和按钮跟着换；每颗操作都能聚焦到', () => {
    const { container } = page(4)
    fireEvent.click(screen.getByRole('button', { name: /看体检/ }))
    const rows = () => [...container.querySelectorAll<HTMLElement>('.chk-row')]
    const first = rows()[0]!
    expect(first).toHaveAttribute('role', 'group')
    expect(first.getAttribute('aria-label')).toBeTruthy()
    first.focus()
    for (const b of first.querySelectorAll<HTMLElement>('button')) { expect(b.tabIndex).toBe(0); b.focus(); expect(b).toHaveFocus() }
    fireEvent.keyDown(first.querySelector('button')!, { key: 'ArrowDown' })
    const second = rows()[1]!
    expect(second).toHaveFocus()
    expect(second.tabIndex).toBe(0)
    expect(first.tabIndex).toBe(-1)
    for (const b of first.querySelectorAll<HTMLElement>('button')) expect(b.tabIndex).toBe(-1)
    for (const b of second.querySelectorAll<HTMLElement>('button')) expect(b.tabIndex).toBe(0)
    fireEvent.keyDown(second, { key: 'End' })
    expect(rows()[3]).toHaveFocus()
    fireEvent.keyDown(rows()[3]!, { key: 'Home' })
    expect(rows()[0]).toHaveFocus()
    fireEvent.keyDown(rows()[0]!, { key: 'ArrowUp' })
    expect(rows()[0]).toHaveFocus()
    /* 两种建议的动作都在：逾期「加到今天」、未安排「设哪天做」 */
    const names = rows().flatMap(r => [...r.querySelectorAll('button')].map(b => b.textContent))
    expect(names).toContain('加到今天')
    expect(names).toContain('设哪天做')
  })
})
