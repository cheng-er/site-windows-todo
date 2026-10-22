import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'
import { parseNoteTemplate } from '../src/notes/template-parse.ts'
import { canonicalNoteTemplateJson, noteTemplateDefinitionHash } from '../src/notes/template-normalize.ts'
import { evaluateDefaults, renderTitleHint } from '../src/notes/template-values.ts'
import { BUILTIN_NOTE_TEMPLATES } from '../src/notes/builtin/index.ts'

const source = (extra = '', body = '') => `---\nformat: 1\nid: sample\nname: 示例\n${extra}\n---\n${body}`
const parse = (extra = '', body = '') => parseNoteTemplate(source(extra, body), '示例.md')
const field = (extra: string) => `fields: [{ key: value, label: 值, ${extra} }]`

for (const [code, level, extra] of [
  ['yaml_syntax', 'error', 'fields: ['],
  ['limits', 'error', 'anchor: &a x\nalias: *a'],
  ['bad_field_key', 'error', 'fields: [{ key: Bad, label: 值, type: text }]'],
  ['duplicate_field_key', 'error', 'fields: [{ key: x, label: 值, type: text }, { key: x, label: 重复, type: text }]'],
  ['reserved_field_key', 'error', 'fields: [{ key: title, label: 值, type: text }]'],
  ['bad_field_type', 'error', field('type: mystery')],
  ['bad_options', 'error', field('type: select')],
  ['bad_default', 'error', field('type: number, default: .nan')],
  ['bad_list_ref', 'warning', 'list: [missing]'],
  ['bad_title_expr', 'warning', 'title: "{{unknown}}"'],
  ['unknown_action', 'warning', 'actions: [unknown]'],
  ['unknown_key', 'warning', 'custom: preserved'],
] as const) test(`诊断 ${code} 为 ${level}`, () => {
  const entry = parse(extra)
  assert.ok(entry.diagnostics.some(d => d.code === code && d.level === level && d.file === '示例.md'))
  assert.equal(entry.status, level === 'error' ? 'unavailable' : 'ok')
  if (level === 'error') { assert.equal(entry.definition, null); assert.equal(entry.defHash, null) }
})

for (const [code, text] of [
  ['format_unsupported', source().replace('format: 1', 'format: 2')],
  ['format_unsupported', source().replace('format: 1\n', '')],
  ['bad_id', source().replace('id: sample', 'id: a')],
  ['bad_name', source().replace('name: 示例', 'name: ""')],
] as const) test(`诊断 ${code}：${text.split('\n').slice(1, 4).join(' / ')}`, () => {
  const entry = parseNoteTemplate(text, 'bad.md')
  assert.ok(entry.diagnostics.some(d => d.code === code && d.level === 'error'))
  assert.equal(entry.status, 'unavailable')
})

test('YAML 语法错误带全文行列，重复键和自定义 tag 拒绝，缺少头尾不成为空模板', () => {
  const entry = parse('name: 重复')
  const d = entry.diagnostics.find(item => item.code === 'yaml_syntax')!
  assert.equal(d.line, 5); assert.equal(d.column, 1); assert.match(d.message, /第 5 行，第 1 列/)
  assert.ok(parse('name: 重复').diagnostics.some(item => item.code === 'yaml_syntax'))
  assert.ok(parse('custom: !custom abc').diagnostics.some(item => item.code === 'yaml_syntax'))
  for (const raw of ['', 'plain body', '---\nid: aa']) assert.equal(parseNoteTemplate(raw, 'bad.md').status, 'unavailable')
})

test('YAML 诊断只保留说明与全文行列，不含库内行号或代码片段', () => {
  const d = parse('name: 重复').diagnostics.find(item => item.code === 'yaml_syntax')!
  assert.equal(d.message, 'YAML 第 5 行，第 1 列：Map keys must be unique')
})

test('YAML 语法损坏时仅从文件头恢复合法 ID，定义与哈希仍不可用', () => {
  for (const newline of ['\n', '\r\n']) {
    const entry = parseNoteTemplate(source('fields: [', 'id: body_only').replaceAll('\n', newline), '坏.md')
    assert.equal(entry.id, 'sample'); assert.equal(entry.status, 'unavailable')
    assert.equal(entry.definition, null); assert.equal(entry.defHash, null)
  }
  for (const invalid of ['a', 'Invalid', 'sample extra', '']) {
    assert.equal(parseNoteTemplate(source('fields: [', 'id: body_only').replace('id: sample', `id: ${invalid}`), '坏.md').id, null)
  }
})

for (const [name, extra, body] of [
  ['超大文件（UTF-8 字节）', '', '中'.repeat(23000)],
  ['文件头超过 32 KB', `#${'a'.repeat(33000)}`, ''],
  ['深度超过 6（包括未知属性）', 'extra: [[[[[[[]]]]]]]', ''],
  ['极端深度导致 YAML RESOURCE_EXHAUSTION 仍归 limits', `extra: ${'['.repeat(4000)}0${']'.repeat(4000)}`, ''],
  ['字段超过 40 个', `fields: [${Array.from({ length: 41 }, (_, i) => `{key: f${i}, label: 值, type: text}`).join(',')}]`, ''],
  ['单字段选项超过 50 个', field(`type: select, options: [${Array.from({ length: 51 }, (_, i) => `{key: o${i}, label: 选项}`).join(',')}]`), ''],
  ['映射别名拒绝', 'extra: &base { x: 1 }\nother: *base', ''],
] as const) test(`限额：${name}`, () => {
  const entry = parse(extra, body)
  assert.equal(entry.status, 'unavailable')
  assert.ok(entry.diagnostics.some(d => d.code === 'limits' && d.level === 'error'))
})

test('边界内 40 字段、50 选项、6 层容器可解析；core schema 不把日期变成 Date', () => {
  assert.equal(parse(`fields: [${Array.from({ length: 40 }, (_, i) => `{key: f${i}, label: 值, type: text}`).join(',')}]`).status, 'ok')
  assert.equal(parse(field(`type: select, options: [${Array.from({ length: 50 }, (_, i) => `{key: o${i}, label: 选项}`).join(',')}]`)).status, 'ok')
  assert.equal(parse('extra: [[[[[]]]]]').status, 'ok')
  assert.equal(parse(field('type: date, default: 2026-10-22')).definition?.fields[0]?.default, '2026-10-22')
})

test('选项重复、保留编号、非法名称、非数组选项拒绝', () => {
  for (const options of ['[{ key: a, label: 甲 }, { key: a, label: 乙 }]', '[{ key: title, label: 值 }]', '[{ key: a, label: "" }]', '{}', '[]']) {
    assert.ok(parse(field(`type: select, options: ${options}`)).diagnostics.some(d => d.code === 'bad_options'))
  }
})

test('保留字段、格式/名称/图标、系统默认值与结构均校验，嵌套未知属性提示', () => {
  for (const key of ['title', 'body', '$domain']) assert.ok(parse(`fields: [{key: ${key}, label: 值, type: text}]`).diagnostics.some(d => d.code === 'reserved_field_key'))
  for (const extra of ['fields: {}', 'fields: [false]', 'system: []', 'system: { project: false }', 'system: { domain: { show: 1 } }', 'icon: abc', 'actions: false', 'list: {}', 'fields: [{key: a, label: "", type: text}]']) assert.equal(parse(extra).status, 'unavailable', extra)
  assert.ok(parse('system: { domain: { default: invalid } }').diagnostics.some(d => d.code === 'bad_default'))
  assert.equal(parse('icon: 👨‍👩‍👧‍👦').status, 'ok')
  assert.equal(parse('icon: 🇨🇳').status, 'ok')
  assert.ok(parse('system: { project: { extra: preserved } }').diagnostics.some(d => d.code === 'unknown_key' && d.path === 'system.project.extra'))
})

test('规范化展开默认值；骨架、注释、对象键顺序、未知键不改变 defHash，原文字节决定 fileHash', () => {
  const a = parse(field('type: text'), '正文\n')
  assert.equal(a.status, 'ok')
  const b = parse(`${field('type: text')}\n# 注释`, '另一骨架\n')
  assert.equal(a.defHash, b.defHash); assert.notEqual(a.fileHash, b.fileHash)
  const c = parseNoteTemplate('---\nname: 示例\nid: sample\nfields: [{ type: text, label: 值, key: value }]\nformat: 1\n---\n', 'c.md')
  assert.equal(c.defHash, a.defHash)
  assert.equal(parse(`${field('type: text')}\nunknown: unused`).defHash, a.defHash)
  const def = a.definition!
  assert.deepEqual(def.system, { domain: { show: false, default: null }, project: { show: false }, related: { show: false } })
  assert.deepEqual(def.fields[0], { key: 'value', label: '值', type: 'text', options: [], default: null })
  assert.equal(parse(`${field('type: text')}\nsystem: {}\nlist: []\nactions: []`).defHash, a.defHash)
  assert.equal(noteTemplateDefinitionHash(def), a.defHash)
  assert.equal(JSON.parse(canonicalNoteTemplateJson(def)).format, 1)
  for (const raw of [source().replace(/\n/g, '\r\n'), '\uFEFF' + source()]) {
    assert.equal(parseNoteTemplate(raw, 'bytes.md').fileHash, createHash('sha256').update(Buffer.from(raw)).digest('hex'))
  }
})

test('label、加字段、改类型、选项 label 都改变 defHash；数组顺序保留', () => {
  const a = parse(field('type: text'))
  assert.notEqual(parse(field('type: text').replace('label: 值', 'label: 新名')).defHash, a.defHash)
  assert.notEqual(parse('fields: [{key: value, label: 值, type: text}, {key: added, label: 新增, type: text}]').defHash, a.defHash)
  assert.notEqual(parse(field('type: number')).defHash, a.defHash)
  const b = field('type: select, options: [{key: yes, label: 是}, {key: no, label: 否}]')
  assert.notEqual(parse(b).defHash, parse(b.replace('label: 是', 'label: 同意')).defHash)
  assert.notEqual(parse(b).defHash, parse(b.replace('{key: yes, label: 是}, {key: no, label: 否}', '{key: no, label: 否}, {key: yes, label: 是}')).defHash)
})

test('内置三个模板为 ok 且无诊断；字段、选项、system、list、actions、骨架与契约逐项一致', () => {
  const expected = [
    { id: 'meeting', file: '会议纪要.md', name: '会议纪要', domain: 'work', project: true, fields: [['meeting_time', '时间', 'datetime', 'now'], ['place', '地点', 'text', null], ['attendees', '参会', 'people', null], ['kind', '会议类型', 'select', 'weekly']], options: [['weekly', '例会'], ['special', '专题会'], ['other', '其他']], list: ['meeting_time', 'attendees', 'place', '$actions'], actions: ['split_tasks'], body: '## 议题\n\n## 结论\n\n## 待办\n- [ ] \n' },
    { id: 'journal', file: '感悟.md', name: '感悟', domain: 'daily', project: false, fields: [['mood', '心情', 'select', null], ['tags', '标签', 'tags', null]], options: [['calm', '平静'], ['happy', '开心'], ['low', '低落'], ['anxious', '焦虑']], list: ['$businessDate', '$updated'], actions: ['quick_capture'], body: '' },
    { id: 'reading', file: '读书笔记.md', name: '读书笔记', domain: 'daily', project: true, fields: [['book', '书名', 'text', null], ['author', '作者', 'text', null], ['chapter', '章节', 'text', null], ['progress', '进度', 'number', null], ['source_url', '链接', 'url', null]], options: [], list: ['book', 'chapter', '$updated'], actions: [], body: '## 摘录\n\n## 想法\n' },
  ]
  assert.equal(BUILTIN_NOTE_TEMPLATES.length, 3)
  for (const [i, builtin] of BUILTIN_NOTE_TEMPLATES.entries()) {
    const e = expected[i]!, entry = parseNoteTemplate(builtin.text, builtin.file), d = entry.definition!
    assert.equal(entry.status, 'ok'); assert.deepEqual(entry.diagnostics, [])
    assert.equal(builtin.id, e.id); assert.equal(builtin.file, e.file); assert.equal(d.id, e.id); assert.equal(d.name, e.name)
    assert.deepEqual(d.fields.map(f => [f.key, f.label, f.type, f.default]), e.fields)
    assert.deepEqual(d.fields.flatMap(f => f.options.map(o => [o.key, o.label])), e.options)
    assert.deepEqual(d.system, { domain: { show: true, default: e.domain }, project: { show: e.project }, related: { show: true } })
    assert.deepEqual(d.list, e.list); assert.deepEqual(d.actions, e.actions); assert.equal(entry.body, e.body)
  }
})

test('内置文本经 esbuild 打包后仍能脱离源码资源使用，无需 loader 配置', async () => {
  const bundled = await build({ entryPoints: ['core/src/notes/builtin/index.ts'], bundle: true, platform: 'node', format: 'cjs', write: false })
  const module = { exports: {} as { BUILTIN_NOTE_TEMPLATES: typeof BUILTIN_NOTE_TEMPLATES } }
  runInNewContext(bundled.outputFiles[0]!.text, { module, exports: module.exports, require: createRequire(import.meta.url) })
  assert.equal(JSON.stringify(module.exports.BUILTIN_NOTE_TEMPLATES), JSON.stringify(BUILTIN_NOTE_TEMPLATES))
})

test('list 系统列白名单、动作依赖、无效列忽略；未知动作忽略', () => {
  const a = parse('list: [$businessDate, $domain, $project, $actions, $updated, $unknown]\nactions: [mystery]')
  assert.equal(a.status, 'ok')
  assert.deepEqual(a.definition!.list, ['$businessDate', '$domain', '$project', '$updated'])
  assert.deepEqual(a.definition!.actions, [])
  assert.deepEqual(parse('list: [$actions]\nactions: [split_tasks]').definition!.list, ['$actions'])
})

test('默认值 now / today、选项与合法字面量按北京时间预填，不产生系统 props', () => {
  const a = parse(`system: {domain: {default: work}}\nfields:
  - {key: date, label: 日期, type: date, default: today}
  - {key: dt, label: 时间, type: datetime, default: now}
  - {key: choice, label: 选择, type: select, options: [{key: one, label: 一}], default: one}
  - {key: checked, label: 勾选, type: checkbox, default: false}
  - {key: people, label: 人员, type: people, default: [甲, 甲]}
  - {key: blank, label: 未填, type: text}`)
  assert.deepEqual(a.diagnostics, [])
  const now = Date.parse('2026-10-22T16:05:00Z')
  assert.deepEqual(evaluateDefaults(a.definition!, now), { date: '2026-10-23', dt: '2026-10-23T00:05', choice: 'one', checked: false, people: ['甲'] })
  assert.throws(() => evaluateDefaults(a.definition!, NaN))
})

test('非法类型默认值、非法选项默认值和空字符串默认值均报 bad_default', () => {
  for (const extra of [field('type: date, default: now'), field('type: datetime, default: today'), field('type: text, default: ""'), field('type: checkbox, default: "true"'), field('type: select, options: [{key: a, label: 甲}], default: b')]) assert.ok(parse(extra).diagnostics.some(d => d.code === 'bad_default'))
})

test('标题白名单变量、所有格式符、select 标签与空值；非法变量/格式不预填', () => {
  const base = `fields:
  - {key: time, label: 时间, type: datetime}
  - {key: text, label: 文字, type: text}
  - {key: choice, label: 选择, type: select, options: [{key: a, label: 甲}]}
  - {key: count, label: 数字, type: number}`
  const a = parse(`${base}\ntitle: "{{$date:YYYY/MM/DD}} {{time:MM-DD HH:mm}} {{text}} {{choice}}"`)
  assert.equal(renderTitleHint(a.definition!, { time: '2026-10-22T09:05', text: '会议', choice: 'a' }, '2026-10-23'), '2026/10/23 10-22 09:05 会议 甲')
  assert.equal(renderTitleHint(a.definition!, {}, '2026-10-23'), '2026/10/23   ')
  for (const title of ['{{unknown}}', '{{count}}', '{{time:ss}}', '{{$env}}', '{{time:}}', '{{time:YYYY年}}', '{{time', 'time}}']) {
    const e = parse(`${base}\ntitle: ${JSON.stringify(title)}`)
    assert.equal(e.status, 'ok'); assert.ok(e.diagnostics.some(d => d.code === 'bad_title_expr'))
    assert.equal(renderTitleHint(e.definition!, {}, '2026-10-22'), null)
  }
})
