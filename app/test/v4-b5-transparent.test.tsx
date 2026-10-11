/* v4 批次 5（b5）· 透明小窗样式回归锁
 *
 * 依据：docs/assets/mockups/v4-opt/v4-规格.md §8 + §10 批次 5；事实源是同目录
 * v4-全套.html 的第 ④ 段（.qc* .rc* .later .mrow .rsec .nrow）。
 *
 * 做法同 css-cascade.ts：把每扇小窗实际加载的样式表按入口顺序注进 jsdom，
 * 断言节点层叠后拿到的声明值。var() 不解析，令牌取值另检查产品 tokens.css。
 * §8 的透明像素检查是实机步骤，归第二段；这里锁样式源与层叠。
 */
import { render } from '@testing-library/react'
import { describe, expect, test } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import postcss from 'postcss'
import { cs } from './css-cascade'

const SRC = join(process.cwd(), 'app', 'src')
const read = (rel: string): string => readFileSync(join(SRC, rel), 'utf8')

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

  test('两张小窗任何规则都不许用 --pop（向外 80px，出血装不下会被窗口边切成硬边）', () => {
    const stripComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '')
    for (const f of ['capture/capture.css', 'reminder/reminder.css']) {
      expect(stripComments(read(f)), f).not.toMatch(/--pop\b/)
    }
  })
})

describe('§8 圆角外全透明：html / body / #root 无底色，body margin = 出血', () => {
  test('随手记：24px 出血（CAPTURE_BLEED），三层透明', () => {
    const rules = rulesOf('capture/capture.css')
    for (const sel of ['html:has(body.capture-body)', 'body.capture-body', 'body.capture-body #root']) {
      expect(rules.find(r => r.sels.includes(sel))?.decls['background']).toBe('transparent')
    }
    const body = rules.find(r => r.sels.includes('body.capture-body') && 'margin' in r.decls)
    expect(body?.decls['margin']).toBe('24px')
  })

  test('提醒卡：12px 出血（CARD_BLEED），三层透明', () => {
    const rules = rulesOf('reminder/reminder.css')
    for (const sel of ['html', 'body', '#root']) {
      expect(rules.find(r => r.sels.includes(sel))?.decls['background']).toBe('transparent')
    }
    const body = rules.find(r => r.sels.includes('body') && 'margin' in r.decls)
    expect(body?.decls['margin']).toBe('12px')
  })
})

describe('④ 段关键数值：随手记', () => {
  const F = 'capture/capture.css'
  test.each([
    ['.qc-h', 'height', '26px'], ['.qc-h', 'font-size', '12px'],
    ['.qc-h img', 'width', '16px'],                       /* 顶栏应用标：设计稿是真图标 img，不是 v3 的色块标 */
    ['.qc-h b', 'font', '600 13px/1 var(--sans)'],        /* §3 宋体收敛清单：.qc-h b 改黑体 */
    ['.qc-h .sg button', 'height', '20px'],
    ['.qc .qc-in', 'font', '16px/1.6 var(--sans)'],      /* 1.4.4：17 并进 16（随手记输入） */
    ['.qc .qc-in', 'margin-top', '8px'],
    ['.qc .send', 'width', '30px'], ['.qc .send', 'height', '30px'],
    ['.qc .send', 'border-radius', 'var(--r-sm)'],        /* = 6px，不再是大圆钮 */
    ['.qc-hint', 'font-size', '12px'],
    ['.qc .draft-h', 'font-size', '12px'],
    ['.qc .fg-r', 'grid-template-columns', '64px 1fr'],
    ['.qc .fg .k', 'font-size', '12px'],
    ['.qc .fg .v', 'font-size', '14px'],
    ['.qc .fg .uns', 'border-radius', 'var(--r-xs)'],
    ['.qc .bx', 'width', '16px'], ['.qc .bx', 'border-radius', 'var(--r-xs)'],
    ['.qc .c', 'height', '20px'], ['.qc .c', 'font-size', '12px'], ['.qc .c', 'border-radius', 'var(--r-xs)'],
    ['.qc .mr', 'gap', '10px'], ['.qc .mr b', 'font-size', '14px'],
    ['.qc .mr-why', 'font-size', '12px'],
    ['.qc-foot', 'font-size', '12px'],
  ])('%s 的 %s = %s', (sel, prop, want) => {
    expect(decl(F, sel, prop), `${sel} { ${prop} }`).toBe(want)
  })

  test('.qc .send 的 chev 图标不再旋转（设计稿画的是正方向 >）', () => {
    expect(rulesOf(F).find(r => r.sels.includes('.qc .send svg'))).toBeUndefined()
  })
})

describe('④ 段关键数值：提醒卡', () => {
  const F = 'reminder/reminder.css'
  test.each([
    ['.rc-h', 'height', '26px'], ['.rc-h', 'font-size', '12px'],
    ['.rc-h .r button', 'width', '28px'], ['.rc-h .r button', 'border-radius', 'var(--r-sm)'],
    ['.rc .tm', 'font', '600 28px/1.15 var(--serif)'],    /* 1.4.4：30 并进 28；--serif 已指向 --sans */
    ['.rc .tl', 'font-size', '16px'],                     /* 1.4.4：17 并进 16（提醒卡标题） */
    ['.rc h3.big', 'font', '600 20px/1.35 var(--serif)'], /* 1.4.4：22 并进 20 */
    ['.rc .mnote', 'font-size', '13px'], ['.rc .mnote', 'line-height', '1.6'],
    ['.rc .mt', 'gap', '4px'], ['.rc .mt', 'margin-top', '8px'],
    ['.rc .acts', 'margin-top', '14px'],
    ['.later', 'gap', '4px'],
    ['.later button', 'height', '48px'], ['.later button', 'font-size', '12px'],
    ['.later button', 'border-radius', 'var(--r-sm)'], ['.later button', 'background', 'var(--raise)'],
    ['.later button', 'border', '1px solid var(--fline)'],
    ['.rc-f', 'font-size', '12px'],
    ['.focus-hint', 'font-size', '12px'],
    ['.mrow', 'gap', '10px'], ['.mrow', 'padding', '8px 0'],
    ['.mrow .at', 'width', '44px'], ['.mrow .at', 'font', '600 14px/1.3 var(--sans)'], /* §3：时间改黑体 */
    ['.mrow .at small', 'font', '400 12px/1.4 var(--sans)'],  /* 1.4.4：取消 11 档 */
    ['.mrow .t', 'font-size', '14px'], ['.mrow .rowops', 'gap', '4px'],
    ['.rsec', 'margin-top', '12px'], ['.rsec h5', 'font-size', '12px'], ['.rsec h5', 'font-weight', '600'],
    ['.nrow', 'min-height', '32px'], ['.nrow', 'font-size', '14px'],
    ['.nrow .bx', 'width', '15px'], ['.nrow .bx', 'border-radius', 'var(--r-xs)'],
    ['.c', 'height', '20px'], ['.c', 'font-size', '12px'], ['.c', 'border-radius', 'var(--r-xs)'],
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
    /* 「在主窗口打开」链接的悬停 / 按下态（设计稿只画了默认态） */
    expect(decl('reminder/reminder.css', '.rc-f .link:hover', 'background')).toBe('var(--hover)')
    expect(decl('reminder/reminder.css', '.rc-f .link:active', 'background')).toBe('var(--selbg)')
    expect(decl('reminder/reminder.css', '.later button:hover', 'background')).toBe('var(--hover)')
    expect(decl('reminder/reminder.css', '.later button:active', 'background')).toBe('var(--selbg)')
  })
})

describe('随手记顶栏标记：换成应用图标 img（设计稿 .qc-h img）', () => {
  test('CaptureApp.tsx 用 eclipse-ring 资产，不再是 .tapp 色块标', () => {
    const src = read('capture/CaptureApp.tsx')
    expect(src).toMatch(/assets\/eclipse-ring-32\.svg/)
    expect(src).not.toMatch(/tapp/)
    expect(read('capture/capture.css')).not.toMatch(/\.tapp\b/)
  })
})
