import { createContext, useContext, useEffect } from 'react'
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import type { AppClient } from '@core/client.ts'
import type { NoteListParams, NoteListResult, NoteSummary, NoteTrashListResult } from '@core/notes/note-types.ts'
import type { NoteTemplateEntry } from '@core/notes/template-types.ts'
import { isRemotePage } from '../lib/http-transport'

export const NOTES_KEY = ['notes'] as const
export const invalidateNotes = (qc: QueryClient, membership = false) => qc.invalidateQueries({ queryKey: NOTES_KEY,
  predicate: q => membership || (q.queryKey[1] !== 'counts' && q.queryKey[1] !== 'trash') })
export const NotesClientContext = createContext<AppClient | null>(null)
export const useNotesClient = () => useContext(NotesClientContext)
export function useNoteTemplates(client: AppClient | null) {
  return useQuery({ queryKey: [...NOTES_KEY, 'templates'], queryFn: () => client!.request<NoteTemplateEntry[]>('noteTemplates.list', {}),
    enabled: !!client && !isRemotePage() })
}
export function useNotesList(client: AppClient | null, params: NoteListParams) {
  return useQuery({ queryKey: [...NOTES_KEY, 'list', params], queryFn: () => client!.request<NoteListResult>('notes.list', params),
    enabled: !!client && !isRemotePage() })
}
export function useNotesTrash(client: AppClient | null) {
  return useQuery({ queryKey: [...NOTES_KEY, 'trash'], queryFn: () => client!.request<NoteTrashListResult>('notes.trashList', {}),
    enabled: !!client && !isRemotePage() })
}
export function useNotesSubscription(client: AppClient | null) {
  const qc = useQueryClient()
  useEffect(() => client && !isRemotePage() ? client.subscribe(() => {
    void invalidateNotes(qc)
  }) : undefined, [client, qc])
}
export async function allNotes(client: AppClient): Promise<NoteSummary[]> {
  const notes: NoteSummary[] = []
  let cursor: string | undefined
  do {
    const result = await client.request<NoteListResult>('notes.list', { cursor, limit: 100 })
    notes.push(...result.notes)
    cursor = result.nextCursor ?? undefined
  } while (cursor)
  return notes
}
