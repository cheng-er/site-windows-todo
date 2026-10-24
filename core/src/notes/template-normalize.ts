import { createHash } from 'node:crypto'
import type { NoteTemplateDefinition } from './template-types.ts'

export function noteTemplateHash(bytes: string | Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/** 按语义次序保留数组；对象只取白名单，且总以相同次序写键。 */
export function normalizeNoteTemplate(def: NoteTemplateDefinition): NoteTemplateDefinition {
  return {
    format: 1, id: def.id, name: def.name, icon: def.icon ?? null,
    system: {
      domain: { show: def.system.domain.show, default: def.system.domain.default ?? null },
      project: { show: def.system.project.show }, related: { show: def.system.related.show },
    },
    fields: def.fields.map(f => ({
      key: f.key, label: f.label, type: f.type,
      options: f.options.map(o => ({ key: o.key, label: o.label })),
      default: Array.isArray(f.default) ? [...f.default] : f.default ?? null,
    })),
    list: [...def.list], title: def.title ?? null, actions: [...def.actions],
  }
}

export function canonicalNoteTemplateJson(def: NoteTemplateDefinition): string {
  return JSON.stringify(normalizeNoteTemplate(def))
}

export function noteTemplateDefinitionHash(def: NoteTemplateDefinition): string {
  return noteTemplateHash(canonicalNoteTemplateJson(def))
}
