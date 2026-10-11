/* v4 批次 5（b5）· 透明小窗样式回归锁
 *
 * 依据：docs/assets/mockups/v4-opt/v4-规格.md §8 + §10 批次 5；事实源是同目录
 * v4-全套.html 的第 ④ 段（.qc* .rc* .later .mrow .rsec .nrow）。
 *
 * 做法同 css-cascade.ts：把每扇小窗实际加载的样式表按入口顺序注进 jsdom，
 * 断言节点层叠后拿到的声明值。var() 不解析，令牌取值另检查产品 tokens.css。
 * §8 的透明像素检查是实机步骤，归第二段；这里锁样式源与层叠。
 */
import { fireEvent, render } from '@testing-library/react'
import { describe, expect, test } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import postcss from 'postcss'
import { cs } from './css-cascade'

const SRC = join(process.cwd(), 'app', 'src')
const read = (rel: string): string => readFileSync(join(SRC, rel), 'utf8')
const mainConstant = (file: string, name: string): number => {
  const source = readFileSync(join(process.cwd(), 'main/src', file), 'utf8')
  const match = source.match(new RegExp(`export const ${name} = (\\d+)`))
  if (!match) throw new Error(`未找到 ${name}`)
  return Number(match[1])
}
const CAPTURE_BLEED = mainConstant('capture-service.ts', 'CAPTURE_BLEED')
const CARD_BLEED = mainConstant('reminder-service.ts', 'CARD_BLEED')

/** 按给定顺序注入一组样式表，返回撤掉函数 */
const inject = (files: string[]): (() => void) => {
  const el = document.createElement('style')
  el.textContent = files.map(read).join('\n')
  document.head.appendChild(el)
  return () => el.remove()
}

/* 两扇小窗的实际加载顺序：
 * 随手记 capture/main.tsx = tokens → app → v3（v3 开头 @import controls）→ capture.css
 * 提醒卡 reminder/main.tsx = tokens → controls → reminder.css */
const CAPTURE_SHEETS = ['styles/tokens.css', 'styles/app.css', 'styles/controls.css', 'styles/v3.css', 'capture/capture.css']
const REMINDER_SHEETS = ['styles/tokens.css', 'styles/controls.css', 'reminder/reminder.css']

test('r1 单条标题沿用就地编辑边框和对齐内边距，聚焦为墨色', () => {
  const off = inject(CAPTURE_SHEETS)
  try {
    const { container } = render(<div className="qc"><div className="qc-single"><input className="fg-title" /></div></div>)
    const title = container.querySelector('input')!
    expect(cs(title).border).toBe('1px solid transparent')
    expect(cs(title).padding).toBe('6px 8px')
    expect(cs(title).margin).toBe('-7px -9px')
    title.focus(); fireEvent.focus(title)
    expect(cs(title).borderColor).toBe('var(--ink)')
    // 负左 margin + 左边框 + 左 padding = 0，文字与内容左缘对齐。
    const margin = cs(title).margin.split(' ').map(parseFloat)
    const padding = cs(title).padding.split(' ').map(parseFloat)
    expect(margin[1] + parseFloat(cs(title).border) + padding[1]).toBe(0)
  } finally { off() }
})

test('r1 汇总的还有 N 条不受合并卡按钮宽度约束', () => {
  const off = inject(REMINDER_SHEETS)
  try {
    const { container } = render(<div className="rc"><div className="nrow"><span className="tx more">…还有 4 条</span></div></div>)
    expect(cs(container.querySelector('.tx')!).width).toBe('')
    expect(cs(container.querySelector('.tx')!).maxWidth).toBe('')
  } finally { off() }
})

test('r1 稍后槽由内容撑高，首行菜单向下展开', () => {
  const off = inject(REMINDER_SHEETS)
  try {
    const { container } = render(<div className="rc"><div className="action-slot" /><div className="mrows"><div className="row-menu down" /></div></div>)
    const slot = cs(container.querySelector('.action-slot')!)
    expect(slot.height).toBe('')
    expect(slot.minHeight).toBe('60px')
    expect(cs(container.querySelector('.row-menu')!).top).toBe('100%')
    expect(cs(container.querySelector('.row-menu')!).bottom).toBe('auto')
    expect(cs(container.querySelector('.mrows')!).minHeight).toBe('112px')
  } finally { off() }
})

test('r1 组件问题圆点不占标题列，今天选中没有描边', () => {
  const off = inject(['styles/tokens.css', 'widget/widget.css'])
  try {
    const { container } = render(<div className="wdg"><div className="r"><span className="wn" /><span className="wn high" /></div><div className="mg"><button className="d t on"><span /></button><button className="d on"><span /></button></div></div>)
    const dot = cs(container.querySelector('.wn')!)
    expect(dot.position).toBe('absolute')
    expect(dot.left).toBe('-6px')
    expect(Number(dot.opacity)).toBe(.7)
    expect(cs(container.querySelector('.wn.high')!).opacity).toBe('1')
    expect(cs(container.querySelector('.t.on span')!).boxShadow).toBe('')
    expect(cs(container.querySelector('.t.on span')!).background).toBe('var(--sel)')
    expect(cs(container.querySelector('.d.on:not(.t) span')!).boxShadow).toBe('0 0 0 1.5px var(--ink2)')
  } finally { off() }
})

const rulesOf = (file: string) => {
  const out: { sels: string[]; decls: Record<string, string>; media: string }[] = []
  postcss.parse(read(file)).walkRules(r => {
    const decls: Record<string, string> = {}
    r.walkDecls(d => { decls[d.prop] = d.value })
    const parent = r.parent as { type?: string; params?: string }
    out.push({ sels: r.selectors.map(s => s.trim()), decls, media: parent?.type === 'atrule' ? parent.params ?? '' : '' })
  })
  return out
}
/** 某张表里选择器恰为 sel、且写了 prop 的那条规则的声明值 */
const decl = (file: string, sel: string, prop: string): string | undefined =>
  rulesOf(file).find(r => r.sels.includes(sel) && prop in r.decls)?.decls[prop]

describe('§8 卡片外壳：圆角 --r-lg（1.4.4 起指向 --r-md = 10）、--raise 底、--float 投影、1px --fline 边', () => {
  test('产品令牌提供 10px 圆角及浮窗投影（1.4.4 只有浅色一套）', () => {
    expect(decl('styles/tokens.css', ':root', '--r-lg')).toBe('var(--r-md)')
    expect(decl('styles/tokens.css', ':root', '--r-md')).toBe('10px')
    expect(decl('styles/tokens.css', ':root', '--raise')).toBe('#fdfdfb')
    expect(decl('styles/tokens.css', ':root', '--float')).toBeTruthy()
    expect(read('styles/tokens.css')).not.toMatch(/:root\s*\[/)  /* 没有按属性切换的第二套 */
  })

  test('随手记 .qc 层叠结果', () => {
    const off = inject(CAPTURE_SHEETS)
    const { container } = render(<div className="qc" />)
    const qc = container.querySelector('.qc')!
    expect(cs(qc).borderRadius).toBe('var(--r-lg)') /* = --r-md 10px（1.4.4 设计令牌 §4） */
    expect(cs(qc).boxShadow).toBe('var(--float)')
    expect(cs(qc).background).toBe('var(--raise)')
    expect(cs(qc).border).toBe('1px solid var(--fline)')
    off()
  })

  test('提醒卡 .rc 层叠结果', () => {
    const off = inject(REMINDER_SHEETS)
    const { container } = render(<div className="rc" />)
    const rc = container.querySelector('.rc')!
    expect(cs(rc).borderRadius).toBe('var(--r-lg)')
    expect(cs(rc).boxShadow).toBe('var(--float)')
    expect(cs(rc).background).toBe('var(--raise)')
    expect(cs(rc).border).toBe('1px solid var(--fline)')
    off()
  })

  test.each([
    ['qc', CAPTURE_SHEETS, CAPTURE_BLEED], ['qc mode-ask', [...CAPTURE_SHEETS, 'capture/ask/ask.css'], CAPTURE_BLEED], ['rc', REMINDER_SHEETS, CARD_BLEED],
  ] as const)('%s 实际外壳阴影逐侧外扩不能超过 %s 出血', (name, sheets, bleed) => {
    const off = inject([...sheets]), { container } = render(<div className={name} />)
    try {
      const shadow = resolveShadow(cs(container.firstElementChild!).boxShadow)
      const reach = shadowReach(shadow)
      for (const side of ['left', 'right', 'top', 'bottom'] as const) expect(reach[side], `${name} ${side}: ${shadow}`).toBeLessThanOrEqual(bleed)
    } finally { off() }
  })
  test('阴影解析覆盖多层、负偏移、扩展及 inset；越界会算出来', () => {
    expect(shadowReach('0 4px 10px -2px rgba(1,2,3,.2), -3px -2px 5px 1px #000')).toEqual({ left: 9, right: 8, top: 8, bottom: 12 })
    expect(shadowReach('0 0 0 20px #000').bottom).toBe(20)
    expect(shadowReach('inset 0 0 40px #000')).toEqual({ left: 0, right: 0, top: 0, bottom: 0 })
  })
})

describe('§8 圆角外全透明：html / body / #root 无底色，body margin = 出血', () => {
  test('随手记：24px 出血（CAPTURE_BLEED），三层透明', () => {
    const rules = rulesOf('capture/capture.css')
    for (const sel of ['html:has(body.capture-body)', 'body.capture-body', 'body.capture-body #root']) {
      expect(rules.find(r => r.sels.includes(sel))?.decls['background']).toBe('transparent')
    }
    const body = rules.find(r => r.sels.includes('body.capture-body') && 'margin' in r.decls)
    expect(body?.decls['margin']).toBe(`${CAPTURE_BLEED}px`)
    expect(read('capture/CaptureApp.tsx')).toMatch(new RegExp(`const BLEED = ${CAPTURE_BLEED}\\b`))
  })

  test('提醒卡：12px 出血（CARD_BLEED），三层透明', () => {
    const rules = rulesOf('reminder/reminder.css')
    for (const sel of ['html', 'body', '#root']) {
      expect(rules.find(r => r.sels.includes(sel))?.decls['background']).toBe('transparent')
    }
    const body = rules.find(r => r.sels.includes('body') && 'margin' in r.decls)
    expect(body?.decls['margin']).toBe(`${CARD_BLEED}px`)
    expect(read('reminder/ReminderApp.tsx')).toMatch(new RegExp(`const BLEED = ${CARD_BLEED}\\b`))
  })
})

describe('④ 段关键数值：随手记', () => {
  const F = 'capture/capture.css'
  test.each([
    ['.qc .qc-in', 'font', '16px/1.6 var(--sans)'],      /* 1.4.4：17 并进 16（随手记输入） */
    ['.qc .qc-in', 'margin-top', '0'],
    ['.qc-hint', 'font-size', '12px'],
    ['.qc .draft-h', 'font-size', '12px'],
    ['.qc .fg-r', 'grid-template-columns', '64px 1fr'],
    ['.qc .fg .k', 'font-size', '12px'],
    ['.qc .fg .v', 'font-size', '14px'],
    ['.qc .fg .uns', 'border-radius', 'var(--r-xs)'],
    ['.qc .bx', 'width', '16px'], ['.qc .bx', 'border-radius', 'var(--r-xs)'],
    ['.qc .mr', 'gap', '10px'], ['.qc .mr b', 'font-size', '14px'],
    ['.qc .mr-why', 'font-size', '12px'],
    ['.qc-foot', 'font-size', '12px'],
  ])('%s 的 %s = %s', (sel, prop, want) => {
    expect(decl(F, sel, prop), `${sel} { ${prop} }`).toBe(want)
  })


})

describe('④ 段关键数值：提醒卡', () => {
  const F = 'reminder/reminder.css'
  test.each([
    ['.rc-h', 'height', '26px'], ['.rc-h', 'font-size', '12px'],
    ['.rc-h .r button', 'width', '28px'], ['.rc-h .r button', 'border-radius', 'var(--r-sm)'],
    ['.rc .tl', 'font-size', '16px'],                     /* 1.4.4：17 并进 16（提醒卡标题） */
    ['.rc h3.big', 'font', '600 20px/1.35 var(--sans)'], /* 1.4.4：22 并进 20 */
    ['.rc .mnote', 'font-size', '13px'], ['.rc .mnote', 'line-height', '1.6'],
    ['.rc .action-slot', 'min-height', '60px'], ['.rc .meta', 'color', 'var(--ink2)'],
    ['.rc .snooze-menu button', 'height', '28px'], ['.rc .snooze-menu button', 'font-size', '12px'],
    ['.rc .row-menu', 'bottom', '0'],
    ['.mrow', 'gap', '12px'], ['.mrow', 'height', '44px'],
    ['.mrow .at', 'width', '40px'], ['.mrow .at', 'font', '400 12px/1.5 var(--sans)'],
    ['.mrow .t', 'font-size', '14px'], ['.mrow .rowops', 'gap', '4px'],
    ['.rsec', 'margin-top', '12px'], ['.rsec h5', 'font-size', '12px'], ['.rsec h5', 'font-weight', '600'],
    ['.nrow', 'min-height', '32px'], ['.nrow', 'font-size', '14px'],
    ['.nrow .bx', 'width', '15px'], ['.nrow .bx', 'border-radius', 'var(--r-xs)'],
  ])('%s 的 %s = %s', (sel, prop, want) => {
    expect(decl(F, sel, prop), `${sel} { ${prop} }`).toBe(want)
  })
})

describe('保留项：行为性规则一条不许丢（§9.0 精神）', () => {
  test('随手记', () => {
    const rules = rulesOf('capture/capture.css')
    /* 焦点圈 2px 外扩（§7 统一约定；1.4.4 颜色改 --ring，只在 :focus-visible 出现） */
    expect(decl('capture/capture.css', '.qc :focus-visible', 'outline')).toBe('2px solid var(--ring)')
    /* 勾选框按下缩放在「减少动态效果」下关掉 */
    const media = rules.filter(r => /prefers-reduced-motion/.test(r.media))
    expect(media.find(r => r.sels.includes('.qc .bx:active'))?.decls['transform']).toBe('none')
    /* 点开编辑格：就地展开容器 + 焦点圈向内画（圆角容器不裁圈） */
    expect(rules.find(r => r.sels.includes('.qc .fg-edit'))).toBeTruthy()
    expect(decl('capture/capture.css', '.qc .fg-edit :focus-visible', 'outline-offset')).toBe('-2px')
    /* 主输入框是 textarea：复位与只读 / 占位色保留（设计稿画的是 div 的 .ph / .ro） */
    expect(decl('capture/capture.css', '.qc .qc-in', 'resize')).toBe('none')
    expect(decl('capture/capture.css', '.qc .qc-in::placeholder', 'color')).toBe('var(--ink3)')
    expect(decl('capture/capture.css', '.qc .qc-in[readonly]', 'color')).toBe('var(--ink2)')
  })

  test('提醒卡', () => {
    /* 守卫期（弹出 / 得焦 600ms）按钮 disabled 但不压暗——否则每次弹卡整张闪一下 */
    expect(decl('reminder/reminder.css', '.rc button:disabled', 'opacity')).toBe('1')
    /* 全局焦点圈与按钮复位保留 */
    expect(decl('reminder/reminder.css', ':focus-visible', 'outline')).toBe('2px solid var(--ring)')
    expect(decl('reminder/reminder.css', 'body', 'user-select')).toBe('none')
    expect(decl('reminder/reminder.css', '.rc .tl:hover', 'text-decoration')).toBe('underline')
    expect(decl('reminder/reminder.css', '.rc .snooze-menu button:hover', 'background')).toBe('var(--hover)')
    expect(decl('reminder/reminder.css', '.rc .snooze-menu button:active', 'background')).toBe('var(--sel)')
  })
})

test('B6 随手记顶栏标记和键位方框移除，类型/提醒用行尾文字', () => {
  const src = read('capture/CaptureApp.tsx')
  expect(src).not.toMatch(/assets\/eclipse-ring|<kbd>|<RowChips/)
  expect(src).toContain('qc-mode')
  expect(src).toContain('RowSummary')
})

function resolveShadow(raw: string): string {
  let value = raw
  for (let hop = 0; hop < 12 && /var\(/.test(value); hop++) {
    value = value.replace(/var\(--([\w-]+)\)/g, (_, name: string) => {
      const token = decl('styles/tokens.css', ':root', `--${name}`)
      if (!token) throw new Error(`缺少阴影令牌 --${name}`)
      return token
    })
  }
  if (/var\(/.test(value)) throw new Error(`阴影别名未解析：${value}`)
  return value
}
function shadowReach(value: string) {
  const out = { left: 0, right: 0, top: 0, bottom: 0 }
  if (value === 'none') return out
  for (const layer of value.split(/,(?![^()]*\))/)) {
    if (/\binset\b/.test(layer)) continue
    const lengths = layer.replace(/rgba?\([^)]*\)|#[\da-f]+/gi, '').trim().split(/\s+/).map(part => {
      if (!/^-?(?:\d+(?:\.\d+)?|\.\d+)(?:px)?$/.test(part)) throw new Error(`不支持的阴影长度：${part}`)
      return parseFloat(part)
    })
    if (lengths.length < 2 || lengths.length > 4) throw new Error(`不完整的阴影：${layer}`)
    const [x = 0, y = 0, blur = 0, spread = 0] = lengths, r = blur + spread
    out.left = Math.max(out.left, r - x); out.right = Math.max(out.right, r + x)
    out.top = Math.max(out.top, r - y); out.bottom = Math.max(out.bottom, r + y)
  }
  return out
}

 test.each([
  ['capture/capture.css', '.qc input:focus-visible'],
  ['capture/ask/ask.css', '.ask-panel textarea:focus-visible'],
  ['reminder/reminder.css', '.rc :is(input, textarea):focus-visible'],
  ['widget/widget.css', '.wdg :is(input, textarea):focus-visible'],
 ])('B6 %s 的输入聚焦不叠外环', (file, selector) => {
   expect(decl(file, selector, 'outline')).toBe('none')
   expect(decl(file, selector, 'box-shadow')).toBe('none')
 })
 test.each([
  ['capture/capture.css', '.qc :focus-visible'],
  ['capture/ask/ask.css', '.ask-panel button:focus-visible'],
  ['reminder/reminder.css', ':focus-visible'],
  ['widget/widget.css', '.wdg button:focus-visible'],
 ])('B6 %s 的按钮焦点用 ring', (file, selector) => {
   expect(decl(file, selector, 'outline')).toBe('2px solid var(--ring)')
   expect(decl(file, selector, 'outline-offset')).toBe('2px')
   if (file === 'widget/widget.css') {
     expect(decl(file, '.wdg .ql:focus-within', 'mask-image')).toBe('none')
     expect(decl(file, '.wdg .ql:focus-within', '-webkit-mask-image')).toBe('none')
   }
 })
