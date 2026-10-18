export const MEMORY_TYPES = ['纠正', '偏好', '做法', '背景'] as const
export interface Memory {
  id: string
  type: typeof MEMORY_TYPES[number]
  scope: string
  basis: '明说' | '看出来'
  source: string | string[]
  created: string
  updated: string
  status: '有效' | '已被取代' | '已停用'
  supersededBy: string | null
  text: string
}
export interface MemoryIndex {
  lines: string[]
  errors: { file: string; reason: string }[]
}
export interface MemoryRecent extends MemoryIndex {
  changes: { at: string; opId: string; actor: { client: string; session?: string }; action: string;
    memories: Memory[]; undone: boolean }[]
}
