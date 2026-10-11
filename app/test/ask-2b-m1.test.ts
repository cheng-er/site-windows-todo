/* 2b-m1：问模式顶栏外扩焦点圈不能和浅底外壳同色。
 * 办法与 2b 终验 REV-STYLE 相同：jsdom 不展开自定义属性，也不命中 :focus-visible。
 * 1.4.4 起只有浅色一套：先确认 tokens.css 没有深色覆盖段，再顺着别名取出颜色，替换进真实样式，
 * 再把 :focus-visible 换成属性选择器，用 getComputedStyle 比较。 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'
import { assertSingleLightTheme, tokenColor, contrast, solid } from './light-tokens'

const here = dirname(fileURLToPath(import.meta.url))
const captureCss = readFileSync(join(here, '../src/capture/capture.css'), 'utf8')
const askCss = readFileSync(join(here, '../src/capture/ask/ask.css'), 'utf8')

function expand(css: string): string {
  const values: Record<string, string> = {}
  for (const name of ['ink', 'btn', 'btnfg', 'raise', 'ring']) values[name] = tokenColor(name)
  return css
    .replace(/var\(--(ink|btn|btnfg|raise|ring)\)/g, (raw, key: string) => values[key] ?? raw)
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

test('2b-m1 tokens.css 只剩浅色一套（没有深色段可漏测）', () => {
  expect(() => assertSingleLightTheme()).not.toThrow()
})

test('2b-m1 浅色：问模式顶栏焦点圈与外壳不同色，写模式仍是焦点环色（--ring，墨色 40%）', () => {
  const ring = tokenColor('ring')
  const raise = tokenColor('raise')
  const style = document.createElement('style')
  style.textContent = `${expand(captureCss)}\n${expand(askCss)}`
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
    expect(canonical(shellBg), `外壳背景 ${shellBg}`).toBe(canonical(raise))
    expect(canonical(getComputedStyle(write).backgroundColor)).toBe(canonical(raise))
    expect(contrast(solid(tokenColor('ink'), raise), solid(raise))).toBeGreaterThanOrEqual(4.5)
    expect(contrast(solid(tokenColor('ink2'), raise), solid(raise))).toBeGreaterThanOrEqual(4.5)
    expect(writeRing, `写模式焦点圈 ${writeRing}`).toMatch(/^2px solid /)
    expect(canonical(writeRing), `写模式焦点圈 ${writeRing}`).toBe(canonical(ring))
    expect(writeFocus.outlineOffset).toBe('2px')
    expect(captureCss).toMatch(/\.qc :focus-visible\s*\{[^}]*outline:\s*2px solid var\(--ring\)/)
    expect(canonical(askRing), `问模式顶栏焦点圈 ${askRing} 不应与外壳 ${shellBg} 同色`).not.toBe(canonical(shellBg))
    expect(askRing, `问模式顶栏焦点圈 ${askRing}`).toMatch(/^2px solid /)
    expect(canonical(askRing), `问模式顶栏焦点圈 ${askRing}`).toBe(canonical(ring))
    expect(askFocus.outlineOffset).toBe('2px')
    expect(cardFocus.outlineOffset, '回答卡片焦点规则不应被顶栏规则盖掉').toBe('2px')
    expect(canonical(cardFocus.outline), '回答卡片焦点圈用 ring').toBe(canonical(ring))
    expect(sourceFocus.outlineOffset, '依据区焦点环仍留在内边距里').toBe('2px')
  } finally {
    style.remove()
    ask.remove()
    write.remove()
  }
})
