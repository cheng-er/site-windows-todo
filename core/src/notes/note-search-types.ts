/* 笔记搜索的公开类型（无运行时依赖，前端可直接 import type）。实现见 note-search.ts。 */

export interface NoteSearchQuery {
  text: string
  templateId?: string
  projectId?: string | 'none'
  domain?: 'work' | 'daily'
  from?: string
  to?: string
  cursor?: string | null
  limit?: number
}

export interface NoteSearchHit {
  field: 'title' | 'body' | `props.${string}`
  snippet: string
}

export interface NoteSearchResult {
  ids: string[]
  hits: Record<string, NoteSearchHit>
  nextCursor: string | null
  empty?: true
}
