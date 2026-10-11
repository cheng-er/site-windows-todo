/* 1.4.4 起只有一套浅色令牌。对比度类测试统一从这里取值：
 * - 先确认 tokens.css 没有深色覆盖段（否则「只测浅色」会漏掉第二套）；
 * - 旧令牌名是 var() 别名，这里顺着别名链解析到真正的颜色值；
 * - 半透明色按给定底色合成后再算 WCAG 对比度。 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export const TOKENS_CSS = readFileSync(join(process.cwd(), 'app', 'src', 'styles', 'tokens.css'), 'utf8')

/** 去掉注释后不应有任何按属性切换的根选择器（如 `:root[…]`、`html[…]`）或系统深浅媒体查询覆盖段。 */
export function assertSingleLightTheme(): void {
  const code = TOKENS_CSS.replace(/\/\*[\s\S]*?\*\//g, '')
  if (/(?::root|html)\s*\[|prefers-color-scheme/.test(code)) throw new Error('tokens.css 仍有主题覆盖段')
  if (!/color-scheme:\s*light\s*;/.test(code)) throw new Error('tokens.css 没有声明 color-scheme: light')
}

function rawToken(name: string): string {
  const code = TOKENS_CSS.replace(/\/\*[\s\S]*?\*\//g, '')
  const found = [...code.matchAll(new RegExp(`(?:^|[\\s;{])--${name}:\\s*([^;]+);`, 'g'))]
  if (found.length === 0) throw new Error(`没有 --${name}`)
  if (found.length > 1) throw new Error(`--${name} 定义了 ${found.length} 次`)
  return found[0]![1]!.trim()
}

/** 顺着 var() 别名解析到颜色字面量（#rrggbb 或 rgba(...)）。 */
export function tokenColor(name: string): string {
  let value = rawToken(name)
  for (let hop = 0; hop < 8; hop++) {
    const alias = value.match(/^var\(--([\w-]+)\)$/)
    if (!alias) break
    value = rawToken(alias[1]!)
  }
  if (!/^(#[0-9a-f]{6}|rgba?\([^)]*\))$/i.test(value)) throw new Error(`--${name} 不是颜色：${value}`)
  return value
}

export type Rgb = [number, number, number]

export function rgba(v: string): [number, number, number, number] {
  if (v.startsWith('#')) return [parseInt(v.slice(1, 3), 16), parseInt(v.slice(3, 5), 16), parseInt(v.slice(5, 7), 16), 1]
  const [r, g, b, a] = v.slice(v.indexOf('(') + 1, -1).split(',').map(Number)
  return [r!, g!, b!, a ?? 1]
}

/** 半透明色铺在 under 上合成。 */
export function solid(v: string, under: string = tokenColor('bg')): Rgb {
  const [r, g, b, a] = rgba(v), [R, G, B] = rgba(under)
  return [r * a + R * (1 - a), g * a + G * (1 - a), b * a + B * (1 - a)]
}

export function luminance(c: Rgb): number {
  const [r, g, b] = c.map(v => v / 255).map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}

export function contrast(a: Rgb, b: Rgb): number {
  const x = luminance(a), y = luminance(b)
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

/** 两个令牌之间的对比度（都按 --bg 铺底合成）。 */
export function tokenContrast(fg: string, bg: string): number {
  return contrast(solid(tokenColor(fg)), solid(tokenColor(bg)))
}
