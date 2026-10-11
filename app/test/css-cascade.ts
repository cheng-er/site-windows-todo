/* 前端显示修复的测试工具：在 jsdom 里自己做一遍层叠。
 *
 * jsdom 不做真实布局，也不算 SVG 的 fill/stroke、不展开 background / animation 简写，
 * 所以这里把应用的五张样式表按 App.tsx 的顺序注入文档，对真实组件渲染出的节点，
 * 找出所有命中的规则，按「优先级 → 先后」取胜出的声明值（不解析 var()）。
 * 锁的是「这个节点最终拿到的值」，不是「样式源里有没有这行字」：
 * 选择器写错、被更高优先级的规则盖掉，都会失败。
 * 可显式传入视口宽度以检查宽度媒体查询；:hover 等伪类在 jsdom 里不命中。 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/* controls.css：按钮 / 按键提示 / 分段从 v3.css 挪出来三扇窗共用（打磨 G8），顺序照 App.tsx 的 import */
const SHEETS = ['tokens.css', 'app.css', 'views.css', 'controls.css', 'v3.css', 'date-panel.css', 'steps.css']
export const cssSource = (name: string): string =>
  readFileSync(join(process.cwd(), 'app', 'src', 'styles', name), 'utf8')

/** 注入五张样式表，返回撤掉的函数 */
export function injectAppCss(): () => void {
  const el = document.createElement('style')
  el.textContent = SHEETS.map(cssSource).join('\n')
  document.head.appendChild(el)
  return () => el.remove()
}

type Spec = [number, number, number]
/** 只拆最外层逗号，保留 :has() / :is() 内的选择器列表。 */
const selectors = (list: string): string[] => {
  let depth = 0
  let start = 0
  const result: string[] = []
  for (let i = 0; i < list.length; i++) {
    if (list[i] === '(' || list[i] === '[') depth++
    if (list[i] === ')' || list[i] === ']') depth--
    if (list[i] === ',' && depth === 0) { result.push(list.slice(start, i).trim()); start = i + 1 }
  }
  result.push(list.slice(start).trim())
  return result
}
/** 优先级 [id, class/属性/伪类, 类型]；本项目的函数伪类没有嵌套。 */
const specificity = (sel: string): Spec => {
  let s = sel.replace(/::[\w-]+/g, ' ')
  const inner: Spec[] = []
  s = s.replace(/:(not|has|is|where)\(([^()]*)\)/g, (_, kind: string, x: string) => {
    if (kind !== 'where') inner.push(selectors(x).map(specificity).reduce<Spec>((a, b) => cmp(a, b) >= 0 ? a : b, [0, 0, 0]))
    return ' '
  })
  const ids = (s.match(/#[\w-]+/g) ?? []).length
  const cls = (s.match(/\.[\w-]+|\[[^\]]*\]|:[\w-]+/g) ?? []).length
  const types = (s.replace(/\[[^\]]*\]/g, ' ').match(/(^|[\s>+~])[a-zA-Z][\w-]*/g) ?? []).length
  return inner.reduce<Spec>((a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]], [ids, cls, types + (sel.match(/::[\w-]+/g) ?? []).length])
}
const cmp = (a: Spec, b: Spec) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]
const SHORTHAND: Record<string, string> = { 'background-color': 'background', 'animation-name': 'animation' }

/** 节点上某个属性最终胜出的声明值；没有规则命中时返回 '' */
export function declared(el: Element, prop: string, pseudo: '' | '::before' | '::after' = '', viewportWidth?: number): string {
  let best: { spec: Spec; order: number; value: string } | null = null
  let order = 0
  const widthRules = (rules: CSSRuleList): CSSRule[] => [...rules].flatMap(rule => {
    if (rule.type !== CSSRule.MEDIA_RULE) return [rule]
    const media = rule as CSSMediaRule
    if (viewportWidth === undefined || !/^\((?:max|min)-width:/.test(media.conditionText)) return []
    const bounds = [...media.conditionText.matchAll(/\((max|min)-width:\s*(\d+)px\)/g)]
    return bounds.every(([, kind, width]) => kind === 'max' ? viewportWidth <= Number(width) : viewportWidth >= Number(width))
      ? widthRules(media.cssRules) : []
  })
  for (const sheet of [...document.styleSheets]) {
    for (const rule of widthRules(sheet.cssRules)) {
      order++
      if (!(rule instanceof CSSStyleRule)) continue
      let value = rule.style.getPropertyValue(prop)
      if (!value && /^padding-(left|right)$/.test(prop)) {
        const sides = rule.style.getPropertyValue('padding').trim().split(/\s+/)
        value = prop === 'padding-right' ? sides[1] ?? sides[0] ?? '' : sides[3] ?? sides[1] ?? sides[0] ?? ''
      }
      if (!value && SHORTHAND[prop]) value = rule.style.getPropertyValue(SHORTHAND[prop]!)
      if (!value) continue
      for (const sel of selectors(rule.selectorText)) {
        if (pseudo ? !sel.endsWith(pseudo) : sel.includes('::')) continue
        const target = pseudo ? sel.slice(0, -pseudo.length) : sel
        let hit = false
        try { hit = el.matches(target) } catch { hit = false }
        if (!hit) continue
        const spec = specificity(sel)
        if (!best || cmp(spec, best.spec) > 0 || (cmp(spec, best.spec) === 0 && order >= best.order)) {
          best = { spec, order, value: value.trim() }
        }
      }
    }
  }
  return best?.value ?? ''
}

/** getComputedStyle 的替身：只取层叠胜出的声明值（驼峰属性名） */
export const cs = (el: Element, pseudo: '' | '::before' | '::after' = ''): Record<string, string> => new Proxy({} as Record<string, string>, {
  get: (_, key: string) => declared(el, key.replace(/[A-Z]/g, m => `-${m.toLowerCase()}`), pseudo),
})
