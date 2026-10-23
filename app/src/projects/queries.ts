import { createContext, useContext } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { AppClient } from '@core/client.ts'
import type { Project } from '@core/project-types.ts'
import { isRemotePage } from '../lib/http-transport'

export const PROJECTS_KEY = ['projects'] as const
export const PROJECT_BINDINGS_KEY = ['project-bindings'] as const

export function useProjects(client: AppClient) {
  const qc = useQueryClient()
  const enabled = !isRemotePage()
  const projects = useQuery({ queryKey: PROJECTS_KEY,
    queryFn: () => client.request<Project[]>('projects.list', { includeArchived: true }), enabled })
  const bindings = useQuery({ queryKey: PROJECT_BINDINGS_KEY,
    queryFn: () => client.request<Record<string, string>>('projects.bindings'), enabled })
  return {
    enabled, projects: projects.data ?? [], bindings: bindings.data ?? {},
    loading: enabled && (projects.isPending || bindings.isPending),
    error: projects.error ?? bindings.error,
    retry: () => { void projects.refetch(); void bindings.refetch() },
    async mutate<T>(method: string, params: Record<string, unknown>): Promise<T> {
      try { return await client.mutate<T>(method, params) }
      finally {
        await Promise.all([qc.invalidateQueries({ queryKey: PROJECTS_KEY }), qc.invalidateQueries({ queryKey: PROJECT_BINDINGS_KEY })])
      }
    },
  }
}

export type ProjectsData = ReturnType<typeof useProjects>
export const ProjectsContext = createContext<ProjectsData | null>(null)
export const useProjectsData = () => useContext(ProjectsContext)
export const projectLabel = (projects: Project[], id: string | null | undefined): string => {
  if (!id) return '未分配'
  const p = projects.find(p => p.id === id)
  return p ? `${p.name}${p.archivedAtMs !== null ? '（已归档）' : ''}` : '工程不可用'
}
