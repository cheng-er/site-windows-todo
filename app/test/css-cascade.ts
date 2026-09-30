/* 前端显示修复的测试工具：在 jsdom 里自己做一遍层叠。
 *
 * jsdom 不做真实布局，也不算 SVG 的 fill/stroke、不展开 background / animation 简写，
 * 所以这里把应用的四张样式表按 App.tsx 的顺序注入文档，对真实组件渲染出的节点，
 * 找出所有命中的规则，按「优先级 → 先后」取胜出的声明值（不解析 var()）。
 * 锁的是「这个节点最终拿到的值」，不是「样式源里有没有这行字」：
 * 选择器写错、被更高优先级的规则盖掉，都会失败。
 * 媒体查询里的规则不参与；:hover 等伪类在 jsdom 里不命中。 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/* controls.css：按钮 / 按键提示 / 分段从 v3.css 挪出来三扇窗共用（打磨 G8），顺序照 App.tsx 的 import */
const SHEETS = ['tokens.css', 'app.css', 'views.css', 'controls.css', 'v3.css']
export const cssSource = (name: string): string =>
  readFileSync(join(process.cwd(), 'app', 'src', 'styles', name), 'utf8')

/** 注入四张样式表，返回撤掉的函数 */
export function injectAppCss(): () => void {
  const el = document.createElement('style')
  el.textContent = SHEETS.map(cssSource).join('\n')
  document.head.appendChild(el)
  return () => el.remove()
}

type Spec = [number, number, number]
/** 单个复合选择器的优先级 [id, class/属性/伪类, 类型]。够用即可：本项目样式表不用 :is/:where 嵌套。 */
const specificity = (sel: string): Spec => {
  let s = sel.replace(/::[\w-]+/g, ' ')
  const inner: string[] = []
  s = s.replace(/:(not|has)\(([^()]*)\)/g, (_, _k, x: string) => { inner.push(x); return ' ' })
  const ids = (s.match(/#[\w-]+/g) ?? []).length
  const cls = (s.match(/\.[\w-]+|\[[^\]]*\]|:[\w-]+/g) ?? []).length
  const types = (s.replace(/\[[^\]]*\]/g, ' ').match(/(^|[\s>+~])[a-zA-Z][\w-]*/g) ?? []).length
  return inner.map(specificity).reduce<Spec>((a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]], [ids, cls, types])
}
const cmp = (a: Spec, b: Spec) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]
const SHORTHAND: Record<string, string> = { 'background-color': 'background', 'animation-name': 'animation' }

/** 节点上某个属性最终胜出的声明值；没有规则命中时返回 '' */
export function declared(el: Element, prop: string): string {
  let best: { spec: Spec; order: number; value: string } | null = null
  let order = 0
  for (const sheet of [...document.styleSheets]) {
    for (const rule of [...sheet.cssRules]) {
      order++
      if (!(rule instanceof CSSStyleRule)) continue
      let value = rule.style.getPropertyValue(prop)
      if (!value && SHORTHAND[prop]) value = rule.style.getPropertyValue(SHORTHAND[prop]!)
      if (!value) continue
      for (const sel of rule.selectorText.split(',').map(x => x.trim())) {
        let hit = false
        try { hit = el.matches(sel) } catch { hit = false }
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
export const cs = (el: Element): Record<string, string> => new Proxy({} as Record<string, string>, {
  get: (_, key: string) => declared(el, key.replace(/[A-Z]/g, m => `-${m.toLowerCase()}`)),
})
