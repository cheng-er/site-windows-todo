import type { ReactNode } from 'react'
import { useInfiniteQuery } from '@tanstack/react-query'
import type { NoteListResult } from '@core/notes/note-types.ts'
import { NOTES_KEY, useNotesClient, useNoteTemplates } from '../notes/queries'
import { openNote } from '../notes/nav'

/** 第三波填入工程笔记分组；本波不输出空标题或占位内容。 */
export function ProjectNotesSlot({ children, projectId }: { children?: ReactNode; projectId?: string | null }) {
  const client = useNotesClient()
  const templates = useNoteTemplates(client)
  const q = useInfiniteQuery({ queryKey: [...NOTES_KEY, 'project', projectId], initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => client!.request<NoteListResult>('notes.list', { projectId: projectId ?? 'none', cursor: pageParam }),
    enabled: !!client && projectId !== undefined, getNextPageParam: result => result.nextCursor ?? undefined })
  if (!client || projectId === undefined) return children ?? null
  const notes = q.data?.pages.flatMap(p => p.notes) ?? []
  return <section className="notes-project-group" aria-label="工程笔记"><h2>笔记 <small>{notes.length}{q.hasNextPage ? '+' : ''}</small></h2>
    {q.isPending ? <p role="status">正在读取工程笔记…</p> : q.isError ? <p role="alert">工程笔记载入失败 <button type="button" onClick={() => void q.refetch()}>重试</button></p> : !notes.length ? <p className="notes-hint">这个工程还没有笔记</p> : notes.map(n => <button type="button" className="notes-project-row" key={n.id} onClick={() => openNote(n.id)}><span>{n.title || '未命名笔记'}</span><small>{templates.data?.find(t => t.id === n.templateId)?.definition?.name ?? n.templateId}</small><time>{n.businessDate}</time></button>)}
    {q.hasNextPage && <button type="button" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>更多工程笔记</button>}
  </section>
}
