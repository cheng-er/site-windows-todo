import { hoverValue, expectHoverMotion } from './hover-motion'
/* P1 · 前端质感打磨的回归锁（任务单：docs/history/p1/visual-polish/P1-前端质感打磨-任务单.md）。
 * 编号对应交付说明里的打磨清单（G = 全局 / 公共，S = 单个界面）。
 * 层叠做法见 css-cascade.ts；布局、实际颜色和焦点圈是否被裁，另有实机截图与实机焦点检查。
 * 不依赖真实日期：用到日期的组件一律钉在 2026-09-29。 */
import { fireEvent, render, screen } from '@testing-library/react'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import postcss from 'postcss'
import type { Item } from '../src/types'
import { ItemRow } from '../src/components/ItemRow'
import { MydayHeader } from '../src/components/MydayHeader'
import { TbContext } from '../src/components/TbContext'
import { AllIndex } from '../src/components/IndexPane'
import { RemoteLogin } from '../src/components/RemoteLogin'
import { SettingsView } from '../src/components/SettingsView'
import { FilterPopover } from '../src/components/FilterPopover'
import { PhotoImage } from '../src/components/PhotoImage'
import { setToday } from '../src/lib/date'
import { cs, injectAppCss } from './css-cascade'
import { assertSingleLightTheme, tokenContrast } from './light-tokens'

let removeCss: () => void
beforeAll(() => { removeCss = injectAppCss(); setToday('2026-09-29') })
afterAll(() => { removeCss(); setToday(null) })

const SRC = join(process.cwd(), 'app', 'src')
const read = (rel: string): string => {
  const p = join(SRC, rel)
  if (!existsSync(p)) throw new Error(`缺少样式表 ${rel}`)
  const source = readFileSync(p, 'utf8')
  return source
}
/** 三扇窗口实际加载的全部样式表（shapes.css 是开发期系统形态稿，不进正式界面，照旧豁免） */
const SHEETS = ['styles/tokens.css', 'styles/app.css', 'styles/views.css', 'styles/controls.css', 'styles/v3.css',
  'capture/capture.css', 'reminder/reminder.css']
/** 读样式表；新文件修前还不存在时按空表算，让断言本身（而不是缺文件）去失败 */
const readIf = (rel: string): string => (existsSync(join(SRC, rel)) ? read(rel) : '')
const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '')

const noop = () => {}
const base: Item = {
  id: 'pl-1', type: 'WORK_TASK', status: 'OPEN', text: '打磨测试事项', businessDate: '2026-09-29',
  createdBy: 'pc', createdAtMs: Date.UTC(2026, 8, 29, 3, 0), updatedAtMs: 1, statusUpdatedAtMs: 1,
  photos: [], tags: [], timeline: [], steps: [],
}
const renderRow = (item: Item, extra: { selected?: boolean; checked?: boolean; selecting?: boolean } = {}) => render(
  <div className="sheet">
    <ItemRow item={item} view="all" selected={extra.selected ?? false} pending={false} selecting={extra.selecting ?? false}
      checked={extra.checked ?? false} focusable onSelect={noop} onNavigate={noop} onToggle={noop}
      onCheck={noop} onCheckRange={noop} onEnterMulti={noop} onMenu={noop}
      onFocusRow={noop} onOpenPhoto={noop} />
  </div>,
)

/* ── 令牌与颜色 ─────────────────────────────────────────── */

describe('G9 颜色一律走令牌', () => {
  test('除令牌表外，三扇窗的样式表里没有十六进制色值和 rgb()/hsl()', () => {
    const found: string[] = []
    for (const s of SHEETS.filter(x => x !== 'styles/tokens.css')) {
      const css = stripComments(readIf(s))
      for (const m of css.matchAll(/#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\(/g)) found.push(`${s}: ${m[0]}`)
    }
    expect(found).toEqual([])
  })

  test('组件里的静态样式不写成内联（远程登录、设置、提醒卡、详情、筛选）', () => {
    const files = ['components/RemoteLogin.tsx', 'components/SettingsView.tsx', 'reminder/ReminderApp.tsx',
      'components/DetailPane.tsx', 'components/FilterPopover.tsx',
      /* 整理批 T2-2：SettingsView 的各段拆进 components/settings/，路径跟着搬 */
      ...['Sync', 'Backup', 'Templates', 'Remind', 'Remote', 'Status', 'Advanced', 'Capture', 'Widget']
        .map(s => `components/settings/${s}Section.tsx`),
      'components/settings/ShortcutRow.tsx', 'components/settings/Fold.tsx']
    const found = files.flatMap(f => [...read(f).matchAll(/style=\{\{[^}]*\}\}/g)].map(m => `${f}: ${m[0]}`))
    expect(found).toEqual([])
  })

  test('所有样式令牌都有产品定义（含小窗、公共控件）', () => {
    const all = SHEETS.map(readIf).join('\n')
    const defined = new Set([...all.matchAll(/(--[\w-]+)\s*:/g)].map(m => m[1]))
    const used = new Set([...all.matchAll(/var\((--[\w-]+)\)/g)].map(m => m[1]))
    expect([...used].filter(u => !defined.has(u))).toEqual([])
  })
})

describe('G6 文字对比度（1.4.4 起只有浅色一套）', () => {
  test('tokens.css 只剩浅色一套：没有深色覆盖段', () => {
    expect(() => assertSingleLightTheme()).not.toThrow()
  })
  // 会落字的底：新令牌 + 组件里仍在用的旧名别名（别名解析到同一个值，照样逐个核）。
  const SURFACES = ['bg', 'side', 'raise', 'sel', 'hover', 'chip', 'sheet', 'canvas', 'selbg', 'onbg', 'note']
  test('浅色：--ink3 在会落它的底色上 ≥3:1，--ink2 ≥4.5:1', () => {
    const bad: string[] = []
    for (const s of SURFACES) {
      // onbg 上的辅助计数使用 ink2；下一条组件层叠断言锁住这一前提。
      const ink = s === 'onbg' ? 'ink2' : 'ink3'
      const r3 = tokenContrast(ink, s)
      if (r3 < (s === 'onbg' ? 4.5 : 3)) bad.push(`${ink}/${s}=${r3.toFixed(2)}`)
    }
    for (const s of SURFACES) {
      const r2 = tokenContrast('ink2', s)
      if (r2 < 4.5) bad.push(`ink2/${s}=${r2.toFixed(2)}`)
    }
    expect(bad).toEqual([])
  })

  test('浅色：赭红文字（逾期、严重度高）在会落它的底上 ≥4.5:1（1.4.4 取消状态淡底，红只作文字色）', () => {
    const bad = ['bg', 'side', 'raise', 'sel', 'hover', 'chip']
      .map(s => [s, tokenContrast('red', s)] as const)
      .filter(([, r]) => r < 4.5).map(([s, r]) => `red/${s}=${r.toFixed(2)}`)
    expect(bad).toEqual([])
  })

  test('选中归属格的计数使用 ink2', () => {
    const { container } = render(<div className="side-dom segment"><button aria-pressed="true"><b className="ct">2</b></button></div>)
    expect(cs(container.querySelector('.ct')!).color).toBe('var(--ink2)')
  })

  test('要读的说明句不用 ink3', () => {
    const { container } = render(<div className="sheet">
      <div className="set-row"><div className="set-text"><div className="set-hint">说明</div></div></div>
      <div className="empty-state"><strong>空</strong>说明</div>
      <div className="picker-note">说明</div>
      <div className="chart-note">说明</div>
    </div>)
    for (const sel of ['.set-hint', '.empty-state', '.picker-note', '.chart-note']) {
      expect(cs(container.querySelector(sel)!).color, sel).toMatch(/var\(--(ink2|text-2)\)/)
    }
  })
})

/* ── 公共控件：三扇窗一份 ───────────────────────────────── */

describe('G8 按钮、按键提示、分段选择只写一份', () => {
  const rules = (file: string) => {
    const out: string[] = []
    postcss.parse(read(file)).walkRules(r => { out.push(...r.selectors.map(s => s.trim())) })
    return out
  }
  test('.b / kbd / 分段的基础规则只在 controls.css', () => {
    const owners: Record<string, string[]> = {}
    for (const f of SHEETS) {
      for (const sel of rules(f)) {
        for (const key of ['.b', 'kbd', '.segment', '.sg']) {
          if (sel === key || sel === `.qc ${key}`) (owners[key] ??= []).push(f)
        }
      }
    }
    expect(owners).toEqual({
      '.b': ['styles/controls.css'], 'kbd': ['styles/controls.css'],
      '.segment': ['styles/controls.css'], '.sg': ['styles/controls.css'],
    })
  })

  test('三扇窗都加载 controls.css，且主窗口 / 随手记里它排在 app.css 之后', () => {
    /* 主窗口、随手记经 v3.css 最前面的 @import 带进来；不在入口里单独 import——
     * 三个入口都引的样式会被 Vite 拆进最先加载的公共块、排到 app.css 前面，.tool 会反过来盖住 .b。 */
    const v3 = stripComments(read('styles/v3.css')).trimStart()
    expect(v3.startsWith("@import './controls.css';")).toBe(true)
    expect(read('App.tsx')).not.toMatch(/controls\.css/)
    expect(read('capture/main.tsx')).not.toMatch(/controls\.css/)
    expect(read('capture/main.tsx')).toMatch(/import '\.\.\/styles\/app\.css'\s*\nimport '\.\.\/styles\/v3\.css'/)
    expect(read('reminder/main.tsx')).toMatch(/import '\.\.\/styles\/controls\.css'/)
  })

  test('主按钮悬停 / 按下用混色，不靠 filter 提亮（原深色主题下提亮几乎看不出）', () => {
    const bad: string[] = []
    for (const f of SHEETS) {
      postcss.parse(readIf(f)).walkRules(r => {
        if (!/\.b\b|\.btn\b|\.send\b|\.pri\b/.test(r.selector)) return
        r.walkDecls('filter', d => { if (/brightness/.test(d.value)) bad.push(`${f}: ${r.selector}`) })
      })
    }
    expect(bad).toEqual([])
    const { container } = render(<div><button className="b pri">主</button><button className="b">次</button></div>)
    expect(cs(container.querySelector('.b.pri')!).backgroundColor).toBe('var(--btn)')
  })
})

describe('G7 控件状态齐全', () => {
  const selectors = () => {
    const out = new Set<string>()
    for (const f of SHEETS) postcss.parse(readIf(f)).walkRules(r => { for (const s of r.selectors) out.add(s.trim()) })
    return out
  }
  /* v4 外壳段：.rail/.idx/.top-controls 整组换成 .side/.side-ctx/.tb（§11.1）。
   * 归属切换从 .top-controls .seg 变成 .side-dom（复用 .segment 规则，不另立选择器）；
   * 右上角主题按钮随 §13 D4 撤掉；索引「展开这一栏」换成侧栏的 .ib；
   * 筛选小标从按钮变成 .fb 里的小 ×（本批无交互态，不再断言 hover/active）。 */
  /* 1.4.4 B3：侧栏日志（.je）和迷你月历（.mg .d / .mh .chev）撤掉，从清单里拿掉 */
  test.each([
    '.sn', '.side-ctx .ni',
    '.ib', '.linkish', '.ctx-item',
    '.sheet .log', '.b', '.segment button', '.row-menu', '.rc .snooze-menu button', '.rc-h .r button', '.toggle',
    '.tbb', '.side-sync',
  ])('%s 有悬停和按下两态', sel => {
    const all = selectors()
    expect(all.has(`${sel}:hover`), `${sel}:hover`).toBe(true)
    expect(all.has(`${sel}:active`), `${sel}:active`).toBe(true)
  })

  test('禁用态：索引项、开关、链接按钮看得出来，也点不动', () => {
    const { container } = render(<div>
      {/* v4：索引内容在侧栏的 .side-ctx 段里 */}
      <div className="side-ctx"><button className="ni add" disabled>把当前筛选存成清单</button></div>
      <button className="toggle" disabled><span className="knob" /></button>
      <button className="linkish" disabled>存为清单</button>
    </div>)
    const ni = container.querySelector('.side-ctx .ni')!, tg = container.querySelector('.toggle')!, ln = container.querySelector('.linkish')!
    expect(cs(ni).color).toBe('var(--ink3)')
    expect(cs(tg).opacity).toBe('0.45')
    expect(cs(ln).color).toBe('var(--ink3)')
    for (const el of [ni, tg, ln]) expect(cs(el).cursor).toBe('default')
  })

  test('开关只有一套规则：设置页 .toggle 与找回页 .tg 同一份；禁用不靠内联', () => {
    const css = SHEETS.map(readIf).join('\n')
    expect(css).toMatch(/\.toggle,\s*\.tg\s*\{/)
    render(<SettingsView sync={{
      enabled: true, baseUrl: '', dir: '', user: '', hasPassword: false, intervalMinutes: 2,
      encryptionAvailable: true, passwordUndecryptable: false, dryRunOnly: true, dryRunLocked: true, dryRunLockReason: 'soak',
    }} syncStatus={null} onSyncConfigure={noop} onSyncNow={noop} onExport={noop} templates={[]}
      onTemplateApply={noop} onTemplateDelete={noop} remote={null} onRemoteConfigure={noop} />)
    const sw = screen.getByRole('switch', { name: '暂不向手机发送改动' })
    expect(sw).toBeDisabled()
    expect(sw.getAttribute('style')).toBeNull()
  })

  test('过渡统一用令牌：交互控件的 transition 不写死时长', () => {
    const bad: string[] = []
    for (const f of SHEETS.filter(x => x !== 'styles/tokens.css')) {
      postcss.parse(readIf(f)).walkDecls('transition', d => {
        if (/\d+m?s\b/.test(d.value) && !/var\(/.test(d.value)) bad.push(`${f}: ${d.parent && 'selector' in d.parent ? d.parent.selector : ''} → ${d.value}`)
      })
    }
    expect(bad).toEqual([])
  })
})

/* ── 列表行 ─────────────────────────────────────────────── */

describe('G1 / G2 行尾「⋯」与选中态', () => {
  /* 1.4.4 B3 返工 r1：原「⋯ 左侧渐隐底压住小标」会把行尾压成半个字（终验已知待改第三条）。
   * 改为行尾整段让位：按钮不画渐隐底，按钮出现时行尾补 --acts-w 右内边距、.ms-ao 段整段藏掉。 */
  test('⋯ 不画渐隐底压字；选中行 ⋯ 可见、可点，行尾按按钮宽度让位', () => {
    const { container } = renderRow({ ...base, dueAt: '2026-09-29' }, { selected: true })
    const menu = container.querySelector('.row-menu')!
    expect(cs(menu).boxShadow || 'none').toBe('none')
    expect(cs(menu).opacity).toBe('1')
    expect(cs(menu).pointerEvents).toBe('auto')
    expect(cs(container.querySelector('.row-meta')!).paddingRight).toBe('var(--acts-w, 0px)')
    const plain = renderRow({ ...base, id: 'pl-2' }).container
    expect(cs(plain.querySelector('.row-menu')!).boxShadow || 'none').toBe('none')
    expect(hoverValue(plain.querySelector('.row-menu')!, 'opacity')).toBe('0')
    expectHoverMotion(menu, '--hover-opacity')
    expect(cs(plain.querySelector('.row-meta')!).paddingRight || '0px').toBe('0px')
  })

  test('四象限的悬浮操作钮与 ⋯ 拼成一段，同样不画渐隐底', () => {
    const { container } = render(<div className="sheet"><div className="qrow row"><div className="qops" /><button className="row-menu" /></div></div>)
    const ops = container.querySelector('.qops')!
    expect(cs(ops).right).toBe('32px')
    expect(cs(ops).boxShadow || 'none').toBe('none')
  })

  test('选中 / 勾选行的行尾仍是纯文字：不铺底，逾期只换字色（1.4.4 B3 小标改为文字段）', () => {
    const { container } = renderRow({ ...base, steps: [{ id: 's', text: 'a', done: false }] }, { selected: true })
    const seg = container.querySelector('.row-meta .ms')!
    expect(seg).toHaveTextContent('0/1')
    expect(container.querySelector('.row-meta .c')).toBeNull()
    expect(cs(seg).background || 'none').toMatch(/^(none|transparent)$/)
    expect(cs(seg).color).toBe('var(--ink3)')
    const red = renderRow({ ...base, id: 'pl-3', dueAt: '2026-09-01' }, { checked: true }).container.querySelector('.row-meta .ms.red')!
    expect(cs(red).color).toBe('var(--red)')
    expect(cs(red).background || 'none').toMatch(/^(none|transparent)$/)
  })

  test('选中行拿到焦点仍是选中色（不退回悬停色）', () => {
    const css = SHEETS.map(readIf).join('\n')
    expect(css).toMatch(/\.sheet \.row\[aria-selected="true"\]:focus-within[^{]*\{[^}]*background:\s*var\(--selbg\)/)
  })
})

describe('S2 照片缩略图对齐标题起点', () => {
  test('问题行也按标题起点缩进 29px（1.4.4 B3：去掉类型图标后，勾选框 17 + 间距 12）', () => {
    const { container } = renderRow({ ...base, type: 'SITE_ISSUE', photos: ['photo.png'] })
    expect(container.querySelector('.ty')).toBeNull()
    expect(cs(container.querySelector('.row-thumbs')!).marginLeft).toBe('29px')
  })
})

/* ── 层级、滚动、焦点圈 ─────────────────────────────────── */

describe('G3 / G4 顶栏与层级', () => {
  test('并排详情作为 flex 停靠栏，不再为旧顶栏创建 sticky 层叠上下文', () => {
    const { container } = render(<div className="work"><div className="detail-host inline" /></div>)
    const host = container.querySelector('.detail-host')!
    expect(cs(host).display).toBe('flex')
    expect(cs(host).borderLeft).toBe('1px solid var(--rule)')
    expect(cs(host).position).toBe('')
    expect(cs(host).zIndex).toBe('')
  })

  test('抽屉详情压在标题栏带之上：里面弹出的遮罩能盖住带子', () => {
    const { container } = render(<div className="work"><div className="tb" /><div className="detail-host drawer" /><div className="detail-backdrop" /></div>)
    const tb = container.querySelector('.tb')!, host = container.querySelector('.detail-host')!, bd = container.querySelector('.detail-backdrop')!
    /* v4 §5.4：抽屉与遮罩沿 --tb-h 下沿起，层级在带子之上；带子自己不设 z-index */
    expect(Number(cs(host).zIndex)).toBeGreaterThan(Number(cs(tb).zIndex) || 0)
    expect(Number(cs(bd).zIndex)).toBeGreaterThan(0)
    expect(cs(host).position).toBe('absolute')
  })

  test('标题栏带：整条画布色、底边细线、可拖动，控件单独不可拖', () => {
    const { container } = render(<div className="app"><div className="maincol"><header className="tb"><button /></header></div></div>)
    const tb = container.querySelector('.tb')!
    /* v4 §6.4：顶部的渐隐带（.top-fade）换成标题栏带——整条都是拖动区，控件 no-drag。
     * （-webkit-app-region 是私有属性，jsdom 不暴露给 getPropertyValue，直接断言样式源） */
    expect(cs(tb).borderBottom).toContain('var(--rule)')
    const v3 = read('styles/v3.css')
    expect(v3).toMatch(/\.tb\s*\{[^}]*-webkit-app-region:\s*drag/)
    expect(v3).toMatch(/\.tb button[^{]*\{[^}]*-webkit-app-region:\s*no-drag/)
    /* 渐隐带规则已删 */
    expect(read('App.tsx')).not.toMatch(/className="top-fade"/)
  })
})

describe('G5 焦点圈不被滚动容器边裁掉', () => {
  test('可聚焦控件聚焦滚动时留出焦点圈的位置', () => {
    const { container } = render(<div className="sheet"><button>a</button><input aria-label="b" /><summary>c</summary><a href="#x">d</a></div>)
    for (const el of container.querySelectorAll('button, input, summary, a')) expect(cs(el).scrollMargin, el.tagName).toBe('8px')
  })
  test('列表行不在此列（交给翻页逻辑）', () => {
    const css = SHEETS.map(readIf).join('\n')
    expect(css).toMatch(/:not\(\.row\)/)
  })
})

describe('G11 启动页居中', () => {
  test('检查中 / 启动失败两张页都是网格居中，不被 .app 的 flex 盖掉', () => {
    const { container } = render(<div><div className="app startup-loading" /><div className="app startup-failure" /></div>)
    for (const el of container.querySelectorAll('.app')) {
      expect(cs(el).display).toBe('grid')
      expect(cs(el).placeItems).toBe('center')
    }
  })
})

describe('G12 对话框面板有进场动效，并遵守减少动态', () => {
  test('.dlg 进场 + 减少动态时关掉', () => {
    const { container } = render(<div className="dim"><div className="dlg" /></div>)
    expect(cs(container.querySelector('.dlg')!).animationName).toMatch(/^dlg-in\b/)
    const v3 = read('styles/v3.css')
    const block = v3.slice(v3.indexOf('@media (prefers-reduced-motion: reduce)'))
    expect(block).toContain('.dlg')
  })
})

describe('G10 浮窗阴影装得下出血', () => {
  test('随手记与提醒卡共用 --float', () => {
    expect(read('capture/capture.css')).toMatch(/\.qc \{[^}]*box-shadow: var\(--float\)/)
    expect(read('reminder/reminder.css')).toMatch(/\.rc \{[^}]*box-shadow: var\(--float\)/)
  })
})

/* ── 单个界面 ─────────────────────────────────────────── */

/* S1「我的一天索引月历 24px 圆框」随侧栏月历一起撤掉（1.4.4 B3），用例删除 */

describe('S3 / S4 筛选', () => {
  test('生效的条件胶囊用实底，和「+ 筛选」空按钮分开', () => {
    const { container } = render(<div className="sheet"><div className="frow"><span className="fb on">问题</span><button className="fb dash">筛选</button></div></div>)
    expect(cs(container.querySelector('.fb.on')!).background).toBe('var(--chip)')
  })
  test('筛选弹层「高优先级」用旗标图标，不用文字符号', () => {
    const { container } = render(<FilterPopover filter={{}} tags={[]} onChange={noop} onSave={noop} onClear={noop} />)
    expect(container.textContent).not.toContain('⚑')
    const btn = screen.getByRole('button', { name: /高优先级/ })
    expect(btn.querySelector('svg.i')).toBeTruthy()
  })
})

describe('S5 我的一天视图切换', () => {
  test('标题栏复用分段组件，未选中的四象限仍用次要色', () => {
    const { container } = render(<header className="tb" />)
    render(<TbContext.Provider value={container.querySelector('header')}>
      <MydayHeader view="list" day="2026-09-29" isToday count={0} onView={noop} onBackToday={noop} />
    </TbContext.Provider>)
    const el = screen.getByRole('button', { name: '四象限' })
    expect(el.closest('.segment')).toBeTruthy()
    expect(el).toHaveAttribute('aria-pressed', 'false')
    expect(hoverValue(el, 'color')).toBe('var(--ink2)')
    expectHoverMotion(el, '--hover-ink')
  })
})

describe('S6 / S7 设置', () => {
  const view = () => render(<SettingsView sync={null} syncStatus={null}
    onSyncConfigure={noop} onSyncNow={noop} onExport={vi.fn()} templates={[]} onTemplateApply={noop}
    onTemplateDelete={noop} remote={null} onRemoteConfigure={noop} />)
  test('导出是三个并排按钮，不塞进分段控件', () => {
    view()
    const csv = screen.getByRole('button', { name: 'CSV' })
    expect(csv.closest('.segment')).toBeNull()
    expect(csv).toHaveClass('b')
  })
  test('输入框：高 30、圆角令牌（v4 为 6）、输入底色', () => {
    const { container } = render(<input className="set-input" />)
    const el = container.querySelector('input')!
    expect(cs(el).height).toBe('30px')
    expect(cs(el).borderRadius).toBe('var(--r-sm)')
    expect(cs(el).background).toBe('var(--field)')
  })
})

describe('S9 详情里的输入框聚焦看得见', () => {
  test('标题编辑框、添加步骤输入框聚焦时墨色指示', () => {
    /* 返工 r1 · M1 把底线改成了四处统一的墨色框（详见 r1-M1 那组），这里只锁「聚焦是墨色」 */
    const css = SHEETS.map(readIf).join('\n')
    expect(css).toMatch(/\.detail-host \.detail-title textarea:focus,[^{]*\.detail-host \.step-row input:focus,[^{]*\{[^}]*border-color: var\(--ink\)/)
  })
})

describe('S10 菜单项键盘聚焦与悬停同一个样子', () => {
  test('聚焦项高亮，圈向内画', () => {
    const css = SHEETS.map(readIf).join('\n')
    expect(css).toMatch(/\.ctx-item:focus-visible \{[^}]*background: var\(--hover\)[^}]*outline-offset: -2px/)
  })
})

describe('S11 对话框按钮统一大号', () => {
  test('删除确认框的两个按钮和延期弹窗一样是 .lg', () => {
    expect(read('components/Popover.tsx')).toMatch(/className="b ghost lg"[\s\S]*className="b warn lg"/)
  })
})

describe('S12 远程登录页', () => {
  test('没有内联样式，错误提示走令牌类名，有应用标识', () => {
    const { container } = render(<RemoteLogin onDone={noop} />)
    expect(container.querySelectorAll('[style]')).toHaveLength(0)
    expect(container.querySelector('.remote-login')).toBeTruthy()
    expect(container.querySelector('.remote-login img')).toBeTruthy()
    expect(screen.getByRole('button', { name: '进入' })).toHaveClass('b', 'pri', 'lg')
  })
})

describe('S13 照片查看器', () => {
  test('左右切换是 44px 圆形按钮', () => {
    const { container } = render(<div className="viewer"><button className="viewer-nav prev" /></div>)
    const nav = container.querySelector('.viewer-nav')!
    expect(cs(nav).width).toBe('44px')
    expect(cs(nav).height).toBe('44px')
    expect(cs(nav).borderRadius).toBe('50%')
  })
})

describe('AllIndex 禁用项', () => {
  test('「把当前筛选存成清单」没筛选时是禁用样子', () => {
    const { container } = render(<div className="side-ctx"><AllIndex view="all" savedId={null} counts={{}} saved={[]} onView={noop} onSaved={noop}
      onDeleteSaved={noop} canSaveFilter={false} suggestedName="x" onSaveFilter={noop} /></div>)
    const add = container.querySelector('.ni.add') as HTMLButtonElement
    expect(add.disabled).toBe(true)
    expect(cs(add).color).toBe('var(--ink3)')
  })
})

/* ══ 返工 r1（终验 M1 / A1 / A2 / A3 与「还能更好」1、3、4）══════════════════ */

const rulesOf = (file: string) => {
  const out: { sel: string[]; decls: Record<string, string>; media: string }[] = []
  postcss.parse(readIf(file)).walkRules(r => {
    const decls: Record<string, string> = {}
    r.walkDecls(d => { decls[d.prop] = d.value })
    const parent = r.parent as { type?: string; params?: string }
    out.push({ sel: r.selectors.map(s => s.trim()), decls, media: parent?.type === 'atrule' ? parent.params ?? '' : '' })
  })
  return out
}

describe('r1-M1 就地编辑框：标题、添加步骤、备注、随手记标题格同一套聚焦约定', () => {
  /* 返工 r2 · N1：索引栏「清单命名」框也是就地编辑，归进这一组。
   * v4：索引栏并进侧栏，容器从 .idx 改成 .side-ctx（§11.1）。 */
  const FIELDS = ['.detail-host .detail-title textarea', '.detail-host .step-row input', '.detail-host .note-area', '.qc .fg-title', '.side-ctx .naming input']
  const find = (want: string[]) => rulesOf('styles/controls.css').find(r => want.every(s => r.sel.includes(s)))

  test('controls.css 里一条规则同时管五处：预留透明 1px 边框、圆角 r-sm、文字到框线 ≥6px', () => {
    const base = find([':is(.detail-host .detail-title textarea, .detail-host .step-row input, .side-ctx .naming input)', ':is(.detail-host .note-area, .qc .fg-title)'])
    expect(base, '四个选择器写在同一条规则里').toBeTruthy()
    expect(base!.decls['border']).toBe('1px solid transparent')
    expect(base!.decls['border-radius']).toBe('var(--r-sm)')
    const pad = base!.decls['padding']!.split(/\s+/).map(v => parseFloat(v))
    expect(Math.min(...pad)).toBeGreaterThanOrEqual(6)
  })

  test('聚焦只有一层指示：墨色框 + 输入底色，不再叠全局外圈', () => {
    const focus = find(FIELDS.map(s => `${s}:focus`))
    expect(focus!.decls['border-color']).toBe('var(--ink)')
    expect(focus!.decls['background']).toBe('var(--field)')
    const fv = find(FIELDS.map(s => `${s}:focus-visible`))
    expect(fv!.decls['outline']).toBe('none')
  })

  test('别的样式表不再给这四处另写边框、圆角、内边距或聚焦样式（不会各长一个样）', () => {
    const bad: string[] = []
    for (const f of SHEETS.filter(x => x !== 'styles/controls.css')) {
      for (const r of rulesOf(f)) {
        for (const s of r.sel) {
          const hit = FIELDS.some(t => s === t || s.startsWith(`${t}:`))
          if (!hit) continue
          for (const p of ['border', 'border-color', 'border-bottom', 'border-bottom-color', 'border-radius', 'padding', 'outline'])
            if (p in r.decls) bad.push(`${f}: ${s} { ${p} }`)
        }
      }
    }
    expect(bad).toEqual([])
  })

  test('层叠结果：详情里的三处真拿到这套值（不被 app.css 的旧复位盖掉）', () => {
    const { container } = render(<div className="detail-host">
      <div className="detail-title"><textarea aria-label="t" /></div>
      <div className="step-row"><input aria-label="s" /></div>
      <textarea className="note-area" aria-label="n" />
    </div>)
    for (const el of container.querySelectorAll('textarea, input')) {
      expect(cs(el).borderRadius).toBe('var(--r-sm)')
      expect(cs(el).border).toBe('1px solid transparent')
    }
  })

  test('浅色：墨色框对输入底色、纸页 ≥3:1', () => {
    assertSingleLightTheme()
    for (const bg of ['field', 'sheet']) expect(tokenContrast('ink', bg)).toBeGreaterThanOrEqual(3)
  })
})

describe('r1-A1 带框的普通输入框聚焦只留一层（墨色边），不叠外圈', () => {
  const INPUTS = ['.set-input', '.dlg .ta', '.picker-custom input', '.save-row input']
  test('controls.css 统一规定：聚焦墨色边、:focus-visible 不画外圈', () => {
    const rules = [...rulesOf('styles/controls.css'), ...rulesOf('styles/views.css')]
    const focus = rules.find(r => INPUTS.every(s => r.sel.includes(`${s}:focus`)))
    expect(focus?.decls['border-color']).toBe('var(--ink)')
    for (const input of INPUTS) {
      expect(rules.find(r => r.sel.includes(`${input}:focus-visible`))?.decls['outline']).toBe('none')
    }
  })
  test('约定写进 controls.css 文件头的五态约定', () => {
    const head = read('styles/controls.css').slice(0, 2500)
    expect(head).toMatch(/就地编辑框/)
    expect(head).toMatch(/带框的输入框/)
  })
})

describe('r1-A2 要读的句子、按钮文字不用 ink3', () => {
  test('说明句不用 ink3：找回与轴说明 ink2，轴字号在 S1 档内，延期说明 ink2（1.4.4 取消琥珀）', () => {
    const { container } = render(<div>
      <div className="sheet">
        <div className="si"><span className="si-note">已过截止日</span></div>
        <div className="rsum find-hint">输入关键字</div>
        <div className="qax">紧急<small>今明两天截止</small></div>
        <span className="set-muted">未开启</span>
      </div>
    </div>)
    for (const sel of ['.set-muted']) {
      expect(cs(container.querySelector(sel)!).color, sel).toMatch(/var\(--(ink2|text-2)\)/)
    }
    expect(cs(container.querySelector('.si-note')!).color).toBe('var(--ink2)')
    for (const sel of ['.find-hint', '.qax small']) expect(cs(container.querySelector(sel)!).color).toBe('var(--ink2)')
    expect(cs(container.querySelector('.qax small')!).fontSize).toBe('12px')
  })
})

describe('r1-A3 减少动态：按下缩放也收掉', () => {
  test('主窗口的勾选框、步骤圈；随手记的勾选框', () => {
    const v3 = rulesOf('styles/v3.css').filter(r => /prefers-reduced-motion/.test(r.media))
    for (const s of ['.step-box:active', '.row-box:active']) {
      expect(v3.find(r => r.sel.includes(s))?.decls['transform'], s).toBe('none')
    }
    const cap = rulesOf('capture/capture.css').filter(r => /prefers-reduced-motion/.test(r.media))
    expect(cap.find(r => r.sel.includes('.qc .bx:active'))?.decls['transform']).toBe('none')
  })
})

describe('r1 还能更好 1 / 3 / 4', () => {
  /* 返工 r1：原「⋯ 渐隐至少 22px / 四象限 24px」随渐隐底一起撤掉，改钉「三种浮动操作区都不画渐隐底」 */
  test('⋯、「加到今天」、四象限浮钮都不画渐隐底（行尾让位，不靠底色压字）', () => {
    for (const want of ['.sheet .row-menu', '.sheet .row-acts', '.sheet .qrow .qops']) {
      const shadows = rulesOf('styles/v3.css').filter(x => x.sel.includes(want) && x.decls['box-shadow'])
        .filter(x => !/none/.test(x.decls['box-shadow']!))
      expect(shadows.map(x => x.sel), want).toEqual([])
    }
  })
  /* 返工 r1：悬停 / 行内焦点 / 选中时行尾要给按钮让位——只多一个 padding-right: var(--acts-w)，其余盒子声明不变 */
  test.each([{}, { selected: true }, { checked: true }])('R1 hover / focus-within 只给行尾补让位内边距，其余盒子声明不变 %j', extra => {
    const { container } = renderRow({ ...base, tags: ['施工'], dueAt: '2026-09-29' }, extra)
    const row = container.querySelector('.row')!
    const meta = container.querySelector('.row-meta')!
    const properties = ['width', 'height', 'minWidth', 'maxWidth', 'flex', 'margin', 'marginLeft',
      'marginRight', 'padding', 'paddingLeft', 'paddingRight', 'position', 'left', 'right', 'gap']
    const box = () => Object.fromEntries(properties.filter(p => p !== 'padding' && p !== 'paddingRight').map(prop => [prop, cs(meta)[prop]]))
    const before = box()
    // jsdom 不做悬停布局：仅把状态伪类映射成测试标记，仍匹配真实组件和完整 CSS 层叠。
    const matches = meta.matches.bind(meta)
    const spy = vi.spyOn(meta, 'matches').mockImplementation(selector =>
      matches(selector.replace(/:hover\b/g, '.r1-hover').replace(/:focus-within\b/g, '.r1-focus-within')))
    try {
      for (const state of ['hover', 'focus-within']) {
        row.classList.add(`r1-${state}`)
        expect(box(), state).toEqual(before)
        expect(cs(meta).paddingRight, state).toBe('var(--acts-w, 0px)')
        row.classList.remove(`r1-${state}`)
      }
    } finally {
      spy.mockRestore()
    }
  })
  test('R2 照片加载中仍渲染 img 且透明度为 .35，完成后恢复', () => {
    const { container } = render(<PhotoImage itemId="loading-test" refPath="2026-09-29/原图/loading-test/01.png" index={0} alt="合成照片" />)
    const img = container.querySelector('img')!
    expect(container.querySelector('.photo-loading')).not.toBeNull()
    expect(Number(cs(img).opacity || 1)).toBe(.35)
    fireEvent.load(img)
    expect(container.querySelector('.photo-ready')).not.toBeNull()
    expect(Number(cs(img).opacity || 1)).toBe(1)
  })
  test('选中文字用令牌色，不是系统蓝', () => {
    const r = rulesOf('styles/controls.css').find(x => x.sel.includes('::selection'))
    expect(r?.decls['background']).toBe('var(--mark)')
    expect(r?.decls['color']).toBe('var(--ink)')
  })
  /* 「索引月历悬停正圆」「S6 今天且有记录的圆点」随侧栏月历撤掉（1.4.4 B3），用例删除 */
})

/* ══ 返工 r2（补验 N1：还有两个输入框不在聚焦约定里）════════════════════ */

describe('r2-N1 多选栏「存为模板」名字框：只留一层、圆角 r-sm，聚焦用栏的前景色', () => {
  test('平时透明细框、聚焦换成栏前景色，:focus-visible 不叠外圈', () => {
    const rules = rulesOf('styles/controls.css')
    const base = rules.find(r => r.sel.includes('.bbar .bbar-name input'))
    expect(base?.decls['border-radius']).toBe('var(--r-sm)')
    const pad = base!.decls['padding']!.split(/\s+/).map(v => parseFloat(v))
    expect(Math.max(...pad)).toBeGreaterThanOrEqual(6)
    const focus = rules.find(r => r.sel.includes('.bbar .bbar-name input:focus'))
    expect(focus?.decls['border-color']).toBe('currentColor')
    const fv = rules.find(r => r.sel.includes('.bbar .bbar-name input:focus-visible'))
    expect(fv?.decls['outline']).toBe('none')
  })
  test('v3.css 不再另给它写边框、圆角、内边距（只留一处）', () => {
    const bad = rulesOf('styles/v3.css').filter(r => r.sel.some(s => s.startsWith('.bbar .bbar-name input') || s === '.bbar.compact .bbar-name input'))
      .flatMap(r => ['border', 'border-radius', 'padding', 'outline'].filter(p => p in r.decls).map(p => `${r.sel.join(',')} { ${p} }`))
    expect(bad).toEqual([])
  })
  test('浅色：栏前景色对栏底 ≥3:1（btnfg / btn）', () => {
    assertSingleLightTheme()
    expect(tokenContrast('btnfg', 'btn')).toBeGreaterThanOrEqual(3)
  })
})

describe('r2 筛选「存为清单」输入框平时样子和设置输入框一套（补验建议）', () => {
  test('输入底色、--fieldline 描边、圆角 4（v4；1.4.3 I5 起控件边框考核 3:1）', () => {
    const r = rulesOf('styles/app.css').find(x => x.sel.includes('.save-row input'))
    expect(r?.decls['background']).toBe('var(--field)')
    expect(r?.decls['border']).toBe('1px solid var(--fieldline)')
    expect(r?.decls['border-radius']).toBe('var(--r-xs)')
  })
})

describe('r2 全站输入框清点：每一个输入框 / 文本域都归到一种聚焦约定里', () => {
  /* 组件里每出现一个 <input> / <textarea> 就得在这张表里有名有姓。新加输入框不归类，这条就红。
   * 就地编辑框、带框输入框两组的规则由上面 r1-M1 / r1-A1 / r2-N1 锁；容器画圈的由修复单 7-2 与 r2 F2 的测试锁。 */
  const INVENTORY: Record<string, string[]> = {
    'App.tsx': ['容器画圈：.find-search（找回搜索框）'],
    'capture/CaptureApp.tsx': ['容器即框：.qc-in（随手记主输入，整张小窗就是它的框）', '就地编辑：单条 .qc .fg-title', '就地编辑：多条展开 .qc .fg-title'],
    'components/BatchBar.tsx': ['带框（深色栏）：.bbar .bbar-name input'],
    'components/DelayDialog.tsx': ['带框：.dlg .ta'],
    'components/DetailPane.tsx': ['就地编辑：.detail-title textarea', '就地编辑：.note-area'],
    'components/Steps.tsx': ['就地编辑：.step-row input'],
    'components/FilterPopover.tsx': ['带框：.save-row input'],
    'components/IndexPane.tsx': ['就地编辑：.side-ctx .naming input'],
    'components/ListPane.tsx': ['容器画圈：.newl（新建行）'],
    'components/pickers.tsx': ['带框：.picker-custom input（天数）'],
    'components/DatePanel.tsx': ['带框：.dp-time .ti（提醒钟点）'],
    'components/RemoteLogin.tsx': ['带框：.set-input'],
    /* 整理批 T2-2：原 SettingsView.tsx 的 12 个按段拆进 components/settings/（同步 5、提醒 5、远程 2） */
    'components/settings/SyncSection.tsx': Array(5).fill('带框：.set-input'),
    'components/settings/RemindSection.tsx': Array(5).fill('带框：.set-input'),
    'components/settings/RemoteSection.tsx': Array(2).fill('带框：.set-input'),
    'components/SettingsView.tsx': [],
    /* P2 线 A：AI 一节的输入框都在这个新文件里（添加/编辑两副表单各 4 个） */
    'components/AiSettings.tsx': Array(8).fill('带框：.set-input'),
    /* 1.4.4 B5b：桌面组件 › 外观的不透明度滑杆和「鼠标移上去时恢复不透明」勾选（原生控件，走全局 :focus-visible 圈） */
    'components/SettingsSystem.tsx': ['原生滑杆：.set-range input[type=range]', '原生勾选：.set-check input[type=checkbox]'],
  }
  test('逐个文件数得上', () => {
    const got: Record<string, number> = {}
    for (const f of Object.keys(INVENTORY)) got[f] = (read(f).match(/<(input|textarea)\b/g) ?? []).length
    expect(got).toEqual(Object.fromEntries(Object.entries(INVENTORY).map(([k, v]) => [k, v.length])))
  })
  test('表外的组件文件里没有输入框（开发期的 DevPanel、系统形态稿除外）', () => {
    /* v4：Rail.tsx 随侧栏合并删掉，新文件 Sidebar.tsx 进清点 */
    const files = ['components/BatchBar.tsx', 'components/CalendarView.tsx', 'components/CompletionButton.tsx', 'components/FindView.tsx',
      'components/ItemMenu.tsx', 'components/ItemRow.tsx', 'components/PhotoImage.tsx', 'components/PhotoViewer.tsx', 'components/Popover.tsx',
      'components/QuadView.tsx', 'components/RowMeta.tsx', 'components/Sidebar.tsx', 'components/StatsView.tsx', 'reminder/ReminderApp.tsx']
      .filter(f => !(f in INVENTORY))
    const stray = files.filter(f => /<(input|textarea)\b/.test(read(f)))
    expect(stray).toEqual([])
  })
})
