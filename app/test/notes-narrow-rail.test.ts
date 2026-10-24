import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import postcss from 'postcss'
import { expect, test } from 'vitest'

const pages = postcss.parse(readFileSync(resolve('app/src/notes/pages/notes-pages.css'), 'utf8'))
const split = postcss.parse(readFileSync(resolve('app/src/notes/split/split.css'), 'utf8'))

function declarations(selector: string, narrow: boolean): Record<string, string> {
  const values: Record<string, string> = {}
  for (const css of [pages, split]) css.walkRules(selector, rule => {
    const parent = rule.parent
    const isNarrow = parent?.type === 'atrule' && parent.name === 'media' && parent.params === '(max-width: 1199px)'
    if (isNarrow !== narrow) return
    rule.walkDecls(decl => { values[decl.prop] = decl.value })
  })
  return values
}

// CSS contract only: jsdom does not calculate grid layout or clipping.
// Real viewport/DPI geometry and text overflow are checked in headless Edge.
test('narrow note rail fits the 220px grid track without an oversized nested minimum or double padding', () => {
  expect(declarations('.notes-editor-layout.with-rail', true)['grid-template-columns']).toBe('minmax(0, 1fr) 220px')
  expect(declarations('.notes-links-rail .note-links-rail', true)).toMatchObject({
    'min-width': '0', padding: '0', 'overflow-wrap': 'anywhere',
  })
})

test('narrow rail override leaves the wide 260px grid and standalone rail contract unchanged', () => {
  expect(declarations('.notes-editor-layout.with-rail', false)['grid-template-columns']).toBe('minmax(0, 1fr) 260px')
  expect(declarations('.note-links-rail', false)).toMatchObject({ 'min-width': '260px', padding: '18px' })
  expect(declarations('.notes-links-rail .note-links-rail', false)).toEqual({})
})
