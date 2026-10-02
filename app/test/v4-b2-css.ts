/* 第一段专用：只在本批测试解析 v4 令牌，不改产品 tokens.css 或其他批次的测试安装点。
 * 这是规格条件下的 CSS 声明验收；实际产品令牌和布局在第二段用 CDP 验收。 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import postcss from 'postcss'
import { cssSource, declared } from './css-cascade'

const mock = readFileSync(join(process.cwd(), 'docs/assets/mockups/v4-opt/v4-全套.html'), 'utf8')
const root = postcss.parse(mock.match(/<style>([\s\S]*?)<\/style>/)![1]!)
const tokens = new Map<string, string>()
root.walkRules('.v4', rule => rule.walkDecls(d => { if (d.prop.startsWith('--')) tokens.set(d.prop, d.value) }))

export const resolveV4 = (value: string): string => value.replace(/var\((--[\w-]+)\)/g, (_, key: string) => {
  const next = tokens.get(key)
  if (!next) throw new Error(`设计稿缺少令牌 ${key}`)
  return resolveV4(next)
})
/** 只补设计稿定义过、当前副本尚缺的令牌；未知令牌仍会让原有断言失败。 */
export const withB2TokenDefinitions = (source: string): string => {
  const defined = new Set([...source.matchAll(/(--[\w-]+)\s*:/g)].map(m => m[1]))
  const missing = [...tokens].filter(([key]) => !defined.has(key))
  return source + '\n:root {\n' + missing.map(([key, value]) => `  ${key}: ${value};`).join('\n') + '\n}\n'
}
export const b2CssSource = (name: string): string => name === 'tokens.css'
  ? withB2TokenDefinitions(cssSource(name)) : cssSource(name)
export const b2Value = (el: Element, prop: string): string => {
  const value = declared(el, prop).replace(/var\((--[\w-]+)\)/g, (raw, key: string) => {
    // 局部尺寸令牌（例如 qc4 的 --row-h）优先，根令牌等批次 1 合并。
    for (let at: Element | null = el; at && at !== document.documentElement; at = at.parentElement) {
      const local = declared(at, key)
      if (local) return local
    }
    return raw
  })
  return resolveV4(value)
}
