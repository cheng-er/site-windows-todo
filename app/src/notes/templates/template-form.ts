import { isMap, isNode, isScalar, isSeq, LineCounter, parseDocument, type Document, type YAMLMap } from 'yaml'
import { NotePropsError, validateFieldValue } from '@core/notes/props.ts'
import { isNoteTitleValid } from '@core/notes/template-values.ts'
import type { NoteTemplateDefinition, NoteTemplateDiagnostic, NoteTemplateEntry, NoteTemplateField } from '@core/notes/template-types.ts'

export const FIELD_LABELS = { text: '文字', date: '日期', datetime: '日期时间', select: '单选', multiselect: '多选', people: '人员', tags: '标签', number: '数字', checkbox: '勾选', url: '网址' } as const
export const SYSTEM_COLUMNS = { $businessDate: '业务日', $domain: '归属', $project: '工程', $actions: '待办完成情况', $updated: '修改时间' } as const
export const BUILTIN_NAMES = { meeting: '会议纪要', journal: '感悟', reading: '读书笔记' } as const
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const keyPattern = /^[a-z][a-z0-9_]{0,31}$/
const validKey = (key: string) => keyPattern.test(key) && !['title', 'body'].includes(key)
const validLabel = (label: string) => [...label].length >= 1 && [...label].length <= 20

function header(text: string) {
  const opening = /^(?:\uFEFF)?---\r?\n/.exec(text)
  if (!opening) throw new Error('模板缺少文件头')
  const end = /^---[ \t]*\r?$/gm
  end.lastIndex = opening[0].length
  const closing = end.exec(text)
  if (!closing) throw new Error('模板文件头没有结束')
  const endOfLine = closing.index + closing[0].length
  const bodyStart = endOfLine + (text[endOfLine] === '\n' ? 1 : 0)
  return { opening: opening[0], source: text.slice(opening[0].length, closing.index), closing: closing[0].replace(/\r$/, ''), prefix: text.slice(0, bodyStart), eol: opening[0].endsWith('\r\n') ? '\r\n' : '\n' }
}

function patch(doc: Document, target: YAMLMap, key: string, before: unknown, after: unknown, omitNull = false) {
  if (same(before, after)) return
  if (omitNull && after === null) target.delete(key)
  else {
    const previous = target.get(key, true), replacement = doc.createNode(after)
    if (isNode(previous) && isNode(replacement)) {
      replacement.comment = previous.comment
      replacement.commentBefore = previous.commentBefore
      replacement.spaceBefore = previous.spaceBefore
      if (isSeq(previous) && isSeq(replacement) && Array.isArray(after)) {
        const remaining = [...previous.items]
        replacement.items = replacement.items.map((item, i) => {
          const index = remaining.findIndex(old => isScalar(old) && same(old.value, after[i]))
          return index < 0 ? item : remaining.splice(index, 1)[0]
        })
      }
    }
    target.set(key, replacement)
  }
}

/** 只改有变化的 AST 节点；未编辑时逐字返回原文，包含 BOM / CRLF / 注释 / 未知键。 */
export function serializeTemplate(entry: NoteTemplateEntry, definition: NoteTemplateDefinition, body: string): string {
  const before = entry.definition
  if (!before) throw new Error('不可用模板需先在文件中修复')
  if (same(before, definition) && entry.body === body) return entry.text
  const parts = header(entry.text)
  if (same(before, definition)) return `${parts.prefix}${body && !parts.prefix.endsWith('\n') ? parts.eol : ''}${body}`
  const doc = parseDocument(parts.source, { schema: 'core', uniqueKeys: true })
  if (!isMap(doc.contents) || doc.errors.length) throw new Error('模板文件头无法编辑')
  const root: YAMLMap = doc.contents
  for (const key of ['id', 'name', 'icon', 'title'] as const) patch(doc, root, key, before[key], definition[key], true)
  for (const group of ['domain', 'project', 'related'] as const) {
    if (!same(before.system[group], definition.system[group]) && !doc.hasIn(['system', group])) {
      const config = group === 'domain' && definition.system.domain.default !== null
        ? definition.system.domain : { show: definition.system[group].show }
      doc.setIn(['system', group], config)
      continue
    }
    for (const prop of ['show', ...(group === 'domain' ? ['default'] : [])]) {
      const previous = prop === 'show' ? before.system[group].show : before.system.domain.default
      const next = prop === 'show' ? definition.system[group].show : definition.system.domain.default
      if (!same(previous, next)) {
        const path = ['system', group, prop]
        if (next === null) doc.deleteIn(path)
        else doc.setIn(path, next)
      }
    }
  }
  if (!same(before.fields, definition.fields)) {
    const existing = root.get('fields', true)
    const nodes = new Map(isSeq(existing) ? existing.items.filter(isMap).map(node => [String(node.get('key')), node]) : [])
    const sequence = isSeq(existing) ? existing : doc.createNode([])
    if (!isSeq(sequence)) throw new Error('字段列表无法编辑')
    sequence.items = definition.fields.map(field => {
      const old = before.fields.find(f => f.key === field.key)
      const node = nodes.get(field.key) ?? doc.createNode({ key: field.key, label: field.label, type: field.type })
      if (!isMap(node)) throw new Error('字段无法编辑')
      for (const key of ['label', 'type', 'default'] as const) patch(doc, node, key, old?.[key], field[key], true)
      if (field.type === 'select' || field.type === 'multiselect') {
        if (!same(old?.options, field.options)) {
          const oldOptions = node.get('options', true)
          const optionNodes = new Map(isSeq(oldOptions) ? oldOptions.items.filter(isMap).map(option => [String(option.get('key')), option]) : [])
          const options = isSeq(oldOptions) ? oldOptions : doc.createNode([])
          if (!isSeq(options)) throw new Error('选项列表无法编辑')
          options.items = field.options.map(option => {
            const item = optionNodes.get(option.key) ?? doc.createNode(option)
            if (isMap(item)) patch(doc, item, 'label', item.get('label'), option.label)
            return item
          })
          node.set('options', options)
        }
      } else node.delete('options')
      return node
    })
    root.set('fields', sequence)
  }
  for (const key of ['list', 'actions'] as const) patch(doc, root, key, before[key], definition[key])
  const yaml = doc.toString({
    flowCollectionPadding: !/(?:\[[^\s\]]|\{[^\s}])/.test(parts.source),
    indentSeq: !/^([ \t]*)[^ \t#\n][^\n]*:\r?\n\1-/m.test(parts.source),
    lineWidth: 0,
  }).replace(/\n/g, parts.eol)
  return `${parts.opening}${yaml}${parts.closing}${parts.eol}${body}`
}

/** 保存接口仍作完整解析；这里只做可直接定位的表单约束，值规则与笔记库共用。 */
export function validateTemplateForm(def: NoteTemplateDefinition, file: string): NoteTemplateDiagnostic[] {
  const out: NoteTemplateDiagnostic[] = []
  const add = (path: string, message: string, code: NoteTemplateDiagnostic['code'] = 'bad_structure', level: NoteTemplateDiagnostic['level'] = 'error') => out.push({ level, code, file, path, message })
  if (!validLabel(def.name)) add('name', '模板名称须为 1–20 字', 'bad_name')
  if (def.icon && ([...new Intl.Segmenter().segment(def.icon)].length !== 1 || !/(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3)/u.test(def.icon))) add('icon', '图标须为一个 emoji')
  if (def.fields.length > 40) add('fields', '模板字段不能超过 40 个', 'limits')
  const keys = new Set<string>()
  def.fields.forEach((f, i) => {
    const path = `fields[${i}]`
    if (!validKey(f.key)) add(`${path}.key`, '编号须为 1–32 位小写字母、数字或下划线，以字母开头；不能用 title 或 body', 'bad_field_key')
    if (keys.has(f.key)) add(`${path}.key`, '字段编号重复', 'duplicate_field_key')
    keys.add(f.key)
    if (!validLabel(f.label)) add(`${path}.label`, '字段名称须为 1–20 字')
    if (f.type === 'select' || f.type === 'multiselect') {
      if (!f.options.length || f.options.length > 50) add(`${path}.options`, '单选或多选须有 1–50 个选项', 'bad_options')
      const options = new Set<string>()
      f.options.forEach((o, n) => {
        if (!validKey(o.key) || options.has(o.key)) add(`${path}.options[${n}].key`, '选项编号不合法或重复', 'bad_options')
        if (!validLabel(o.label)) add(`${path}.options[${n}].label`, '选项名称须为 1–20 字', 'bad_options')
        options.add(o.key)
      })
    }
    if (!((f.type === 'date' && f.default === 'today') || (f.type === 'datetime' && f.default === 'now'))) {
      try { validateFieldValue(f, f.default) }
      catch (e) { if (!(e instanceof NotePropsError)) throw e; add(`${path}.default`, '默认值与类型或选项不符', 'bad_default') }
    }
  })
  if (def.title !== null && !isNoteTitleValid(def.title, def.fields)) add('title', '标题预填含不支持的变量或格式；保存后不会预填', 'bad_title_expr', 'warning')
  return out
}

export function diagnosticLocation(d: NoteTemplateDiagnostic, text: string): string {
  let line = d.line, column = d.column
  const sourcePath = d.path ?? (d.code === 'duplicate_template_id' ? 'id' : undefined)
  if (!line && sourcePath) {
    try {
      const parts = header(text), counter = new LineCounter()
      const doc = parseDocument(parts.source, { lineCounter: counter })
      const path = sourcePath.replace(/\[(\d+)\]/g, '.$1').split('.').map(p => /^\d+$/.test(p) ? Number(p) : p)
      let node: unknown = doc.getIn(path, true)
      while (!node && path.length) { path.pop(); node = doc.getIn(path, true) }
      if (node && typeof node === 'object' && 'range' in node && Array.isArray(node.range)) {
        const pos = counter.linePos(node.range[0] as number)
        line = pos.line + 1; column = pos.col
      }
    } catch { /* 缺失文件头的诊断没有 AST；保留服务给出的定位。 */ }
  }
  return `${d.file}${line ? ` 第 ${line} 行${column ? `，第 ${column} 列` : ''}` : ''}${d.path ? ` · ${d.path}` : ''}`
}

export function changedValueFields(before: NoteTemplateDefinition, after: NoteTemplateDefinition): NoteTemplateField[] {
  return after.fields.filter(f => {
    const old = before.fields.find(o => o.key === f.key)
    return old && (old.type !== f.type || optionKeysChanged(old, f))
  })
}

export function optionKeysChanged(before: NoteTemplateField, after: NoteTemplateField): boolean {
  return !same(before.options.map(o => o.key).toSorted(), after.options.map(o => o.key).toSorted())
}

export function copyTarget(entry: NoteTemplateEntry, entries: NoteTemplateEntry[]) {
  for (let n = 1; ; n++) {
    const suffix = `_copy${n === 1 ? '' : n}`, id = `${(entry.id ?? 'template').slice(0, 32 - suffix.length)}${suffix}`
    const file = `${entry.file.replace(/\.md$/i, '')}${suffix}.md`
    if (!entries.some(e => e.id === id || e.file.toLocaleLowerCase() === file.toLocaleLowerCase())) return { id, file }
  }
}

export function templateStatus(entry: NoteTemplateEntry) {
  return entry.diagnostics.some(d => d.code === 'duplicate_template_id' && d.level === 'error') ? '被占用重复' : entry.status === 'ok' ? '可用' : '有误'
}
