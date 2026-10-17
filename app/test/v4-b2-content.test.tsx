import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import postcss from 'postcss'
import type { Item } from '../src/types'
import { ItemRow } from '../src/components/ItemRow'
import { setToday } from '../src/lib/date'
import { cs, cssSource, declared, injectAppCss } from './css-cascade'
import { b2Value, resolveProduct } from './v4-b2-css'

let removeCss: () => void
beforeAll(() => { removeCss = injectAppCss(); setToday('2026-09-29') })
afterEach(() => { cleanup(); vi.restoreAllMocks() })
afterAll(() => { removeCss(); setToday(null) })
const base: Item = {
  id: 'b2-row', type: 'WORK_TASK', status: 'OPEN', text: '第一段事项', businessDate: '2026-09-29',
  createdBy: 'pc', createdAtMs: 1, updatedAtMs: 1, statusUpdatedAtMs: 1,
  tags: [], steps: [], photos: [], timeline: [],
}
const noop = () => {}
const row = (item: Item, selected = false, onNavigate = noop, onToggle = noop) => render(
  <div className="sheet"><ItemRow item={item} view="all" selected={selected} pending={false}
    selecting={false} checked={false} focusable onSelect={noop} onNavigate={onNavigate} onToggle={onToggle}
    onCheck={noop} onCheckRange={noop} onEnterMulti={noop} onMenu={noop} onFocusRow={noop} onOpenPhoto={noop} /></div>,
)

/* 1.4.4 B3：间距档去掉 20、加 48（设计令牌 §间距）；主区按 main.html 的 .body 取 24 / 32 */
test.each([1024, 1100, 1101, 1279, 1280, 1440])('M1 %s 宽的内容区左右内边距按最终层叠取 24 / 32', width => {
  const { container } = render(<div className="sheet" />)
  for (const side of ['left', 'right']) {
    expect(declared(container.firstElementChild!, `padding-${side}`, '', width)).toBe(width <= 1279 ? '24px' : '32px')
  }
})

test('S5 主窗口同一上下文里的选择器只定义一次', () => {
  const seen = new Set<string>()
  const duplicates: string[] = []
  for (const file of ['tokens.css', 'app.css', 'views.css', 'controls.css', 'v3.css']) {
    postcss.parse(cssSource(file)).walkRules(rule => {
      const contexts: string[] = []
      for (let parent = rule.parent; parent?.type === 'atrule'; parent = parent.parent) {
        if (parent.name.includes('keyframes')) return
        contexts.unshift(`@${parent.name} ${parent.params}`)
      }
      for (const selector of rule.selectors) {
        const key = `${contexts.join('|')}|${selector}`
        if (seen.has(key)) duplicates.push(`${file}: ${key}`)
        seen.add(key)
      }
    })
  }
  expect(duplicates).toEqual([])
})

/* 1.4.4 B3：行尾不再有小标，全是一段提示灰文字；严重度高的红字排在分类前，状态也是文字段 */
test('S5 行尾全是去底文字段：逾期和严重度高赭红、其余 ink3，选中行也不铺底', () => {
  const { container } = row({ ...base, type: 'SITE_ISSUE', dueAt: '2026-09-28',
    remindAt: '2026-09-30T09:00', tags: ['交接'], severity: 'high', status: 'FOLLOW_UP' }, true)
  expect(container.querySelector('.row-meta .c')).toBeNull()
  const segs = [...container.querySelectorAll<HTMLElement>('.row-meta .ms')]
  expect(segs.map(s => s.textContent)).toEqual(['逾期 1 天', '问题', '严重度高', '跟进中', '#交接'])
  const red = segs.filter(s => s.classList.contains('red'))
  expect(red.map(s => s.textContent)).toEqual(['逾期 1 天', '严重度高'])
  for (const s of segs) {
    expect(cs(s).background || 'none').toMatch(/^(none|transparent)$/)
    expect(cs(s).color).toBe(red.includes(s) ? 'var(--red)' : 'var(--ink3)')
  }
  expect(container.querySelector('.idot.hi')).toBeTruthy()
})

test('S5 只有逾期用赭红：今天截止不红，Enter / 空格仍只打开详情', () => {
  const navigate = vi.fn(), toggle = vi.fn()
  const { container } = row({ ...base, dueAt: '2026-09-29' }, false, navigate, toggle)
  const due = container.querySelector('.row-meta [data-k="due"]')!
  expect(due).toHaveTextContent('今天截止')
  expect(due).not.toHaveClass('red')
  expect(cs(due).color).toBe('var(--ink3)')
  const el = container.querySelector('.row')!
  fireEvent.keyDown(el, { key: 'Enter' })
  fireEvent.keyDown(el, { key: ' ' })
  expect(navigate.mock.calls).toEqual([[base.id], [base.id]])
  expect(toggle).not.toHaveBeenCalled()
})

test('批次 2 列表、按钮别名、分段、问候、KPI 数值匹配规格', () => {
  const { container } = row(base)
  expect(b2Value(container.querySelector('.row')!, 'min-height')).toBe('40px')  /* 1.4.4 B3：行高 40 */
  expect(b2Value(container.querySelector('.row')!, 'border-radius')).toBe('6px')
  expect(b2Value(container.querySelector('.row-title')!, 'font-size')).toBe('14px')
  const { container: other } = render(<div className="sheet">
    <h3 className="group-head">分组</h3><button className="b">按钮</button><button className="btn">旧按钮</button>
    <div className="segment"><button disabled>禁用</button></div><div className="page-head"><h1 className="greet">九月二十九日</h1></div>
    <div className="kpi"><div className="v">12</div></div><aside className="sticky" />
  </div>)
  expect(b2Value(other.querySelector('.group-head')!, 'font')).toMatch(/^600 12px\/1 /)
  for (const b of other.querySelectorAll('.b, .btn')) {
    expect(b2Value(b, 'height')).toBe('30px')
    expect(b2Value(b, 'border-radius')).toBe('6px')
  }
  expect(b2Value(other.querySelector('.segment')!, 'border-radius')).toBe('6px')
  const greetFont = b2Value(other.querySelector('.greet')!, 'font')
  // 1.4.4：宋体栈取消，--serif 指向 --sans；26 档并进 24。B3：大标题 24/600 无衬线（直接写 --sans）
  expect(greetFont).toMatch(/^600 24px\/1\.25 "Segoe UI Variable Text"/)
  expect(greetFont).not.toContain('SimSun')
  expect(greetFont).not.toContain('Noto Serif')
  expect(b2Value(other.querySelector('.kpi .v')!, 'font')).toMatch(/^600 28px\/1\.2 "Segoe UI/)
  expect(cs(other.querySelector('.sticky')!).background).toBe('transparent')
  expect(cs(other.querySelector('.segment button')!).pointerEvents).toBe('none')
})

test('M5 日历格 112/100、日期行 22/20、条目 20/18，和我的一天 dn 不串样式', () => {
  const { container } = render(<div className="sheet"><div className="cd"><div className="dn"><span>29</span></div><button className="ce">条目</button></div></div>)
  expect(cs(container.querySelector('.cd')!).height).toBe('112px')
  expect(cs(container.querySelector('.cd .dn')!).margin).toBe('0px')
  expect(cs(container.querySelector('.cd .dn')!).height).toBe('22px')
  expect(cs(container.querySelector('.ce')!).height).toBe('20px')
  const narrow = new Map<string, string>()
  postcss.parse(cssSource('views.css')).walkAtRules('media', at => {
    if (at.params === '(max-width: 1279px)') at.walkRules(r => r.walkDecls('height', d => { narrow.set(r.selector, d.value) }))
  })
  expect(narrow.get('.cd')).toBe('100px')
  expect(narrow.get('.cd .dn')).toBe('20px')
  expect(narrow.get('.ce')).toBe('18px')
  expect(cssSource('v3.css')).not.toMatch(/(?:^|\n)\.sheet \.dn[\s{]/)
})

test('列表和详情步骤清除旧基础留白，不把 app.css 的 padding 和勾选框偏移带进 v4', () => {
  const { container } = render(<div><div className="sheet"><div className="listpane-rows" /></div>
    <div className="detail-host"><div className="step-row"><button className="step-box" /></div></div></div>)
  expect(cs(container.querySelector('.listpane-rows')!).padding).toBe('0px')
  expect(cs(container.querySelector('.step-row')!).padding).toBe('0px')
  expect(cs(container.querySelector('.step-box')!).marginTop).toBe('0px')
})

test('§9.0 屏外渲染保留，估高改为 40/80（1.4.4 B3 行高 40），焦点取消裁剪和选中优先不变', () => {
  const { container } = row(base)
  const el = container.querySelector('.row')!
  expect(cs(el).contentVisibility).toBe('auto')
  expect(cs(el).containIntrinsicSize).toBe('auto 40px')
  const photo = row({ ...base, id: 'b2-photo', photos: ['photo.png'] }).container.querySelector('.row')!
  expect(cs(photo).containIntrinsicSize).toBe('auto 80px')
  const css = cssSource('v3.css')
  expect(css).toMatch(/\.sheet \.row\[data-item-id\]:focus-within\s*\{\s*content-visibility: visible;/)
  expect(css).toMatch(/\.sheet \.row\[aria-selected="true"\]:focus-within[^}]*background: var\(--selbg\)/)
  /* 1.5.2：悬停单独插值；行内焦点 / 选中 / 勾选立即恢复 opacity 和 pointer-events。 */
  expect(css).toMatch(/\.sheet \.row:hover \.row-menu\s*\{ --hover-opacity: 1; pointer-events: auto; \}/)
  expect(css).toMatch(/\.sheet \.row:focus-within \.row-menu, \.sheet \.row\[aria-selected="true"\] \.row-menu, \.sheet \.row\.checked \.row-menu\s*\{ opacity: 1; pointer-events: auto; \}/)
  // 1.4.4 设计令牌 §7：输入框聚焦只把边框换成 --ink，不再叠外环
  expect(css).toMatch(/\.sheet \.newl:focus-within\s*\{[^}]*border-color: var\(--ink\);/)
  expect(css).toMatch(/\.find-search:focus-within\s*\{\s*border-color: var\(--ink\);\s*\}/)
  expect(css).not.toMatch(/\.(?:newl|find-search)(?::focus-within|:has\([^)]*\))[^{]*\{[^}]*outline/)
  // jsdom 不可靠地匹配 :focus-within；用同优先级的测试类模拟此状态，仍按完整 CSS 层叠。
  const focusStyle = document.createElement('style')
  focusStyle.textContent = css.replaceAll(':focus-within', '.b2-test-focus-within')
  document.head.appendChild(focusStyle)
  try {
    const hit = render(<div className="sheet"><div className="hit b2-test-focus-within" aria-selected="true" /></div>).container.querySelector('.hit')!
    expect(cs(hit).background).toBe('var(--selbg)')
  } finally { focusStyle.remove() }
})

test('§9.0 四象限 qops 保留绝对定位、键盘显示、32px 行高；窄格按行剩余宽度隐藏主按钮（返工 r2 取代整窗 900）', () => {
  const { container } = render(<div className="sheet"><div className="qc4"><div className="row qrow" draggable><div className="row-line" /><div className="qops"><button className="b" /></div></div></div></div>)
  const qrow = container.querySelector('.qrow')!, ops = container.querySelector('.qops')!
  expect(b2Value(qrow, 'min-height')).toBe('32px')
  expect(cs(qrow).cursor).toBe('grab')
  expect(cs(ops).position).toBe('absolute')
  expect(cs(ops).right).toBe('32px')
  /* 返工 r1：不再画渐隐底压住行尾（行尾整段让位）；平时透明且不接指针 */
  expect(cs(ops).boxShadow || 'none').toBe('none')
  // jsdom 不求值注册属性；初始值与真实 Chromium 行为另有覆盖。
  expect(cs(ops).opacity).toBe('var(--hover-opacity)')
  expect(cssSource('controls.css')).toMatch(/@property --hover-opacity\s*\{[^}]*initial-value: 0;/)
  expect(cs(ops).pointerEvents).toBe('none')
  expect(cs(container.querySelector('.qops .b')!).fontSize).toBe('12px')
  const css = cssSource('v3.css')
  expect(css).toMatch(/\.sheet \.qrow:hover \.qops\s*\{ --hover-opacity: 1; pointer-events: auto; \}/)
  expect(css).toMatch(/\.sheet \.qrow:focus-within \.qops, \.sheet \.qrow\[aria-selected="true"\] \.qops\s*\{ opacity: 1; pointer-events: auto; \}/)
  /* 返工 r2 · R2：不再只看整窗宽度；RowMeta 判定整套按钮层放不下时挂 .nopri，主按钮整块藏掉、只留 ⋯ */
  expect(css).not.toMatch(/@media \(max-width: 900px\)\s*\{ \.sheet \.qrow \.qops \.b/)
  expect(css).toMatch(/\.sheet \.row-meta\.nopri ~ \.qops \{ display: none; \}/)
  expect(css).toMatch(/\.sheet \.row-meta\.nopri ~ \.row-acts \.tbb\.tool \{ display: none; \}/)
})

test('M6 骨架 12px/36px 节奏与 pulse 保留，减少动态效果停用，照片提示 12px（1.4.4 取消 11 档）', () => {
  const { container } = render(<div><div className="skeleton"><i /><i /><i /></div><span className="photo-state" /></div>)
  const bar = container.querySelector('.skeleton i')!
  expect(cs(bar).height).toBe('12px')
  expect(cs(bar).margin).toBe('12px 0px 24px')
  expect(cs(bar).animation).toBe('pulse 1.2s ease-in-out infinite')
  expect(cs(container.querySelector('.photo-state')!).fontSize).toBe('12px')
  const reduced: string[] = []
  postcss.parse(cssSource('v3.css')).walkAtRules('media', at => {
    if (at.params === '(prefers-reduced-motion: reduce)') at.walkRules(r => {
      if (r.nodes.some(d => d.type === 'decl' && d.prop === 'animation' && d.value === 'none')) reduced.push(...r.selectors)
    })
  })
  expect(reduced).toContain('.skeleton i')
  expect(cssSource('app.css')).toContain('@keyframes pulse')
})

test('§9.0 行按下/保存/通知、完成和详情动画、读屏文字保留，三类控件禁用态仍阻止指针', () => {
  const app = postcss.parse(cssSource('app.css'))
  const rule = (selector: string) => {
    const values: Record<string, string> = {}
    app.walkRules(r => { if (r.selectors.includes(selector)) r.walkDecls(d => { values[d.prop] = d.value }) })
    return values
  }
  expect(rule('.row')['transition']).toContain('transform var(--motion-fast)')
  expect(rule('.row:active')['transform']).toBe('scale(.995)')
  expect(rule('.row.pending')['opacity']).toBe('.55')
  expect(rule('.row:focus-visible')['z-index']).toBe('1')
  expect(rule('.row:focus-within .row-menu')['opacity']).toBe('1')
  expect(rule('.vh')).toMatchObject({ position: 'absolute', width: '1px', height: '1px', overflow: 'hidden', clip: 'rect(0 0 0 0)' })
  const keyframes: string[] = []
  app.walkAtRules('keyframes', at => { keyframes.push(at.params) })
  expect(keyframes).toEqual(expect.arrayContaining(['completion-pop', 'completion-draw', 'completion-reopen', 'completion-check-out', 'notice-flash', 'pulse', 'detail-enter']))
  const { container } = render(<div><button className="b" disabled /><button className="btn" disabled />
    <div className="segment"><button disabled /></div><button className="toggle" disabled /><button className="tg" disabled /></div>)
  for (const el of container.querySelectorAll('button')) {
    expect(cs(el).opacity).toBe('0.45')
    expect(cs(el).pointerEvents).toBe('none')
    expect(cs(el).cursor).toBe('default')
  }
})

test('本批覆盖的 CSS 字号不含禁用档位，令牌引用只按产品 CSS 解析', () => {
  const bad: string[] = []
  for (const name of ['controls.css', 'views.css', 'v3.css', 'app.css']) {
    postcss.parse(cssSource(name)).walkRules(r => {
      const owned = name === 'controls.css'
        || (name === 'views.css' && /\.(?:calh|cg|cw|cd|ce|kpi|chart|legend|swatch|hbar|wbar|wcol|stats-table|toggle|tg)\b/.test(r.selector))
        || (name === 'app.css' && /\.(?:skeleton|photo-state|photo-retry)\b/.test(r.selector))
        || (name === 'v3.css' && /\.(?:row|row-title|row-meta|row-check|row-box|row-menu|row-flag|ty|frow|fb|newl|greet|eye|lede|h2row|group-head|listpane|sticky|si|logs|log|tag|ph-n|detail-host|find-search|find-filters|rsum|find-empty|notice|hg|hit|qd|qax|qay|qc4|qc-list|qc-empty|qrow|chk-line|chk-box|chk-top|chk-row)\b/.test(r.selector))
      if (!owned) return
      r.walkDecls(d => {
        if (!['font', 'font-size'].includes(d.prop)) return
        const value = resolveProduct(d.value)
        // 1.4.4 档位 12 · 13 · 14 · 16 · 20 · 24 · 28：16 进档，11 / 17 / 22 / 26 / 30 出档
        if (/(?:^|\s)(?:10\.5|11|11\.5|12\.5|13\.5|15|17|22|26|30)px(?=\s|\/|$)/.test(value)) bad.push(`${name}: ${r.selector}: ${value}`)
      })
    })
  }
  expect(bad).toEqual([])
})
