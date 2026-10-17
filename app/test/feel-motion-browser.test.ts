import { afterEach, beforeEach, expect, test } from 'vitest'
import { cssSource, declared, injectAppCss } from './css-cascade'
import { expectHoverMotion, hoverValue } from './hover-motion'

// 仅在 jsdom 核对真实 CSS 层叠、状态属性与令牌。实际时长由安全屏外 perf:bench 测量。
let removeCss: () => void
beforeEach(() => {
  removeCss = injectAppCss()
  const simulated = document.createElement('style')
  simulated.id = 'simulated-hover'
  simulated.textContent = ['controls.css', 'app.css', 'v3.css', 'date-panel.css']
    .map(name => cssSource(name).replaceAll(':hover', '.test-hover')).join('\n')
  document.head.appendChild(simulated)
  document.body.innerHTML = `<button id="nav" class="sn">导航</button><div class="side-ctx"><button id="index" class="ni">清单</button></div>
    <div class="segment"><button id="segment">分段</button></div><button id="tool" class="tbb">工具</button>
    <div class="sheet"><div id="row" class="row qrow"><span>事项</span><div id="ops" class="qops">操作</div><button id="menu" class="row-menu">菜单</button></div>
    <div class="find-filters"><button id="filter" class="ch">筛选</button></div><div id="hit" class="hit">搜索结果</div></div>
    <div class="dp-quick"><button id="quick">今天</button></div><div class="dp-cal"><button id="day" class="cal-day"><span id="circle">16</span></button></div>`
})
afterEach(() => { removeCss(); document.getElementById('simulated-hover')?.remove(); document.body.replaceChildren() })

test.each([
  ['nav', 'class', 'on', 'nav', 'var(--side-on)'],
  ['nav', 'aria-current', 'page', 'nav', 'var(--side-on)'],
  ['index', 'class', 'on', 'index', 'var(--side-on)'],
  ['segment', 'aria-pressed', 'true', 'segment', 'var(--onbg)'],
  ['tool', 'aria-pressed', 'true', 'tool', 'var(--selbg)'],
  ['row', 'aria-selected', 'true', 'row', 'var(--selbg)'],
  ['filter', 'class', 'on', 'filter', 'var(--onbg)'],
  ['hit', 'aria-selected', 'true', 'hit', 'var(--selbg)'],
  ['quick', 'aria-pressed', 'true', 'quick', 'var(--sel)'],
  ['day', 'aria-selected', 'true', 'circle', 'var(--sel)'],
])('%s %s：悬停保留 120ms，选中/取消选中不插值，减少动画全部关闭', (id, attr, value, target, selected) => {
  const control = document.getElementById(id!)!, el = document.getElementById(target!)!
  const select = (on: boolean) => {
    if (attr === 'class') control.classList.toggle(value!, on)
    else if (on) control.setAttribute(attr!, value!)
    else control.removeAttribute(attr!)
  }
  for (const hovered of [false, true]) {
    control.classList.toggle('test-hover', hovered)
    const plain = hoverValue(el, 'background')
    expect(plain).not.toBe(selected)
    if (hovered) expect(plain).not.toBe('transparent')
    expectHoverMotion(el, '--hover-background')
    const slot = declared(el, '--hover-background')
    select(true)
    expect(declared(el, 'background')).toBe(selected)
    // 选中只切换直接颜色，插值槽的目标不变；即使仍悬停在旧选中项也不会续播。
    expect(declared(el, '--hover-background')).toBe(slot)
    expectHoverMotion(el, '--hover-background')
    if (declared(el, '--hover-ink')) expectHoverMotion(el, '--hover-ink')
    select(false)
    expect(hoverValue(el, 'background')).toBe(plain)
    expect(declared(el, '--hover-background')).toBe(slot)
  }
})

test.each(['ops', 'menu'])('%s：悬停渐显，当前行的操作立即显出且撤销选择立即恢复', id => {
  const row = document.getElementById('row')!, el = document.getElementById(id)!
  expect(hoverValue(el, 'opacity')).toBe('0')
  expectHoverMotion(el, '--hover-opacity')
  row.classList.add('test-hover')
  expect(hoverValue(el, 'opacity')).toBe('1')
  row.setAttribute('aria-selected', 'true')
  expect(declared(el, 'opacity')).toBe('1')
  row.classList.remove('test-hover')
  expect(declared(el, 'opacity')).toBe('1')
  row.removeAttribute('aria-selected')
  expect(hoverValue(el, 'opacity')).toBe('0')
})

test('详情/抽屉/提示/弹层 120ms，完成 90ms，列表移位 160ms；令牌与动画引用一致', () => {
  const root = document.documentElement
  expect(declared(root, '--motion-state')).toBe('120ms')
  expect(declared(root, '--motion-layout')).toBe('160ms')
  expect(declared(root, '--motion-completion')).toBe('90ms')
  expect(declared(root, '--t-base')).toBe('var(--motion-state) var(--motion-standard)')
  for (const [className, animation, token] of [
    ['motion-detail-enter', 'detail-enter', '--motion-state'],
    ['detail-backdrop', 'fade-in', '--motion-state'],
    ['detail-host drawer', 'drawer-in', '--motion-state'],
    ['toast', 'toast-in', '--t-base'],
    ['dlg', 'dlg-in', '--motion-state'],
    ['popover', 'pop-in', '--t-fast'],
    ['row-box motion-committing', 'completion-pop', '--motion-completion'],
    ['row-box motion-reopening', 'completion-reopen', '--motion-completion'],
  ]) {
    const el = document.createElement('div')
    el.className = className!
    document.body.appendChild(el)
    expect(declared(el, 'animation')).toContain(`${animation} var(${token})`)
  }
  for (const animation of ['completion-draw', 'completion-check-out']) {
    expect(cssSource('app.css')).toContain(`${animation} var(--motion-completion)`)
  }
})
