/* 产品 CSS 数值解析，不注入或补写令牌。 */
import postcss from 'postcss'
import { cssSource, declared } from './css-cascade'

const root = postcss.parse(cssSource('tokens.css'))
const tokens = new Map<string, string>()
root.walkRules(':root', rule => rule.walkDecls(d => { if (d.prop.startsWith('--')) tokens.set(d.prop, d.value) }))

export const resolveProduct = (value: string): string => value.replace(/var\((--[\w-]+)\)/g, (_, key: string) => {
  const next = tokens.get(key)
  if (!next) throw new Error(`产品 CSS 缺少令牌 ${key}`)
  return resolveProduct(next)
})
export const b2Value = (el: Element, prop: string): string => {
  const value = declared(el, prop).replace(/var\((--[\w-]+)\)/g, (raw, key: string) => {
    // 局部尺寸令牌（例如 qc4 的 --row-h）优先，根令牌只取产品 CSS。
    for (let at: Element | null = el; at && at !== document.documentElement; at = at.parentElement) {
      const local = declared(at, key)
      if (local) return local
    }
    return raw
  })
  return resolveProduct(value)
}
