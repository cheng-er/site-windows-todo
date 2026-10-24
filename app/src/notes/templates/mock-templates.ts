/* 仅浏览器预览的内存传输；生产保存仍由 core 完整解析、SHA-256 与原子写。
 * 注册方式见交付说明；不接触模板目录或用户数据。 */
import { parseDocument } from 'yaml'
import { BUILTIN_NOTE_TEMPLATES } from '@core/notes/builtin/index.ts'
import type { NoteTemplateDefinition, NoteTemplateEntry, NoteTemplateField, NoteTemplateSaveInput } from '@core/notes/template-types.ts'
import type { MockNoteHandler } from '../mock/index'
import { copyTarget, serializeTemplate, validateTemplateForm } from './template-form'

function previewHash(text: string) {
  let hash = 2166136261
  for (const char of text) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619)
  return (hash >>> 0).toString(16).padStart(8, '0').repeat(8)
}

function parsePreview(text: string, file: string): NoteTemplateEntry {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/.exec(text)
  const doc = parseDocument(match?.[1] ?? '', { schema: 'core', uniqueKeys: true })
  if (!match || doc.errors.length) return { file, text, id: null, fileHash: previewHash(text), defHash: null, status: 'unavailable', definition: null, body: '', diagnostics: [{ level: 'error', code: 'yaml_syntax', file, line: 1, message: '文件头无法解析' }] }
  const raw = doc.toJS() as NoteTemplateDefinition
  const system = raw.system
  const definition: NoteTemplateDefinition = { format: 1, id: raw.id, name: raw.name, icon: raw.icon ?? null,
    system: { domain: { show: !!system?.domain && system.domain.show !== false, default: system?.domain?.default ?? null }, project: { show: !!system?.project && system.project.show !== false }, related: { show: !!system?.related && system.related.show !== false } },
    fields: (raw.fields ?? []).map((field: NoteTemplateField) => ({ ...field, options: field.options ?? [], default: field.default ?? null })),
    list: raw.list ?? [], title: raw.title ?? null, actions: raw.actions ?? [],
  }
  const diagnostics = validateTemplateForm(definition, file)
  const ok = !diagnostics.some(d => d.level === 'error')
  return { file, text, id: raw.id, fileHash: previewHash(text), defHash: ok ? previewHash(JSON.stringify(definition)) : null, status: ok ? 'ok' : 'unavailable', definition: ok ? definition : null, body: match[2], diagnostics }
}

export function createMockTemplateEntries(): NoteTemplateEntry[] {
  return [
    ...BUILTIN_NOTE_TEMPLATES.map((b, i) => {
      const entry = parsePreview(b.text, b.file), definition = structuredClone(entry.definition!)
      definition.icon = ['👥', '💭', '📖'][i]
      if (b.id === 'meeting') definition.list = [...definition.list, '$project']
      return parsePreview(serializeTemplate(entry, definition, entry.body), entry.file)
    }),
    { id: 'experiment', file: '试验记录.md', text: '', body: '', fileHash: 'broken', defHash: null, status: 'unavailable', definition: null,
      diagnostics: [{ level: 'error', code: 'bad_field_type', message: '第 8 行：字段类型无效', file: '试验记录.md', line: 8 }] },
  ]
}

export const mockNoteTemplates = createMockTemplateEntries()

export function createTemplateMock(initial: NoteTemplateEntry[] = createMockTemplateEntries(), shared = false): MockNoteHandler {
  const entries = shared ? initial : structuredClone(initial)
  return (method, params, ctx) => {
    if (!method.startsWith('noteTemplates.')) return { handled: false }
    const input = params as NoteTemplateSaveInput & { id: string }
    const done = (result: unknown, changed = false) => { if (changed) ctx.bump(); return { handled: true as const, result: structuredClone(result) } }
    if (method === 'noteTemplates.list') return done(entries)
    if (method === 'noteTemplates.get') return done(entries.find(e => e.id === input.id) ?? null)
    if (method === 'noteTemplates.openFolder') return done(null)
    const store = (file: string, text: string, expected: string | null) => {
      const previous = entries.find(e => e.file === file)
      const parsed = parsePreview(text, file)
      if (entries.some(e => e.file !== file && e.id === parsed.id)) parsed.diagnostics.push({ level: 'error', code: 'duplicate_template_id', file, message: '模板编号已被占用' })
      if (parsed.diagnostics.some(d => d.level === 'error')) return done({ diagnostics: parsed.diagnostics })
      if ((previous?.fileHash ?? null) !== expected) return done({ conflict: { text: previous?.text ?? null, fileHash: previous?.fileHash ?? null } })
      if (previous) entries.splice(entries.indexOf(previous), 1, parsed)
      else entries.push(parsed)
      return done({ entry: parsed }, true)
    }
    if (method === 'noteTemplates.save') return store(input.file ?? entries.find(e => e.id === input.id)?.file ?? `${input.id}.md`, input.text, input.expectedFileHash)
    if (method === 'noteTemplates.duplicate') {
      const original = entries.find(e => e.id === input.id)
      if (!original?.definition) throw new Error('找不到可复制的模板')
      const target = copyTarget(original, entries)
      const def = { ...original.definition, id: target.id, name: `${[...original.definition.name].slice(0, 16).join('')}（副本）` }
      return store(target.file, serializeTemplate(original, def, original.body), null)
    }
    if (method === 'noteTemplates.restoreBuiltin') {
      const builtin = BUILTIN_NOTE_TEMPLATES.find(b => b.id === input.id)
      if (!builtin) throw new Error('找不到内置模板')
      const occupied = entries.filter(e => e.id === input.id)
      if (occupied.length) return done({ diagnostics: [{ level: 'error', code: 'duplicate_template_id', file: builtin.file, message: `内置模板编号已被占用：${occupied.map(e => e.file).join('、')}` }] })
      return store(builtin.file, builtin.text, null)
    }
    return { handled: false }
  }
}

export const templatesMock = createTemplateMock(mockNoteTemplates, true)
