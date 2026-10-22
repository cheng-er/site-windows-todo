import { fireEvent, render } from '@testing-library/react'
import DOMPurify from 'dompurify'
import { expect, test, vi } from 'vitest'
import { parseNoteBlocks } from '../../core/src/notes/markdown'
import { renderNotePreview, type NotePreviewContext } from '../src/notes/preview/render'
import { NotePreview } from '../src/notes/preview/NotePreview'

const empty: NotePreviewContext = { taskState: () => null }
function preview(body: string, ctx = empty) {
  const root = document.createElement('div')
  root.innerHTML = renderNotePreview(body, ctx)
  return root
}

test('子集：标题 1–6、强调、列表、表格、删除线、代码、引用、分隔线、链接与 breaks', () => {
  const body = ['# 一', '## 二', '### 三', '#### 四', '##### 五', '###### 六', '', '**粗体** *斜体* ~~删除~~ `代码`',
    '换行', '', '- 无序', '', '1. 有序', '', '> 引用', '', '---', '', '| A | B |', '| :- | -: |', '| 1 | 2 |',
    '', '```js', 'const a = 1', '```', '', '[站点](https://example.com "标题")', '<http://example.com>', '[邮件](mailto:a@example.com)'].join('\n')
  const root = preview(body)
  for (const tag of ['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'em', 's', 'code', 'pre', 'blockquote', 'ol', 'ul', 'table', 'thead', 'tbody', 'hr', 'br']) expect(root.querySelector(tag), tag).not.toBeNull()
  expect(root.querySelectorAll('a')).toHaveLength(3)
  expect(root.querySelector('a')).toHaveAttribute('title', '标题')
  expect(root.querySelector('th')).toHaveClass('note-align-left')
  expect(root.querySelector('th')?.hasAttribute('style')).toBe(false)
})

test('原生 HTML 原样转义显示，脚注、数学、wiki 不扩展', () => {
  const body = '<script>alert(1)</script>\n<img onerror="alert(1)">\n<a href="javascript:alert(1)">x</a>\n\n[[页面]] $x$ [^1]'
  const root = preview(body)
  expect(root.textContent).toContain('<script>alert(1)</script>')
  expect(root.textContent).toContain('<img onerror="alert(1)">')
  expect(root.textContent).toContain('<a href="javascript:alert(1)">x</a>')
  expect(root.textContent).toContain('[[页面]] $x$ [^1]')
  expect(root.querySelector('script,img,a,svg,math')).toBeNull()
})

test.each(['javascript:alert%281%29', 'data:text/html;base64,PHNjcmlwdD4=', 'file:///c:/a', String.raw`\\server\share`, 'custom:thing', '/relative', '#part', '//example.com'])('不允许的链接 %s 保持纯文字', url => {
  const root = preview(`[标签](${url})`)
  expect(root.querySelector('a')).toBeNull()
  expect(root.textContent).toContain('标签')
})

test.each(['https://example.com/a.png', './local.png', 'file:///a.png', 'data:image/png;base64,AA==', 'javascript:alert%281%29'])('图片 %s 只显示 alt 占位，不产生任何资源元素', url => {
  const root = preview(`![**示意** <img onerror=x>](${url})`)
  expect(root.textContent).toBe('图片未加载：示意 <img onerror=x>\n')
  expect(root.querySelector('img,source,picture,video,audio')).toBeNull()
})

const attacks = [
  '<img src=x onerror=alert(1)>', '<script>alert(1)</script>', '<iframe srcdoc="<script>alert(1)</script>"></iframe>',
  '<svg onload=alert(1)>', '<svg><a xlink:href="javascript:alert(1)">x</a></svg>',
  '<math><mtext><img src=x onerror=alert(1)></mtext></math>', '<object data="data:text/html,x"></object>',
  '<embed src="javascript:alert(1)">', '<form action="javascript:alert(1)"><input autofocus onfocus=alert(1)></form>',
  '<a href="javascript:alert(1)">x</a>', '<a href="&#106;avascript:alert(1)">x</a>',
  '[x](javascript:alert%281%29)', '[x](JaVaScRiPt:alert%281%29)', '[x](jav&#x61;script:alert%281%29)',
  '[x](javascript&#58;alert%281%29)', '[x](java&#x09;script:alert%281%29)', '[x](java&#10;script:alert%281%29)',
  '[x](data:text/html;base64,PHNjcmlwdD4=)', '[x](vbscript:msgbox%281%29)', '[x](file:///c:/x)',
  '[x](https://example.com "" onmouseover="alert(1)")', '[x](https://example.com \'" onfocus="alert(1)\')',
  '[x](https://example.com/"onclick="alert%281%29)', '![x" onerror="alert(1)](https://example.com/x)',
  '![<svg onload=alert(1)>](data:image/svg+xml,x)', '[x](https://example.com "<img src=x onerror=alert(1)>")',
  '<div style="background:url(javascript:alert(1))" onclick=alert(1)>x</div>',
  '</textarea><script>alert(1)</script>', '<!--><svg/onload=alert(1)>', '<a href="https://example.com" ping="https://evil.example">x</a>',
]
test.each(attacks)('XSS 语料经完整管线无可执行节点与属性：%s', attack => {
  const root = preview(attack)
  expect(root.querySelector('script,iframe,object,embed,form,input,svg,math,img,style,link,meta')).toBeNull()
  for (const element of root.querySelectorAll('*')) {
    for (const attr of Array.from(element.attributes)) {
      expect(attr.name).not.toMatch(/^on/i)
      expect(attr.name).not.toBe('style')
      if (attr.name === 'href') {
        expect(attr.value).toMatch(/^(?:https?:|mailto:)/i)
        expect(attr.value).not.toMatch(/javascript:|data:|vbscript:/i)
      }
    }
  }
})

test('任务投影 open / done / missing / 无标记 / 重复标记，正文状态保留，标记不显示', () => {
  const calls: string[] = []
  const ctx: NotePreviewContext = { taskState: id => { calls.push(id); return ({ 't-aaaaaaaa': 'open', 't-bbbbbbbb': 'done', 't-cccccccc': 'missing' } as const)[id] ?? null } }
  const root = preview('- [x] 一 ^t-aaaaaaaa\n- [ ] 二 ^t-bbbbbbbb\n- [x] 三 ^t-cccccccc\n- [X] 四\n- [ ] 五 ^t-bbbbbbbb\n- [x] 六 ^t-dddddddd', ctx)
  const tasks = root.querySelectorAll('.note-task')
  expect(tasks).toHaveLength(6)
  expect(tasks[0]).not.toHaveClass('is-done')
  expect(tasks[0]).toHaveTextContent('待办 · 未处理')
  expect(tasks[1]).toHaveClass('is-done')
  expect(tasks[1].querySelector('.note-task-check')).toHaveAttribute('aria-checked', 'true')
  expect(tasks[1]).toHaveAttribute('data-checked', 'false')
  expect(tasks[2]).toHaveTextContent('原待办已删除')
  expect(tasks[3]).toHaveClass('is-done')
  expect(tasks[4]).toHaveTextContent('重复的待办标记')
  expect(tasks[4]).not.toHaveAttribute('data-block-id')
  expect(tasks[5]).toHaveClass('is-done')
  expect(calls).toEqual(['t-aaaaaaaa', 't-bbbbbbbb', 't-cccccccc', 't-dddddddd'])
  expect(root.textContent).not.toMatch(/\^t-[a-z0-9]{8}/)
  expect(root.querySelector('input')).toBeNull()
})

test('嵌套任务状态只作用于本行，代码中的标记保持字面量', () => {
  const root = preview('- [x] 父\n  - [ ] 子\n\n- [ ] `代码 ^t-aaaaaaaa`\n\n```\n- [ ] 假 ^t-bbbbbbbb\n```')
  const tasks = root.querySelectorAll('.note-task')
  expect(tasks).toHaveLength(3)
  expect(tasks[0].querySelector('.note-task-content')).toHaveClass('is-done')
  expect(tasks[1].querySelector('.note-task-content')).not.toHaveClass('is-done')
  expect(root.querySelector('code')?.textContent).toBe('代码 ^t-aaaaaaaa')
})

test('同源一致性：固定种子随机生成 75 份正文，对拍任务行、勾选、块 ID 和重复行', () => {
  let seed = 1701
  const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32 }
  for (let sample = 0; sample < 75; sample++) {
    const lines = ['# 计划']
    for (let i = 0; i < 24; i++) {
      const checked = [' ', 'x', 'X'][Math.floor(random() * 3)]
      const marker = random() < 0.6 ? ` ^t-${['aaaaaaaa', 'bbbbbbbb', 'cccccccc'][Math.floor(random() * 3)]}` : ''
      const task = `[${checked}] **事项 ${i}**${marker}`
      const form = Math.floor(random() * 9)
      lines.push(form === 0 ? `- ${task}` : form === 1 ? `1. ${task}` : form === 2 ? `> - ${task}`
        : form === 3 ? `- 普通\n  - ${task}` : form === 4 ? `\n~~~md\n- ${task}\n~~~\n`
        : form === 5 ? `\n## 阶段 ${i}\n` : form === 6 ? `\n\`- ${task}\`\n`
        : form === 7 ? `- ${task}\n  续行` : `- [ ] 代码 \`^t-aaaaaaaa\``)
    }
    const body = lines.join(sample % 2 ? '\r\n' : '\n')
    const tasks = parseNoteBlocks(body).tasks
    expect(tasks.length).toBeGreaterThan(0)
    const elements = Array.from(preview(body).querySelectorAll('.note-task'))
    expect(elements.map(e => ({ line: Number(e.getAttribute('data-line')), checked: e.getAttribute('data-checked') === 'true', blockId: e.getAttribute('data-block-id'), duplicateOf: e.hasAttribute('data-duplicate-of') ? Number(e.getAttribute('data-duplicate-of')) : null }))).toEqual(tasks.map(({ line, checked, blockId, duplicateOf }) => ({ line, checked, blockId, duplicateOf })))
  }
})

test('NotePreview 链接点击交给 onOpenLink，阻止导航且只挂载一次净化结果', () => {
  const spy = vi.spyOn(DOMPurify, 'sanitize')
  try {
    const open = vi.fn()
    const location = window.location.href
    const { container } = render(<NotePreview body={'[**站点**](https://example.com) [邮件](mailto:a@example.com)\n<img onerror=x>'} ctx={empty} onOpenLink={open} />)
    expect(spy).toHaveBeenCalledTimes(1)
    expect(container.firstElementChild?.innerHTML).toBe(spy.mock.results[0].value)
    expect(container.querySelector('img')).toBeNull()
    expect(fireEvent.click(container.querySelector('strong')!)).toBe(false)
    expect(fireEvent.click(container.querySelectorAll('a')[1])).toBe(false)
    expect(open.mock.calls).toEqual([['https://example.com'], ['mailto:a@example.com']])
    const middleClick = new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 })
    expect(fireEvent(container.querySelector('a')!, middleClick)).toBe(false)
    expect(open).toHaveBeenLastCalledWith('https://example.com')
    const calls = open.mock.calls.length
    fireEvent(container.querySelector('a')!, new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 2 }))
    expect(open).toHaveBeenCalledTimes(calls)
    expect(window.location.href).toBe(location)
  } finally { spy.mockRestore() }
})
