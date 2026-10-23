/* 已拆出任务行的待办状态（W3-拆出与关联负责实现；签名保持不变）。 */

/** 已拆出任务行的待办状态，按块 ID（t-xxxxxxxx）索引；供预览投影与编辑器小标使用。 */
export type NoteTaskStates = Record<string, 'open' | 'done' | 'missing'>

/** 读取一篇笔记已拆出任务的待办状态；随事项变更自动刷新。占位：空对象。 */
export function useNoteTaskStates(_noteId: string | null): NoteTaskStates {
  return {}
}
