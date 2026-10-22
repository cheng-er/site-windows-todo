import { StrictMode, createRef } from 'react'
import { act, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { MarkdownEditor, type MarkdownEditorHandle, type MarkdownEditorProps } from '../src/notes/editor/MarkdownEditor'

// jsdom has no text layout. Do not run CodeMirror's deferred geometry measurement;
// these tests exercise real state, commands and DOM event dispatch, not coordinates.
beforeEach(() => {
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 0)
})
afterEach(() => vi.restoreAllMocks())

function mount(overrides: Partial<MarkdownEditorProps> = {}) {
  const ref = createRef<MarkdownEditorHandle>()
  let props: MarkdownEditorProps = { docId: 'a', initialText: 'alpha', onChange: vi.fn(), ...overrides }
  const rendered = render(<MarkdownEditor ref={ref} {...props} />)
  return {
    ref,
    ...rendered,
    content: () => rendered.container.querySelector<HTMLElement>('.cm-content')!,
    update(next: Partial<MarkdownEditorProps>) {
      props = { ...props, ...next }
      rendered.rerender(<MarkdownEditor ref={ref} {...props} />)
    },
    replace(from: number, to: number, text: string) { act(() => ref.current!.replaceRange(from, to, text)) },
    select(from: number, to?: number) { act(() => ref.current!.setSelection(from, to)) },
    key(key: string, extra = {}) { fireEvent.keyDown(this.content(), { key, ...extra }) },
    async typeAtEnd(text: string) {
      expect(ref.current!.getSelection()).toEqual({ from: this.text().length, to: this.text().length })
      // CodeMirror's real DOM reader turns this mutation into an input.type transaction.
      this.content().querySelector('.cm-line:last-child')!.append(document.createTextNode(text))
      fireEvent.input(this.content(), { inputType: 'insertText', data: text })
      await act(async () => {})
    },
    text: () => ref.current!.getText(),
  }
}

test('docId restores text, selection and undo history, with redo available', () => {
  const e = mount()
  e.replace(5, 5, '!')
  e.select(2, 4)
  e.update({ docId: 'b', initialText: 'bravo' })
  e.replace(5, 5, '?')
  e.update({ docId: 'a', initialText: 'ignored' })
  expect(e.text()).toBe('alpha!')
  expect(e.ref.current!.getSelection()).toEqual({ from: 2, to: 4 })
  e.key('z', { ctrlKey: true })
  expect(e.text()).toBe('alpha')
  e.key('y', { ctrlKey: true })
  expect(e.text()).toBe('alpha!')
  e.update({ docId: 'b' })
  expect(e.text()).toBe('bravo?')
})

test('LRU retains 20 documents including active and evicts the least recently used on 21st', () => {
  const e = mount({ docId: '0', initialText: 'zero' })
  e.replace(0, 4, 'edited zero')
  for (let i = 1; i < 20; i++) e.update({ docId: String(i), initialText: String(i) })
  e.update({ docId: '0', initialText: 'ignored' })
  expect(e.text()).toBe('edited zero')
  e.update({ docId: '20', initialText: 'twenty' })
  e.update({ docId: '1', initialText: 'one reloaded' })
  expect(e.text()).toBe('one reloaded')
  e.update({ docId: '0', initialText: 'ignored again' })
  expect(e.text()).toBe('edited zero')
})

test('dropCache removes inactive and active documents for their next activation', () => {
  const e = mount()
  e.update({ docId: 'b', initialText: 'bravo' })
  act(() => e.ref.current!.dropCache('a'))
  e.update({ docId: 'a', initialText: 'fresh alpha' })
  expect(e.text()).toBe('fresh alpha')
  act(() => e.ref.current!.dropCache('a'))
  expect(e.text()).toBe('fresh alpha')
  e.update({ docId: 'b' })
  e.update({ docId: 'a', initialText: 'fresh again' })
  expect(e.text()).toBe('fresh again')
})

test('initialText is ignored for cached ids; resetKey replaces in one isolated undoable transaction', () => {
  const e = mount()
  e.replace(5, 5, '!')
  e.update({ initialText: 'ignored' })
  expect(e.text()).toBe('alpha!')
  e.update({ initialText: 'server', resetKey: 1 })
  expect(e.text()).toBe('server')
  e.key('z', { ctrlKey: true })
  expect(e.text()).toBe('alpha!')
  e.key('z', { ctrlKey: true })
  expect(e.text()).toBe('alpha')
  e.update({ docId: 'b' })
  e.update({ docId: 'a', initialText: 'new server', resetKey: 2 })
  expect(e.text()).toBe('alpha')
})

test('global resetKey changes on docId switches preserve unsaved cached text', () => {
  const e = mount({ resetKey: 0 })
  e.replace(5, 5, ' unsaved')
  e.update({ docId: 'b', initialText: 'bravo', resetKey: 1 })
  e.replace(5, 5, '!')
  e.update({ docId: 'a', initialText: 'stale server', resetKey: 2 })
  expect(e.text()).toBe('alpha unsaved')
  e.update({ initialText: 'still ignored', resetKey: 2 })
  expect(e.text()).toBe('alpha unsaved')
  e.update({ initialText: 'explicit reset', resetKey: 3 })
  expect(e.text()).toBe('explicit reset')
  e.key('z', { ctrlKey: true })
  expect(e.text()).toBe('alpha unsaved')
  e.update({ docId: 'b', initialText: 'stale bravo', resetKey: 4 })
  expect(e.text()).toBe('bravo!')
})

test('reset isolates following input.type typing from the replacement undo step', async () => {
  const e = mount()
  act(() => e.ref.current!.focus())
  e.select(5)
  e.update({ initialText: 'server', resetKey: 1 })
  await e.typeAtEnd('!')
  expect(e.text()).toBe('server!')
  e.key('z', { ctrlKey: true })
  expect(e.text()).toBe('server')
  e.key('z', { ctrlKey: true })
  expect(e.text()).toBe('alpha')
})

test('composition suppresses intermediate changes and Escape; reports true, false, then one final text', async () => {
  const events: unknown[] = []
  const onEscape = vi.fn()
  const e = mount({ initialText: '', onChange: text => events.push(text), onComposingChange: value => events.push(value), onEscape })
  fireEvent.compositionStart(e.content())
  expect(e.ref.current!.isComposing()).toBe(true)
  e.replace(0, 0, '中')
  e.replace(0, 1, '中文')
  e.key('Escape')
  expect(events).toEqual([true])
  expect(onEscape).not.toHaveBeenCalled()
  fireEvent.compositionEnd(e.content())
  await act(async () => {})
  expect(e.ref.current!.isComposing()).toBe(false)
  expect(events).toEqual([true, false, '中文'])
  e.key('Escape')
  expect(onEscape).toHaveBeenCalledTimes(1)
})

test('compositionend flushes pending DOM text before the single final onChange', async () => {
  const onChange = vi.fn()
  const e = mount({ initialText: 'a', onChange })
  act(() => e.ref.current!.focus())
  fireEvent.compositionStart(e.content())
  // Real MutationObserver + CodeMirror DOM reader, without inventing layout.
  e.content().querySelector('.cm-line')!.textContent = '最终文本'
  fireEvent.compositionEnd(e.content())
  await act(async () => {})
  expect(e.text()).toBe('最终文本')
  expect(onChange).toHaveBeenCalledExactlyOnceWith('最终文本')
})

test('composition final callback uses the old document on switch and cannot leak to the new document', async () => {
  const oldChange = vi.fn(), newChange = vi.fn()
  const e = mount({ onChange: oldChange })
  fireEvent.compositionStart(e.content())
  e.replace(0, 5, '中文')
  fireEvent.compositionEnd(e.content())
  e.update({ docId: 'b', initialText: 'bravo', onChange: newChange })
  await act(async () => {})
  expect(oldChange).toHaveBeenCalledExactlyOnceWith('中文')
  expect(newChange).not.toHaveBeenCalled()
  expect(e.text()).toBe('bravo')
})

test('ordinary Escape is suppressed after compositionend before its finishing microtask', async () => {
  const onEscape = vi.fn()
  const e = mount({ onEscape })
  fireEvent.compositionStart(e.content())
  fireEvent.compositionEnd(e.content())
  // Synchronous key dispatch deliberately precedes the queued finishing callback.
  e.key('Escape')
  expect(onEscape).not.toHaveBeenCalled()
  await act(async () => {})
  e.key('Escape')
  expect(onEscape).toHaveBeenCalledTimes(1)
})

test('Ctrl+S is suppressed during composition and finishing without a deferred save', async () => {
  const onSave = vi.fn(), onChange = vi.fn()
  const e = mount({ onSave, onChange })
  fireEvent.compositionStart(e.content())
  e.key('s', { ctrlKey: true })
  expect(onSave).not.toHaveBeenCalled()
  expect(onChange).not.toHaveBeenCalled()
  fireEvent.compositionEnd(e.content())
  e.key('s', { ctrlKey: true })
  expect(onSave).not.toHaveBeenCalled()
  await act(async () => {})
  expect(onSave).not.toHaveBeenCalled()
  e.key('s', { ctrlKey: true })
  expect(onSave).toHaveBeenCalledTimes(1)
})

test('Ctrl+S and Escape use current callbacks; flagged IME Escape is ignored', () => {
  const onSave = vi.fn(), onEscape = vi.fn(), replacement = vi.fn()
  const e = mount({ onSave, onEscape })
  e.key('s', { ctrlKey: true })
  e.key('Escape')
  e.key('Escape', { isComposing: true })
  expect(onSave).toHaveBeenCalledTimes(1)
  expect(onEscape).toHaveBeenCalledTimes(1)
  e.update({ onSave: replacement })
  e.key('s', { ctrlKey: true })
  expect(replacement).toHaveBeenCalledTimes(1)
})

test('readOnly rejects handle edits and editing commands; resetKey still accepts external content', () => {
  const onChange = vi.fn()
  const e = mount({ readOnly: true, initialText: '- [ ] task', onChange })
  e.select(10)
  e.replace(0, 1, 'x')
  e.key('Enter')
  e.key('Tab')
  expect(e.text()).toBe('- [ ] task')
  expect(onChange).not.toHaveBeenCalled()
  expect(e.content()).toHaveAttribute('contenteditable', 'false')
  e.update({ resetKey: 1, initialText: 'external' })
  expect(e.text()).toBe('external')
  e.update({ readOnly: false })
  e.replace(8, 8, '!')
  expect(e.text()).toBe('external!')
})

test('replaceRange is a single undoable transaction separate from adjacent replacements', () => {
  const e = mount()
  e.replace(0, 5, 'one')
  e.replace(0, 3, 'two\nlines')
  e.key('z', { ctrlKey: true })
  expect(e.text()).toBe('one')
  e.key('z', { ctrlKey: true })
  expect(e.text()).toBe('alpha')
})

test('replaceRange isolates following input.type typing from the replacement undo step', async () => {
  const e = mount()
  act(() => e.ref.current!.focus())
  e.select(5)
  e.replace(0, 5, 'replacement')
  await e.typeAtEnd('!')
  expect(e.text()).toBe('replacement!')
  e.key('z', { ctrlKey: true })
  expect(e.text()).toBe('replacement')
  e.key('z', { ctrlKey: true })
  expect(e.text()).toBe('alpha')
})

test('GFM task markers use a neutral token instead of link styling', () => {
  const e = mount({ initialText: '- [x] t' })
  const marker = [...e.content().querySelectorAll('span')].find(span => span.textContent === '[x]')!
  expect(marker).toBeDefined()
  const style = getComputedStyle(marker)
  expect(style.textDecoration).not.toContain('underline')
  expect(style.color).toBe('var(--ink3)')
})

test('GFM strikethrough text has line-through styling', () => {
  const e = mount({ initialText: '~~a~~' })
  const struck = [...e.content().querySelectorAll('span')].find(span => span.textContent?.includes('a') && getComputedStyle(span).textDecoration.includes('line-through'))
  expect(struck).toBeDefined()
})

test('GFM tables parse header cells with heading styling', () => {
  const e = mount({ initialText: '| Header |\n| --- |\n| cell |' })
  const header = [...e.content().querySelectorAll('span')].find(span => span.textContent?.includes('Header') && getComputedStyle(span).fontWeight === '700')
  expect(header).toBeDefined()
})

test('dim markers and noneditable task badges are decorations only; show removes dim styling', () => {
  const text = '- [ ] task ^t-abc12345\n- [x] duplicate ^t-abc12345\ninvalid ^t-BAD12345'
  const e = mount({ initialText: text, taskBadges: { 't-abc12345': 'open' } })
  expect(e.container.querySelectorAll('.cm-block-marker')).toHaveLength(2)
  expect(e.container.querySelectorAll('.cm-task-badge')).toHaveLength(1)
  expect(e.container.querySelector('.cm-task-badge')).toHaveTextContent('以待办为准')
  expect(e.container.querySelector('.cm-task-badge')).toHaveAttribute('contenteditable', 'false')
  expect(e.container.querySelector('.cm-task-badge')).toHaveAttribute('aria-label', '以待办为准')
  expect(e.container.querySelector('.cm-task-badge')).not.toHaveAttribute('aria-hidden')
  expect(e.text()).toBe(text)
  e.update({ blockMarkers: 'show', taskBadges: { 't-abc12345': 'done' } })
  expect(e.container.querySelector('.cm-block-marker')).toBeNull()
  expect(e.container.querySelector('.cm-task-badge')).toHaveAttribute('data-task-state', 'done')
  expect(e.text()).toBe(text)
})

test('only task lines own markers and the first badge, excluding paragraphs and code blocks', () => {
  const text = [
    'paragraph ^t-abc12345',
    '```md', '- [ ] fenced ^t-abc12345', '```', '',
    '    - [x] indented code ^t-abc12345', '',
    '- ordinary list ^t-abc12345',
    '- [X] actual task ^t-abc12345',
    '- [ ] duplicate ^t-abc12345',
  ].join('\n')
  const e = mount({ initialText: text, taskBadges: { 't-abc12345': 'open' } })
  expect(e.container.querySelectorAll('.cm-block-marker')).toHaveLength(2)
  expect(e.container.querySelectorAll('.cm-task-badge')).toHaveLength(1)
  expect(e.container.querySelector('.cm-task-badge')!.closest('.cm-line')).toHaveTextContent('actual task')
  expect(e.text()).toBe(text)
  // Removing the fences turns their former contents into the first real task.
  const unfenced = text.replace('```md\n', '').replace('```\n', '')
  e.update({ initialText: unfenced, resetKey: 1 })
  expect(e.container.querySelector('.cm-task-badge')!.closest('.cm-line')).toHaveTextContent('fenced')
})

test.each(['- [ ] task', '- [x] task', '- task', '1. task'])('Enter continues Markdown list: %s', initialText => {
  const e = mount({ initialText })
  e.select(initialText.length)
  e.key('Enter')
  const next = initialText.startsWith('1.') ? '2. ' : initialText.includes('[') ? '- [ ] ' : '- '
  expect(e.text()).toBe(initialText + '\n' + next)
})

test('Tab and Shift+Tab indent and unindent a list; plain text Tab keeps browser focus navigation', () => {
  const e = mount({ initialText: '- first\n- second' })
  e.select(16)
  e.key('Tab')
  expect(e.text()).toBe('- first\n  - second')
  e.key('Tab', { shiftKey: true })
  expect(e.text()).toBe('- first\n- second')
  e.update({ initialText: 'paragraph', resetKey: 1 })
  const event = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
  fireEvent(e.content(), event)
  expect(event.defaultPrevented).toBe(false)
  expect(e.text()).toBe('paragraph')
})

test('placeholder updates; image-only paste inserts nothing', () => {
  const e = mount({ initialText: '', placeholder: '写点什么' })
  expect(e.container.querySelector('.cm-placeholder')).toHaveTextContent('写点什么')
  e.update({ placeholder: '新占位' })
  expect(e.container.querySelector('.cm-placeholder')).toHaveTextContent('新占位')
  fireEvent.paste(e.content(), { clipboardData: { types: ['image/png'], items: [{ type: 'image/png' }], getData: () => '' } })
  expect(e.text()).toBe('')
})

test('image-only paste over a selection keeps the selected text', () => {
  const e = mount({ initialText: 'keep' })
  act(() => { e.ref.current!.focus(); e.ref.current!.setSelection(0, 4) })
  fireEvent.paste(e.content(), { clipboardData: { types: ['image/png'], items: [{ type: 'image/png' }], getData: () => '' } })
  expect(e.text()).toBe('keep')
})

test('paste with text/plain and image/png inserts the plain text', () => {
  const e = mount({ initialText: '' })
  act(() => e.ref.current!.focus())
  fireEvent.paste(e.content(), { clipboardData: {
    types: ['text/plain', 'image/png'], items: [{ type: 'text/plain' }, { type: 'image/png' }],
    getData: (type: string) => type === 'text/plain' ? 'Excel\tWPS\n单元格' : '',
  } })
  expect(e.text()).toBe('Excel\tWPS\n单元格')
})

test('StrictMode remount keeps one editor and cleans it up', () => {
  const ref = createRef<MarkdownEditorHandle>()
  const e = render(<StrictMode><MarkdownEditor ref={ref} docId="a" initialText="strict" onChange={() => {}} /></StrictMode>)
  expect(e.container.querySelectorAll('.cm-editor')).toHaveLength(1)
  expect(ref.current!.getText()).toBe('strict')
  e.unmount()
  expect(e.container.querySelector('.cm-editor')).toBeNull()
})

test('200 KB initialText mount and one replaceRange record elapsed time', () => {
  const initialText = '- [ ] benchmark item **bold**\n'.repeat(7400).slice(0, 200 * 1024)
  expect(new TextEncoder().encode(initialText)).toHaveLength(200 * 1024)
  const start = performance.now()
  const e = mount({ initialText })
  const mounted = performance.now()
  e.replace(0, initialText.length, initialText + '\nend')
  const replaced = performance.now()
  console.info(`EDITOR_PERF bytes=204800 mount_ms=${(mounted - start).toFixed(2)} replaceRange_ms=${(replaced - mounted).toFixed(2)} (jsdom, no layout)`)
  expect(e.text()).toBe(initialText + '\nend')
  expect(mounted - start).toBeLessThan(5000)
  expect(replaced - mounted).toBeLessThan(5000)
})
