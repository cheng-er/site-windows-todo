/* v4-opt §10 b4：核对产品 CSS 层叠、令牌定义与现有菜单内容。
 * 布局、var() 解析与系统标题栏另用隔离免安装产物实机验收。 */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import postcss from 'postcss'
import { BatchBar } from '../src/components/BatchBar'
import { FilterPopover } from '../src/components/FilterPopover'
import { ItemMenu } from '../src/components/ItemMenu'
import { ConfirmDialog, Popover } from '../src/components/Popover'
import { ToastStack } from '../src/components/ToastStack'
import { intersects, mockToastGeometry } from './toast-geometry'
import { cs, cssSource, declared, injectAppCss } from './css-cascade'

const noop = () => {}
const batchProps = { count: 2, allDone: false, kinds: { task: 2, issue: 0 }, onStatus: noop, onPriority: noop,
  onMyDay: noop, onDelete: noop, onClear: noop, onSaveTemplate: noop }
let removeCss: () => void
beforeEach(() => { removeCss = injectAppCss() })
afterEach(() => { cleanup(); removeCss(); vi.restoreAllMocks() })

describe('v4 b4 · 弹层与对话框', () => {
  test('B4-C0 产品令牌提供 6 / 10px 圆角（1.4.4 三档，--r-lg 并进 --r-md）与 48px 标题带（1.4.4 B3：40 → 48）', () => {
    expect(declared(document.documentElement, '--r-sm')).toBe('6px')
    expect(declared(document.documentElement, '--r-md')).toBe('10px')
    expect(declared(document.documentElement, '--r-lg')).toBe('var(--r-md)')
    expect(declared(document.documentElement, '--tb-h')).toBe('48px')
  })

  test('B4-C10 筛选弹层外框 = 基座外框（R2：不再 content-box + translate 补偿）', () => {
    const { container } = render(<Popover anchor={new DOMRect(700, 80, 20, 20)} width={300} onClose={noop}>
      <FilterPopover filter={{}} tags={[]} onChange={noop} onSave={noop} onClear={noop} />
    </Popover>)
    /* 旧契约：内容 300 + padding/边框另加、translate -10 补位——这让真实外框
     * 比定位值宽 10 还左移 10，贴边时两边越界。R2 起统一 border-box：
     * 外框就是定位函数量到的 offsetWidth，内容格随它填满。 */
    expect(cs(container.querySelector('.popover')!).boxSizing).toBe('border-box')
    expect(cs(container.querySelector('.popover')!).translate).not.toBe('-10px 0')
    expect(cs(container.querySelector('.filter-pop')!).width).toBe('100%')
  })

  test('B4-C11 启动失败路径的 12px 字体覆盖普通段落', () => {
    const { container } = render(<div className="startup-card"><p className="startup-path">D:\\isolated\\records.db</p></div>)
    expect(cs(container.querySelector('.startup-path')!).font).toBe('12px/1.5 var(--mono)')
    expect(cssSource('app.css')).toMatch(/\.startup-card p\.startup-path \{/)
  })

  test('B4-C1 弹层和菜单绑定 10px 圆角令牌、raise 底与 --shadow（1.4.4 B4：浮起面不另画边框）', () => {
    const { container } = render(<Popover anchor={new DOMRect(40, 80, 20, 20)} onClose={noop}>
      <button>选日期</button>
    </Popover>)
    render(<ItemMenu x={100} y={100} actions={[{ key: 'open', label: '查看详情', run: noop }]} onClose={noop} />)
    for (const el of [container.querySelector('.popover')!, screen.getByRole('menu')]) {
      expect(cs(el).position).toBe('fixed')
      expect(cs(el).borderRadius).toBe('var(--r-md)')
      expect(cs(el).background).toBe('var(--raise)')
      expect(cs(el).border).toBe('')
      expect(cs(el).boxShadow).toBe('var(--shadow)')
    }
    expect(cs(container.querySelector('.popover')!).overflowY).toBe('auto')
    expect(cs(screen.getByRole('menuitem')).height).toBe('30px')
    expect(cssSource('app.css')).toMatch(/\.ctx-item:focus-visible \{ background: var\(--hover\); outline-offset: -2px; \}/)
  })

  test('B4-C2 对话框宽 420、10px 圆角令牌、--shadow、按钮「取消 | 删除」（1.4.4 B4 / N04），遮罩固定从标题带令牌下方开始', () => {
    render(<ConfirmDialog title="删除这条？" onConfirm={noop} onCancel={noop} />)
    const dlg = screen.getByRole('alertdialog')
    expect(cs(dlg).borderRadius).toBe('var(--r-md)')
    expect(cs(dlg).background).toBe('var(--raise)')
    expect(cs(dlg).border).toBe('')
    expect(cs(dlg).boxShadow).toBe('var(--shadow)')
    expect(cs(dlg).width).toBe('min(420px, 100% - 48px)')
    expect(cs(dlg).padding).toBe('24px')
    expect(cs(dlg.parentElement!).background).toBe('var(--scrim)')
    expect(within(dlg).getAllByRole('button').map(b => b.textContent)).toEqual(['取消', '删除'])
    expect(cs(within(dlg).getByRole('button', { name: '取消' })).background).toBe('var(--chip)')
    expect(cs(within(dlg).getByRole('button', { name: '删除' })).background).toBe('var(--red)')
    expect(cs(within(dlg).getByRole('button', { name: '删除' })).color).toBe('var(--onred)')
    expect(cs(within(dlg).getByRole('button', { name: '删除' })).height).toBe('32px')
    expect(cs(dlg.parentElement!).position).toBe('fixed')
    expect(cs(dlg.parentElement!).inset).toBe('var(--tb-h) 0 0 0')
    expect(cs(dlg).animationName).toMatch(/^dlg-in\b/)
    expect(cs(dlg.parentElement!).animationName).toMatch(/^fade-in\b/)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '删除' }))
  })

  test('B4-C3 批量浮条高 40px、raise 底、按钮高 30px，toast 实测避让浮条', () => {
    const layout = mockToastGeometry()
    const view = (selected: boolean) => <div className="app">
      <div className="mainwrap"><div className="sheet">{selected && <BatchBar {...batchProps} />}</div></div>
      <ToastStack><div className="toast">已加到今天：2 条</div></ToastStack>
    </div>
    const { container, rerender } = render(view(false))
    const stack = container.querySelector('.toast-stack')!
    expect(stack.getBoundingClientRect().bottom).toBe(620)
    rerender(view(true))
    const bar = container.querySelector('.bbar')!
    expect(cs(bar).height).toBe('40px')
    expect(cs(bar).bottom).toBe('20px')
    expect(cs(bar).background).toBe('var(--raise)')
    expect(cs(bar).borderRadius).toBe('var(--r-md)')
    expect(cs(bar.querySelector('button')!).height).toBe('30px')
    expect(cs(bar.querySelector('button')!).borderRadius).toBe('var(--r-sm)')
    /* 1.4.4 B4（对标 C3）：删除不再常驻赭红 */
    expect(cs(bar.querySelector('.danger')!).color).toBe('var(--ink)')
    expect(cs(bar).boxShadow).toBe('var(--shadow)')
    expect(cs(bar).border).toBe('')
    expect(intersects(stack.getBoundingClientRect(), layout.bar)).toBe(false)
    expect(layout.bar.top - stack.getBoundingClientRect().bottom).toBe(8)
    fireEvent.click(screen.getByRole('button', { name: '改状态' }))
    expect(cs(screen.getByRole('button', { name: '改状态' })).background).toBe('var(--hover)')
    rerender(view(false))
    expect(stack.getBoundingClientRect().bottom).toBe(620)
  })

  test('B4-C4 toast 前置 16px 勾圈（1.4.4 成功用提示灰），失败为赭红叹号圈，删除旧左色条', () => {
    const { container } = render(<div><div className="toast">成功</div><div className="toast err">失败</div></div>)
    const [ok, err] = [...container.querySelectorAll('.toast')]
    for (const el of [ok!, err!]) {
      expect(cs(el).minHeight).toBe('36px')
      expect(cs(el).borderRadius).toBe('var(--r-md)')
      expect(cs(el).borderLeft).toBe('')
      expect(cs(el).borderLeftColor).toBe('')
      expect(cs(el, '::before').content).toBe('""')
      expect(cs(el, '::before').width).toBe('16px')
      expect(cs(el, '::before').height).toBe('16px')
      expect(cs(el).animationName).toMatch(/^toast-in\b/)
    }
    expect(cs(ok!, '::before').background).toBe('var(--ink3)')
    expect(cs(err!, '::before').background).toBe('var(--red)')
    expect(cs(ok!, '::before').mask).toContain('M8 12.2l2.8 2.6L16.2 9.4')
    expect(cs(err!, '::before').maskImage).toContain('M12 7.5v5.5M12 16.4v.1')
    expect(cs(err!).background).toBe('var(--raise)')
  })

  test.each(['dim', 'viewer'])('B4-C5 %s 打开时标题带三段压暗、禁点，关闭后恢复', overlay => {
    const view = (open: boolean) => <div className="app">
      <div className="tb"><button data-band>筛选</button></div>
      <div className="side-tb"><button data-band>收起侧栏</button></div>
      <div className="detail-host inline"><div className="detail-head"><button data-band>收起详情</button></div></div>
      <div className="detail-host drawer"><div className="detail-head"><button data-drawer>抽屉关闭</button></div></div>
      {open && <div className={overlay} />}
    </div>
    const { container, rerender } = render(view(true))
    for (const el of container.querySelectorAll('[data-band]')) {
      expect(cs(el).opacity).toBe('0.4')
      expect(cs(el).pointerEvents).toBe('none')
    }
    expect(cs(container.querySelector('[data-drawer]')!).opacity).toBe('')
    rerender(view(false))
    for (const el of container.querySelectorAll('[data-band]')) {
      expect(cs(el).opacity).toBe('')
      expect(cs(el).pointerEvents).toBe('')
    }
  })

  test('B4-C6 查看器从标题带下沿开始，颜色与缩放、缩略图尺寸规则保留', () => {
    const { container } = render(<div className="viewer"><div className="viewer-stage"><div className="viewer-pan" /></div>
      <div className="viewer-strip"><button className="strip-item"><div className="photo-image" /></button></div>
    </div>)
    const viewer = container.querySelector('.viewer')!
    expect(cs(viewer).position).toBe('fixed')
    expect(cs(viewer).top).toBe('var(--tb-h)')
    expect(cs(viewer).background).toBe('var(--viewer-bg)')
    expect(cs(container.querySelector('.viewer-stage')!).touchAction).toBe('none')
    expect(cs(container.querySelector('.viewer-pan')!).transformOrigin).toBe('0 0')
    expect(cs(container.querySelector('.strip-item')!).width).toBe('72px')
    expect(cs(container.querySelector('.strip-item')!).height).toBe('56px')
    expect(cs(container.querySelector('.strip-item')!).borderRadius).toBe('var(--r-xs)')
  })

  test('B4-C7 筛选组沿用全局分段轨道与选中格（1.4.4 选中格不再投影）', () => {
    const { container } = render(<FilterPopover filter={{ types: ['WORK_TASK'] }} tags={['方案']} onChange={noop} onSave={noop} onClear={noop} />)
    const pop = container.querySelector('.filter-pop')!
    /* R2 起基座外框即定位宽（border-box），filter-pop 用 100% 填满内容格 */
    expect(cs(pop).width).toBe('100%')
    expect(cs(pop.querySelector('.segment')!).background).toBe('var(--chip)')
    const selected = pop.querySelector('[aria-pressed="true"]')!
    expect(cs(selected).background).toBe('var(--onbg)')
    expect(cs(selected).color).toBe('var(--ink)')
    expect(cs(selected).boxShadow).toBe('none')
    expect(cs(pop.querySelector('.picker-foot')!).margin).toBe('0px')
    expect(cs(pop.querySelector('.picker-note')!).margin).toBe('0px')
  })

  test.each([
    ['改状态', '状态', ['改成跟进中', '改回未处理']],
    ['优先级', '优先级', ['高', '普通']],
  ])('B4-C8 批量 %s 菜单逐项照 1.0.2，不增加快捷键提示', (trigger, title, labels) => {
    render(<BatchBar {...batchProps} />)
    fireEvent.click(screen.getByRole('button', { name: trigger }))
    const menu = screen.getByRole('menu', { name: title })
    expect(within(menu).getAllByRole('menuitem').map(el => el.textContent)).toEqual(labels)
    expect(menu.querySelector('kbd')).toBeNull()
  })

  test('B4-C9 覆盖层声明 no-drag（jsdom 丢弃 Electron 专用属性，直接核对规则）', () => {
    const noDrag = new Set<string>()
    for (const file of ['app.css', 'v3.css']) {
      postcss.parse(cssSource(file)).walkRules(rule => {
        rule.walkDecls('-webkit-app-region', decl => {
          if (decl.value === 'no-drag') rule.selectors.forEach(selector => noDrag.add(selector))
        })
      })
    }
    for (const selector of ['.popover', '.ctx-menu', '.toast-stack', '.viewer', '.popover-backdrop', '.ctx-backdrop', '.dim']) {
      expect(noDrag.has(selector), selector).toBe(true)
    }
  })
})
