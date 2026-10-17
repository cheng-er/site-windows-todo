import postcss from 'postcss'
import { expect } from 'vitest'
import { cssSource, declared } from './css-cascade'

const controls = postcss.parse(cssSource('controls.css'))

/** 只展开注册过的悬停槽；其他设计令牌仍以原名比较，不模拟浏览器插值。 */
export function hoverValue(el: Element, property: string): string {
  const value = declared(el, property)
  const slot = /^var\((--hover-[\w-]+)\)$/.exec(value)?.[1]
  if (!slot) return value
  let initial = ''
  controls.walkAtRules('property', rule => {
    if (rule.params === slot) rule.walkDecls('initial-value', d => { initial = d.value })
  })
  if (!initial) throw new Error(`Unregistered hover slot: ${slot}`)
  return declared(el, slot) || initial
}

export function expectHoverMotion(el: Element, slot: '--hover-opacity' | '--hover-background' | '--hover-ink') {
  const transition = declared(el, 'transition')
  expect(transition).toContain(`${slot} var(--t-fast)`)
  const direct = { '--hover-opacity': ['opacity'], '--hover-background': ['background', 'background-color'], '--hover-ink': ['color'] }[slot]
  const properties = transition.split(',').map(part => part.trim().split(/\s+/)[0])
  expect(properties).not.toContain('all')
  for (const prop of direct) expect(properties).not.toContain(prop)
  const tokens = postcss.parse(cssSource('tokens.css'))
  let fast = '', alias = '', reduced = false
  tokens.walkDecls('--motion-fast', d => { fast = d.value })
  tokens.walkDecls('--t-fast', d => { alias = d.value })
  tokens.walkAtRules('media', media => {
    if (media.params !== '(prefers-reduced-motion: reduce)') return
    media.walkRules(rule => {
      if (rule.selector !== '*, *::before, *::after') return
      const disabled = new Set<string>()
      rule.walkDecls(d => { if (d.value === 'none' && d.important) disabled.add(d.prop) })
      reduced = disabled.has('animation') && disabled.has('transition')
    })
  })
  expect(fast).toBe('120ms')
  expect(alias).toBe('var(--motion-fast) var(--motion-standard)')
  expect(reduced).toBe(true)
}
