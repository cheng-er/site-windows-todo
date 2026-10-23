import { describe, expect, test } from 'vitest'
import { BUILTIN_NOTE_TEMPLATES } from '@core/notes/builtin/index.ts'
import { parseNoteTemplate } from '@core/notes/template-parse.ts'
import { changedValueFields, serializeTemplate, validateTemplateForm } from '../src/notes/templates/template-form'

describe('模板表单文本', () => {
  for (const builtin of BUILTIN_NOTE_TEMPLATES) {
    test(`${builtin.id} 读入不改保存，原文及 defHash 不变`, () => {
      const entry = parseNoteTemplate(builtin.text, builtin.file)
      const text = serializeTemplate(entry, entry.definition!, entry.body)
      expect(text).toBe(builtin.text)
      expect(parseNoteTemplate(text, builtin.file).defHash).toBe(entry.defHash)
    })
    for (const bom of [false, true]) {
      for (const edit of ['改定义', '只改骨架'] as const) {
        test(`${builtin.id} ${bom ? 'BOM+CRLF' : 'CRLF'} ${edit}保存及再次保存不改变正文、不产生孤立 CR`, () => {
          const text = (bom ? '\uFEFF' : '') + builtin.text.replace(/\n/g, '\r\n')
          const entry = parseNoteTemplate(text, builtin.file)
          const def = structuredClone(entry.definition!)
          const body = edit === '只改骨架' ? entry.body + '\r\n新增骨架\r\n' : entry.body
          if (edit === '改定义') def.name += '改'
          const out = serializeTemplate(entry, def, body)
          const parsed = parseNoteTemplate(out, builtin.file)
          expect(parsed.status).toBe('ok')
          expect(parsed.definition).toEqual(def)
          expect(parsed.body).toBe(body)
          expect(out).not.toMatch(/\r(?!\n)/)
          expect(out.startsWith((bom ? '\uFEFF' : '') + '---\r\n')).toBe(true)
          const next = structuredClone(parsed.definition!)
          next.name += '再'
          const twice = serializeTemplate(parsed, next, parsed.body)
          expect(parseNoteTemplate(twice, builtin.file).body).toBe(body)
          expect(twice).not.toMatch(/\r(?!\n)/)
        })
      }
    }
  }

  for (const group of ['domain', 'project', 'related'] as const) {
    test.each(['默认归属', '显示'] as const)(`${group} 原文无节，只改%s后解析结果与表单一致`, edit => {
      const groups = ['domain', 'project', 'related'].filter(key => key !== group).map(key => `  ${key}: { show: false }`).join('\n')
      const entry = parseNoteTemplate(`---\nformat: 1\nid: sample\nname: 示例\nsystem:\n${groups}\n---\n正文\n`, '示例.md')
      const def = structuredClone(entry.definition!)
      // project / related 只有 show；默认归属是系统字段唯一可设的默认值。
      if (edit === '默认归属') def.system.domain.default = 'work'
      else def.system[group].show = true
      const out = serializeTemplate(entry, def, entry.body)
      const parsed = parseNoteTemplate(out, entry.file)
      expect(parsed.status).toBe('ok')
      expect(parsed.definition).toEqual(def)
      expect(parsed.body).toBe(entry.body)
    })
  }

  test('只改骨架时文件头逐字不变，保留对齐、紧凑集合与顶格序列', () => {
    const prefix = '\uFEFF---\r\nformat: 1       # 对齐说明\r\nid: sample\r\nname: 示例\r\nfields:\r\n- {key: a, label: 甲, type: text}\r\nlist: [a, $updated]\r\n--- \t\r\n'
    const entry = parseNoteTemplate(prefix + '\r\n旧正文\r\n', '示例.md')
    const body = entry.body + '新正文\r\n'
    const out = serializeTemplate(entry, entry.definition!, body)
    expect(out).toBe(prefix + body)
    expect(parseNoteTemplate(out, entry.file).body).toBe(body)
  })

  test('修改定义时沿用紧凑集合和顶格序列风格', () => {
    const entry = parseNoteTemplate('---\nformat: 1\nid: sample\nname: 示例\nfields:\n- {key: a, label: 甲, type: text}\nlist: [a, $updated]\n---\n正文\n', '示例.md')
    const def = structuredClone(entry.definition!)
    def.name = '新名称'
    const out = serializeTemplate(entry, def, entry.body)
    expect(out).toContain('fields:\n- {key: a, label: 甲, type: text}')
    expect(out).toContain('list: [a, $updated]')
    expect(parseNoteTemplate(out, entry.file).definition).toEqual(def)
  })

  test('改字段、选项、顺序、系统列和骨架后，模板库解析与表单一致，保留注释和未知属性', () => {
    const source = BUILTIN_NOTE_TEMPLATES[0]
    const entry = parseNoteTemplate(source.text.replace('name: 会议纪要', '# 名称注释\nname: 会议纪要\ncustom: 留下它').replace('label: 地点', 'extra: 保留字段属性, label: 地点'), source.file)
    const def = structuredClone(entry.definition!)
    def.name = '现场纪要'
    def.icon = '📝'
    def.fields[1].label = '会场'
    def.fields[3].options.push({ key: 'review', label: '评审会' })
    def.fields.reverse()
    def.system.domain.default = 'daily'
    def.system.project.show = false
    def.list = ['$domain', 'kind']
    def.title = '{{$date:MM-DD}} '
    const text = serializeTemplate(entry, def, '## 新骨架\n')
    const parsed = parseNoteTemplate(text, source.file)
    expect(parsed.status).toBe('ok')
    expect(parsed.definition).toEqual(def)
    expect(parsed.body).toBe('## 新骨架\n')
    expect(text).toContain('# 名称注释')
    expect(text).toContain('custom: 留下它')
    expect(text).toContain('extra: 保留字段属性')
  })

  test('BOM、CRLF、字段与选项注释及未知配置在改名后保留；仅改骨架 defHash 不变', () => {
    const source = BUILTIN_NOTE_TEMPLATES[0]
    const text = '\uFEFF' + source.text.replace('name: 会议纪要', '# 模板名称\nname: 会议纪要 # 名称行内说明').replace('label: 地点', 'extra: 私有值, label: 地点').replace('key: weekly,', 'key: weekly, extra: 选项私有值,').replace('    default: weekly', '    # 选项默认值\n    default: weekly # 默认值行内说明').replace('list: [meeting_time, attendees, place, $actions]', 'list:\n  - meeting_time # 时间列说明\n  - attendees\n  - place\n  - $actions').replace(/\n/g, '\r\n')
    const entry = parseNoteTemplate(text, source.file)
    expect(entry.status).toBe('ok')
    expect(serializeTemplate(entry, entry.definition!, entry.body)).toBe(text)
    const def = structuredClone(entry.definition!)
    def.name = '新名称'
    def.fields.find(f => f.key === 'kind')!.options[0].label = '新例会'
    def.fields.find(f => f.key === 'kind')!.default = 'special'
    def.list.reverse()
    const changed = serializeTemplate(entry, def, entry.body)
    expect(changed.startsWith('\uFEFF---\r\n')).toBe(true)
    expect(changed).toContain('# 模板名称\r\n')
    expect(changed).toContain('extra: 私有值')
    expect(changed).toContain('extra: 选项私有值')
    expect(changed).toContain('# 选项默认值')
    expect(changed).toContain('# 名称行内说明')
    expect(changed).toContain('# 默认值行内说明')
    expect(changed).toContain('# 时间列说明')
    expect(parseNoteTemplate(changed, source.file).definition).toEqual(def)
    expect(parseNoteTemplate(serializeTemplate(entry, entry.definition!, '新骨架'), source.file).defHash).toBe(entry.defHash)
  })

  test.each(['时间', 'Upper', '_starts', 'a'.repeat(33), 'body', 'title'])('新字段编号 %s 被定位拒绝', key => {
    const entry = parseNoteTemplate(BUILTIN_NOTE_TEMPLATES[0].text, '会议纪要.md')
    const def = structuredClone(entry.definition!)
    def.fields.push({ key, label: '新字段', type: 'text', options: [], default: null })
    expect(validateTemplateForm(def, entry.file)).toContainEqual(expect.objectContaining({ level: 'error', path: 'fields[4].key' }))
  })

  test('选项只改显示名称和排序不触发旧值迁移；移除选项触发预览', () => {
    const entry = parseNoteTemplate(BUILTIN_NOTE_TEMPLATES[0].text, '会议纪要.md')
    const def = structuredClone(entry.definition!)
    def.fields[3].options[0].label = '新显示名称'
    def.fields[3].options.reverse()
    expect(changedValueFields(entry.definition!, def)).toHaveLength(0)
    def.fields[3].options.pop()
    expect(changedValueFields(entry.definition!, def)).toHaveLength(1)
  })
})
