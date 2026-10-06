/* 2b-m1：问模式顶栏外扩焦点圈不能和反色外壳同色。
 * 办法与 2b 终验 REV-STYLE 相同：jsdom 不展开自定义属性，也不命中 :focus-visible。
 * 从 tokens.css 取出纸色（第 1 处）和暖墨（第 2 处）的颜色，替换进真实样式，
 * 再把 :focus-visible 换成属性选择器，用 getComputedStyle 比较。 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const captureCss = readFileSync(join(here, '../src/capture/capture.css'), 'utf8')
const askCss = readFileSync(join(here, '../src/capture/ask/ask.css'), 'utf8')
const tokensCss = readFileSync(join(here, '../src/styles/tokens.css'), 'utf8')
const themes = ['light', 'dark'] as const
type Theme = (typeof themes)[number]

function tokenValue(name: string, theme: Theme): string {
  const found = [...tokensCss.matchAll(new RegExp(`--${name}:\\s*([^;]+);`, 'g'))]
  const value = found[theme === 'dark' ? 1 : 0]?.[1]?.trim()
  if (!value) throw new Error(`没有展开 --${name}（${theme}）`)
  return value
}

function expand(css: string, theme: Theme): string {
  const values: Record<string, string> = {}
  for (const name of ['ink', 'btn', 'btnfg', 'raise']) values[name] = tokenValue(name, theme)
  return css
    .replace(/var\(--(ink|btn|btnfg|raise)\)/g, (raw, key: string) => values[key] ?? raw)
    .replaceAll(':focus-visible', '[data-review-focus]')
}

function canonical(value: string): string {
  const text = value.trim().toLowerCase()
  const hex = text.match(/#([0-9a-f]{6}|[0-9a-f]{3})\b/)
  if (hex) {
    const raw = hex[1] ?? ''
    return raw.length === 3 ? [...raw].map(ch => ch + ch).join('') : raw
  }
  const rgb = text.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/)
  if (rgb) return [rgb[1], rgb[2], rgb[3]].map(n => Math.round(Number(n)).toString(16).padStart(2, '0')).join('')
  return `unparsed:${value}`
}

function shell(className: string): HTMLDivElement {
  const root = document.createElement('div')
  root.className = className
  document.body.append(root)
  return root
}

function focusable(parent: HTMLElement): HTMLButtonElement {
  const button = document.createElement('button')
  button.type = 'button'
  button.setAttribute('data-review-focus', '')
  parent.append(button)
  return button
}

for (const theme of themes) {
  const label = theme === 'light' ? '纸色' : '暖墨'
  test(`2b-m1 ${label}：问模式顶栏焦点圈与外壳不同色，写模式仍是墨色`, () => {
    const ink = tokenValue('ink', theme)
    const btn = tokenValue('btn', theme)
    const btnfg = tokenValue('btnfg', theme)
    const style = document.createElement('style')
    style.textContent = `${expand(captureCss, theme)}\n${expand(askCss, theme)}`
    document.head.append(style)
    const ask = shell('qc mode-ask')
    const bar = document.createElement('div')
    bar.className = 'qc-h'
    ask.append(bar)
    const askButton = focusable(bar)
    const write = shell('qc')
    const writeBar = document.createElement('div')
    writeBar.className = 'qc-h'
    write.append(writeBar)
    const writeButton = focusable(writeBar)
    const card = document.createElement('div')
    card.className = 'ask-panel'
    ask.append(card)
    const cardButton = focusable(card)
    const sources = document.createElement('div')
    sources.className = 'ask-sources'
    card.append(sources)
    const sourceButton = focusable(sources)
    try {
      const askStyle = getComputedStyle(ask)
      const askFocus = getComputedStyle(askButton)
      const writeFocus = getComputedStyle(writeButton)
      const cardFocus = getComputedStyle(cardButton)
      const sourceFocus = getComputedStyle(sourceButton)
      const shellBg = askStyle.backgroundColor
      const askRing = askFocus.outline
      const writeRing = writeFocus.outline
      expect(canonical(shellBg), `外壳背景 ${shellBg}`).toBe(canonical(btn))
      expect(writeRing, `写模式焦点圈 ${writeRing}`).toMatch(/^2px solid /)
      expect(canonical(writeRing), `写模式焦点圈 ${writeRing}`).toBe(canonical(ink))
      expect(writeFocus.outlineOffset).toBe('2px')
      expect(captureCss).toMatch(/\.qc :focus-visible\s*\{[^}]*outline:\s*2px solid var\(--ink\)/)
      expect(canonical(askRing), `问模式顶栏焦点圈 ${askRing} 不应与外壳 ${shellBg} 同色`).not.toBe(canonical(shellBg))
      expect(askRing, `问模式顶栏焦点圈 ${askRing}`).toMatch(/^2px solid /)
      expect(canonical(askRing), `问模式顶栏焦点圈 ${askRing}`).toBe(canonical(btnfg))
      expect(askFocus.outlineOffset).toBe('2px')
      expect(cardFocus.outlineOffset, '回答卡片焦点规则不应被顶栏规则盖掉').toBe('3px')
      expect(canonical(cardFocus.outline), '回答卡片焦点圈仍沿用原来的颜色').not.toBe(canonical(btnfg))
      expect(sourceFocus.outlineOffset, '依据区焦点环仍留在内边距里').toBe('1px')
    } finally {
      style.remove()
      ask.remove()
      write.remove()
    }
  })
}
