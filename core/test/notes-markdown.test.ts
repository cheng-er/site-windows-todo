import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createNoteMarkdown, parseNoteBlocks, newBlockId, withBlockMarker, withoutBlockMarker, noteExcerpt } from '../src/notes/markdown.ts'

test('任务识别复选框、嵌套、有序列表、引用和标题路径，排除代码伪任务', () => {
  const body = '# 项目\n\n- [ ] 一 ^t-aaaaaaaa\n  - [x] 二\n\n### **阶段**\n1. [X] 三\n\n> - [ ] 四\n\n```md\n- [ ] 假 ^t-bbbbbbbb\n```\n\n`- [ ] 假`\n\n    - [ ] 假\n'
  const { tasks, headings } = parseNoteBlocks(body)
  assert.deepEqual(tasks.map(t => [t.line, t.checked, t.blockId, t.headingPath]), [
    [2, false, 't-aaaaaaaa', ['项目']], [3, true, null, ['项目']],
    [6, true, null, ['项目', '阶段']], [8, false, null, ['项目', '阶段']],
  ])
  assert.equal(tasks[0].text, '一')
  assert.deepEqual(headings.map(h => [h.line, h.level, h.text]), [[0, 1, '项目'], [5, 3, '阶段']])
})

test('行偏移保留 CRLF、CR、Unicode 和末行；任务只包含首物理行', () => {
  const body = '😀\r\n- [ ] **一** ^t-aaaaaaaa\r  续行\n- [x] 二'
  const { tasks } = parseNoteBlocks(body)
  assert.deepEqual(tasks.map(t => [t.line, body.slice(t.from, t.to), t.text]), [
    [1, '- [ ] **一** ^t-aaaaaaaa', '**一**'], [3, '- [x] 二', '二'],
  ])
})

test('块标记只认任务行尾的八位小写 ID，重复项指向首处行号', () => {
  const body = ['- [ ] A ^t-aaaaaaaa', '- [x] B ^t-aaaaaaaa', '- [ ] C ^t-aaaaaaa',
    '- [ ] D ^t-AAAAAAAb', '- [ ] E ^t-aaaa aaaa', '- [ ] F ^t-bbbbbbbb 后文',
    '- [ ] `G ^t-cccccccc`', '- [ ] `跨行 ^t-dddddddd', '代码`',
    '普通 ^t-eeeeeeee', '- \\[ ] 非任务', '- `[ ] 非任务`'].join('\n')
  const tasks = parseNoteBlocks(body).tasks
  assert.equal(tasks.length, 8)
  assert.deepEqual(tasks.map(t => [t.blockId, t.duplicateOf]), [
    ['t-aaaaaaaa', null], [null, 0], ...Array.from({ length: 6 }, () => [null, null]),
  ])
})

test('任务复选框优先于同名引用，代码标记范围沿用原生解析而不误判链接中的反引号', () => {
  const body = '- [x] 已完成 ^t-aaaaaaaa\n\n[x]: https://example.com\n\n- [ ] [链接](https://example.com/`) ^t-bbbbbbbb\n  `后续代码`\n\n- [ ] ``多行 ` 代码 ^t-cccccccc\n  后续``\n'
  const tasks = parseNoteBlocks(body).tasks
  assert.deepEqual(tasks.map(t => [t.line, t.checked, t.blockId]), [[0, true, 't-aaaaaaaa'], [4, false, 't-bbbbbbbb'], [7, false, null]])
})

test('withBlockMarker / withoutBlockMarker 仅修改目标任务行尾，移动或不匹配时不改', () => {
  const body = '# 标题\r\n- [ ] 一  \r\n- [x] 二 ^t-bbbbbbbb\r\n'
  const added = withBlockMarker(body, 1, 't-aaaaaaaa')
  assert.deepEqual(added, { body: '# 标题\r\n- [ ] 一   ^t-aaaaaaaa\r\n- [x] 二 ^t-bbbbbbbb\r\n', changed: true })
  assert.deepEqual(withoutBlockMarker(added.body, 1, 't-aaaaaaaa'), { body, changed: true })
  for (const [line, id] of [[0, 't-aaaaaaaa'], [2, 't-aaaaaaaa'], [20, 't-aaaaaaaa']] as const) {
    assert.deepEqual(withoutBlockMarker(added.body, line, id), { body: added.body, changed: false })
  }
  assert.deepEqual(withBlockMarker(body, 2, 't-aaaaaaaa'), { body, changed: false })
  assert.deepEqual(withBlockMarker(body, 0, 't-aaaaaaaa'), { body, changed: false })
  const moved = '- [ ] 原行\n- [ ] 已移动 ^t-aaaaaaaa'
  assert.deepEqual(withoutBlockMarker(moved, 0, 't-aaaaaaaa'), { body: moved, changed: false })
  assert.deepEqual(withoutBlockMarker('- [ ] 一 ^t-aaaaaaaa\n- [ ] 二 ^t-aaaaaaaa', 1, 't-aaaaaaaa'), { body: '- [ ] 一 ^t-aaaaaaaa\n- [ ] 二', changed: true })
  assert.deepEqual(withBlockMarker('- [ ] `跨行\n代码`', 0, 't-aaaaaaaa'), { body: '- [ ] `跨行\n代码`', changed: false })
  assert.deepEqual(withoutBlockMarker('- [ ] `跨行 ^t-aaaaaaaa\n代码`', 0, 't-aaaaaaaa'), { body: '- [ ] `跨行 ^t-aaaaaaaa\n代码`', changed: false })
  assert.throws(() => withBlockMarker(body, 1, 'bad'), /blockId/)
})

test('newBlockId 注入随机源生成八位小写数字字母，拒绝非法随机值', () => {
  assert.equal(newBlockId(() => 0), 't-aaaaaaaa')
  assert.equal(newBlockId(() => 0.99999), 't-99999999')
  for (let i = 0; i < 100; i++) assert.match(newBlockId(), /^t-[a-z0-9]{8}$/)
  for (const value of [NaN, -1, 1, Infinity]) assert.throws(() => newBlockId(() => value), /random/)
})

test('noteExcerpt 从统一 token 去语法和任务标记，保留代码字面量并按 Unicode 截断', () => {
  const body = '# **标题**\n\n- [x] ~~已做~~ [网站](https://example.com) ^t-aaaaaaaa\n\n![示意](https://example.com/a.png)\n\n`代码`'
  assert.equal(noteExcerpt(body), '标题 已做 网站 示意 代码')
  assert.equal(noteExcerpt('😀😀文本', 3), '😀😀文')
  assert.equal(noteExcerpt(body, 0), '')
  assert.equal(noteExcerpt('```\n- [ ] 代码 ^t-aaaaaaaa\n```'), '- [ ] 代码 ^t-aaaaaaaa')
})

test('唯一工厂固定子集、安全选项和仅 http/https 自动链接', () => {
  const md = createNoteMarkdown()
  assert.equal(md.options.html, false)
  assert.equal(md.options.typographer, false)
  assert.equal(md.options.breaks, true)
  assert.equal(md.options.linkify, true)
  assert.equal((md.render('https://example.com http://example.com user@example.com example.com ftp://example.com mailto:user@example.com').match(/<a /g) ?? []).length, 2)
  for (const url of ['javascript:alert(1)', 'data:text/html,x', 'file:///tmp/a', '\\\\server\\share', 'custom:thing', '/local', '#part', '//example.com']) assert.equal(md.validateLink(url), false)
  for (const url of ['http://example.com', 'https://example.com', 'mailto:a@example.com']) assert.equal(md.validateLink(url), true)
})

test('图片占位支持本地、内嵌和引用图片，处理后链接白名单不泄漏', () => {
  const md = createNoteMarkdown()
  const html = md.render('![本地](./a.png) ![内嵌](data:image/png;base64,AA==) ![引用][pic] [坏链接](javascript:alert%281%29)\n\n[pic]: https://example.com/p.png')
  assert.doesNotMatch(html, /<img\b|<a\b/)
  for (const alt of ['本地', '内嵌', '引用']) assert.ok(html.includes('图片未加载：' + alt))
  assert.equal(md.validateLink('javascript:alert(1)'), false)
})

test('空任务、制表符尾标记和 Setext 标题沿用同一解析', () => {
  const tasks = parseNoteBlocks('父标题\n===\n\n- [ ]\n- [x] 空\t^t-00000000\t \n\n## 子标题\n- [ ] ^t-aaaaaaaa').tasks
  assert.deepEqual(tasks.map(t => [t.text, t.blockId, t.headingPath]), [
    ['', null, ['父标题']], ['空', 't-00000000', ['父标题']], ['', 't-aaaaaaaa', ['父标题', '子标题']],
  ])
})

test('withBlockMarker 不写入正文里已被任务占用的块 ID（有效或重复）', () => {
  const later = '- [ ] 甲\n- [ ] 乙 ^t-aaaaaaaa\n'
  assert.deepEqual(withBlockMarker(later, 0, 't-aaaaaaaa'), { body: later, changed: false })
  const dup = '- [ ] 甲 ^t-bbbbbbbb\n- [ ] 乙 ^t-cccccccc\n- [ ] 丙 ^t-cccccccc\n- [ ] 丁\n'
  assert.deepEqual(withBlockMarker(dup, 3, 't-cccccccc'), { body: dup, changed: false })
  assert.equal(withBlockMarker(dup, 3, 't-dddddddd').changed, true)
})
