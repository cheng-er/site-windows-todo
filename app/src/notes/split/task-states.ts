import type { NoteRelations } from '@core/notes/split-types.ts'
import { useLive, useSplitClient } from './client'

/** 已拆出任务行的待办状态，按块 ID（t-xxxxxxxx）索引；供预览投影与编辑器小标使用。 */
export type NoteTaskStates = Record<string, 'open' | 'done' | 'missing'>

/** 读取已拆出任务的状态，订阅现有 AppClient 失效通知，卸载时退订。 */
export function useNoteTaskStates(noteId: string | null): NoteTaskStates {
  const client = useSplitClient()
  const result = useLive<NoteRelations>(noteId ? client : null, 'notes.links.forNote', { noteId })
  return result.data?.taskStates ?? {}
}
