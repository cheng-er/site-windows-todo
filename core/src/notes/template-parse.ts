import { isAlias, isCollection, isMap, LineCounter, parseDocument } from 'yaml'
import { NotePropsError, validateFieldValue } from './props.ts'
import { normalizeNoteTemplate, noteTemplateDefinitionHash, noteTemplateHash } from './template-normalize.ts'
import { isNoteTitleValid } from './template-values.ts'
import { NOTE_FIELD_TYPES } from './template-types.ts'
import type { NoteFieldType, NoteTemplateAction, NoteTemplateDefinition, NoteTemplateDiagnostic, NoteTemplateDiagnosticCode, NoteTemplateEntry, NoteTemplateField } from './template-types.ts'

const record = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)
const keyPattern = /^[a-z][a-z0-9_]{0,31}$/
const reserved = (key: string) => key === 'title' || key === 'body' || key.startsWith('$')
const label = (v: unknown): v is string => typeof v === 'string' && [...v].length >= 1 && [...v].length <= 20

/** 完整原文随 entry 保留；任何 error 都将 definition / defHash 置 null。 */
export function parseNoteTemplate(text: string, file: string): NoteTemplateEntry {
  const diagnostics: NoteTemplateDiagnostic[] = []
  const entry: NoteTemplateEntry = { file, text, id: null, fileHash: noteTemplateHash(text), defHash: null, status: 'unavailable', definition: null, body: '', diagnostics }
  const add = (code: NoteTemplateDiagnosticCode, message: string, path?: string, level: 'error' | 'warning' = 'error') => diagnostics.push({ level, code, message, file, ...(path ? { path } : {}) })
  const unknown = (obj: Record<string, unknown>, allowed: string[], path = '') => {
    for (const property of Object.keys(obj)) if (!allowed.includes(property)) add('unknown_key', `不认识的属性「${property}」已忽略，原文保留`, path ? `${path}.${property}` : property, 'warning')
  }
  if (Buffer.byteLength(text, 'utf8') > 64 * 1024) { add('limits', '模板文件超过 64 KB'); return entry }
  const opening = /^(?:\uFEFF)?---\r?\n/.exec(text)
  if (!opening) { add('yaml_syntax', '缺少 YAML 文件头起始标记（第 1 行，第 1 列）'); diagnostics[0]!.line = 1; diagnostics[0]!.column = 1; return entry }
  const end = /^---[ \t]*\r?$/gm
  end.lastIndex = opening[0].length
  const closing = end.exec(text)
  if (!closing) { add('yaml_syntax', '缺少 YAML 文件头结束标记（第 1 行，第 1 列）'); diagnostics[0]!.line = 1; diagnostics[0]!.column = 1; return entry }
  const bodyStart = closing.index + closing[0].length
  entry.body = text.slice(bodyStart + (text[bodyStart] === '\n' ? 1 : 0))
  if (Buffer.byteLength(text.slice(0, bodyStart), 'utf8') > 32 * 1024) { add('limits', 'YAML 文件头超过 32 KB'); return entry }
  const source = text.slice(opening[0].length, closing.index), lineCounter = new LineCounter()
  const doc = parseDocument(source, { schema: 'core', uniqueKeys: true, prettyErrors: true, lineCounter })
  for (const error of [...doc.errors, ...doc.warnings]) {
    const pos = lineCounter.linePos(error.pos[0])
    const message = error.message.split('\n')[0]!.replace(/ at line \d+, column \d+:?$/, '')
    diagnostics.push({ level: 'error', code: error.code === 'RESOURCE_EXHAUSTION' ? 'limits' : 'yaml_syntax', message: `YAML 第 ${pos.line + 1} 行，第 ${pos.col} 列：${message}`, file, line: pos.line + 1, column: pos.col })
  }
  if (doc.errors.length || doc.warnings.length) {
    // 仅供定位不可用条目，不以不完整 YAML 构造定义或定义哈希。
    entry.id = /^id:\s*([a-z][a-z0-9_]{1,31})\s*$/m.exec(source)?.[1] ?? null
    return entry
  }
  // 在 toJS 前检查 AST，禁止别名展开；深度仅计容器，根映射为 1。
  let limited = false
  const inspect = (node: unknown, depth: number): void => {
    if (limited) return
    if (isAlias(node)) { add('limits', '模板文件头不允许 YAML 别名'); limited = true; return }
    if (!isCollection(node)) return
    if (depth > 6) { add('limits', 'YAML 嵌套深度超过 6'); limited = true; return }
    if (isMap(node)) for (const pair of node.items) { inspect(pair.key, depth + 1); inspect(pair.value, depth + 1) }
    else for (const child of node.items) inspect(child, depth + 1)
  }
  inspect(doc.contents, 1)
  if (limited) return entry
  if (!isMap(doc.contents)) { add('bad_structure', '文件头必须是映射对象'); return entry }
  const raw: unknown = doc.toJS({ maxAliasCount: 0 })
  if (!record(raw)) { add('bad_structure', '文件头必须是映射对象'); return entry }
  unknown(raw, ['format', 'id', 'name', 'icon', 'system', 'fields', 'list', 'title', 'actions'])
  if (raw['format'] !== 1) add('format_unsupported', '模板格式必须是 1', 'format')
  if (typeof raw['id'] !== 'string' || !/^[a-z][a-z0-9_]{1,31}$/.test(raw['id'])) add('bad_id', '模板编号须为 2–32 位小写字母、数字或下划线，并以字母开头', 'id')
  else entry.id = raw['id']
  if (!label(raw['name'])) add('bad_name', '模板名称须为 1–20 字', 'name')
  const def: NoteTemplateDefinition = {
    format: 1, id: entry.id ?? '', name: typeof raw['name'] === 'string' ? raw['name'] : '', icon: null,
    system: { domain: { show: false, default: null }, project: { show: false }, related: { show: false } },
    fields: [], list: [], title: null, actions: [],
  }
  if (raw['icon'] !== undefined) {
    const icon = raw['icon']
    if (typeof icon !== 'string' || [...new Intl.Segmenter().segment(icon)].length !== 1 || !/(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3)/u.test(icon)) add('bad_structure', '图标须为一个 emoji', 'icon')
    else def.icon = icon
  }
  if (raw['system'] !== undefined) {
    const system = raw['system']
    if (!record(system)) add('bad_structure', '系统字段必须是对象', 'system')
    else {
      unknown(system, ['domain', 'project', 'related'], 'system')
      for (const key of ['domain', 'project', 'related'] as const) {
        const v = system[key]
        if (v === undefined) continue
        if (!record(v)) { add('bad_structure', '系统字段配置必须是对象', `system.${key}`); continue }
        unknown(v, key === 'domain' ? ['show', 'default'] : ['show'], `system.${key}`)
        if (v['show'] !== undefined && typeof v['show'] !== 'boolean') add('bad_structure', '系统字段展示开关必须是布尔值', `system.${key}.show`)
        else def.system[key].show = v['show'] === undefined ? true : v['show'] as boolean
        if (key === 'domain' && v['default'] !== undefined) {
          if (v['default'] !== 'work' && v['default'] !== 'daily') add('bad_default', '默认领域只允许 work 或 daily', 'system.domain.default')
          else def.system.domain.default = v['default']
        }
      }
    }
  }
  const fields = raw['fields']
  if (fields !== undefined && !Array.isArray(fields)) add('bad_structure', '字段定义必须是数组', 'fields')
  if (Array.isArray(fields)) {
    if (fields.length > 40) add('limits', '模板字段超过 40 个', 'fields')
    const seen = new Set<string>()
    for (const [i, item] of fields.slice(0, 40).entries()) {
      const path = `fields[${i}]`
      if (!record(item)) { add('bad_structure', '字段定义必须是对象', path); continue }
      unknown(item, ['key', 'label', 'type', 'options', 'default'], path)
      const fieldKey = item['key']
      if (typeof fieldKey === 'string' && reserved(fieldKey)) add('reserved_field_key', '字段编号使用了保留字', `${path}.key`)
      else if (typeof fieldKey !== 'string' || !keyPattern.test(fieldKey)) add('bad_field_key', '字段编号格式不合法', `${path}.key`)
      if (typeof fieldKey === 'string') {
        if (seen.has(fieldKey)) add('duplicate_field_key', `字段编号「${fieldKey}」重复`, `${path}.key`)
        seen.add(fieldKey)
      }
      if (!label(item['label'])) add('bad_structure', '字段名称须为 1–20 字', `${path}.label`)
      if (!NOTE_FIELD_TYPES.includes(item['type'] as NoteFieldType)) { add('bad_field_type', '未知的字段类型', `${path}.type`); continue }
      const f: NoteTemplateField = { key: typeof fieldKey === 'string' ? fieldKey : '', label: typeof item['label'] === 'string' ? item['label'] : '', type: item['type'] as NoteFieldType, options: [], default: null }
      if (f.type === 'select' || f.type === 'multiselect') {
        const options = item['options']
        if (!Array.isArray(options) || !options.length) add('bad_options', '单选或多选字段必须提供选项', `${path}.options`)
        else {
          if (options.length > 50) add('limits', '单字段选项超过 50 个', `${path}.options`)
          const optionKeys = new Set<string>()
          for (const [n, option] of options.slice(0, 50).entries()) {
            const op = `${path}.options[${n}]`
            if (!record(option)) { add('bad_options', '选项必须是对象', op); continue }
            unknown(option, ['key', 'label'], op)
            if (typeof option['key'] !== 'string' || !keyPattern.test(option['key']) || reserved(option['key']) || optionKeys.has(option['key']) || !label(option['label'])) add('bad_options', '选项编号或名称不合法，或选项编号重复', op)
            else { f.options.push({ key: option['key'], label: option['label'] }); optionKeys.add(option['key']) }
          }
        }
      } else if (item['options'] !== undefined) add('bad_options', '该字段类型不支持选项', `${path}.options`)
      if (Object.hasOwn(item, 'default')) {
        const value = item['default']
        if ((f.type === 'date' && value === 'today') || (f.type === 'datetime' && value === 'now')) f.default = value
        else {
          try { f.default = validateFieldValue(f, value) }
          catch (e) { if (!(e instanceof NotePropsError)) throw e; add('bad_default', e.message, `${path}.default`) }
        }
      }
      def.fields.push(f)
    }
  }
  if (raw['actions'] !== undefined && !Array.isArray(raw['actions'])) add('bad_structure', '动作必须是数组', 'actions')
  if (Array.isArray(raw['actions'])) for (const [i, action] of raw['actions'].entries()) {
    if (action !== 'split_tasks' && action !== 'quick_capture') add('unknown_action', `未知动作「${String(action)}」已忽略`, `actions[${i}]`, 'warning')
    else if (!def.actions.includes(action as NoteTemplateAction)) def.actions.push(action)
  }
  if (raw['list'] !== undefined && !Array.isArray(raw['list'])) add('bad_structure', '列表列定义必须是数组', 'list')
  if (Array.isArray(raw['list'])) for (const [i, ref] of raw['list'].entries()) {
    if (typeof ref !== 'string' || (!def.fields.some(f => f.key === ref) && !['$businessDate', '$domain', '$project', '$updated', ...(def.actions.includes('split_tasks') ? ['$actions'] : [])].includes(ref))) add('bad_list_ref', `列表列「${String(ref)}」不可用，已忽略`, `list[${i}]`, 'warning')
    else if (!def.list.includes(ref)) def.list.push(ref)
  }
  if (raw['title'] !== undefined) {
    if (typeof raw['title'] !== 'string' || !isNoteTitleValid(raw['title'], def.fields)) add('bad_title_expr', '标题式含未知变量、字段类型或格式符，不预填', 'title', 'warning')
    else def.title = raw['title']
  }
  if (!diagnostics.some(d => d.level === 'error')) {
    entry.definition = normalizeNoteTemplate(def); entry.defHash = noteTemplateDefinitionHash(entry.definition); entry.status = 'ok'
  }
  return entry
}
