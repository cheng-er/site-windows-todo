import type { ReactNode } from 'react'

/** 第三波填入工程笔记分组；本波不输出空标题或占位内容。 */
export function ProjectNotesSlot({ children }: { children?: ReactNode }) {
  return children ?? null
}
