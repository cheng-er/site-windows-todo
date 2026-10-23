/* 拆出待办与关联（1.7 第三波，W3-拆出与关联负责）的对外组件。
 *
 * 笔记界面线（W3-笔记界面）与事项详情只从这里（组件）和 ./task-states（钩子与类型）import，并行实施时不改对方文件。
 * 现在是占位实现：不渲染任何东西、不发请求；W3-拆出与关联把它们换成真实组件，
 * 签名保持不变（需要加可选参数可以，不能删改已有参数）。 */
import type { ReactNode } from 'react'

/** 编辑器工具栏上的「拆出待办…」按钮与确认弹层（仅模板带 split_tasks 动作时由页面渲染）。
 *  `onCommitted` 在拆分提交成功后调用，页面据此重拉笔记（正文已写入块标记、revision 已变）。 */
export function NoteSplitAction(_props: { noteId: string; revision: number; disabled?: boolean; onCommitted?(): void }): ReactNode {
  return null
}

/** 笔记右栏：拆出的待办、相关事项与笔记（含添加 / 移除关联）、改动历史与撤销。 */
export function NoteLinksRail(_props: { noteId: string; onChanged?(): void }): ReactNode {
  return null
}

/** 事项详情里的「来自」摘要条与「相关笔记」。 */
export function ItemNoteLinks(_props: { itemId: string }): ReactNode {
  return null
}
