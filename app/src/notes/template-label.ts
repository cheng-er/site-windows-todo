import type { NoteTemplateEntry } from '@core/notes/template-types.ts'

/** Broken definitions still have a human-readable filename. */
export const noteTemplateLabel = (entry: NoteTemplateEntry): string => entry.definition?.name
  ?? entry.file.split(/[\\/]/).at(-1)!.replace(/\.md$/i, '')
