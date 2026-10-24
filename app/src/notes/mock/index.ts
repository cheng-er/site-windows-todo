/* 浏览器开发预览的笔记模拟数据（1.7 第三波）。
 *
 * mock-transport 在自身 switch 之前先问这里：返回 handled=false 时继续走原有分支。
 * 笔记界面线写 ./notes-mock.ts，拆出与关联线写 ./split-mock.ts，各改各的文件；
 * 两边需要共享的模拟状态（笔记、事项读取等）通过 MockNoteContext 传入。
 * 1.7 第四波起笔记只有一份：notes-mock 持有，split-mock 通过下面的读写接口改同一篇。 */
import type { Item } from '@core/types.ts'
import type { NoteDetail } from '@core/notes/note-types.ts'
import { notesMock } from './notes-mock'
import { splitMock } from './split-mock'
import { templatesMock } from '../templates/mock-templates'

/** 笔记模拟的共享读写面；由 notes-mock 实现，index 分派时放进上下文。 */
export interface MockNoteStore {
  /** 读取一篇笔记（副本）；不存在时抛 NOT_FOUND。 */
  getNote(id: string): NoteDetail
  /** 就地修改一篇笔记并递增 revision / updatedAtMs，返回修改后的副本。 */
  updateNote(id: string, mutate: (note: NoteDetail) => void): NoteDetail
  /** 全部笔记（副本，含回收站），供关联解析标题与状态。 */
  listNotes(): NoteDetail[]
}

/** 现有模拟工程的最简投影；拆出项据此保留所选工程名。 */
export interface MockProjectRef {
  id: string
  name: string
}

export interface MockNoteBaseContext {
  /** 读取当前模拟事项（只读快照）。 */
  items(): readonly unknown[]
  /** 拆出与撤销写入同一个事项源及工程绑定。 */
  addItem(item: Item, projectId: string | null): void
  removeItem(id: string): void
  /** 读取当前模拟工程（只读快照）。 */
  projects(): readonly MockProjectRef[]
  /** 模拟写入成功后让订阅方失效重拉。 */
  bump(): void
}

export interface MockNoteContext extends MockNoteBaseContext, MockNoteStore {}

export type MockNoteHandler = (method: string, params: unknown, ctx: MockNoteContext) => { handled: true; result: unknown } | { handled: false }

/** 把 notes-mock 的那份笔记读写面接进 transport 的上下文；全预览只有这一处接线。 */
export function createMockNoteContext(base: MockNoteBaseContext): MockNoteContext {
  return {
    ...base,
    getNote: id => notesMock.store.getNote(id),
    updateNote: (id, mutate) => notesMock.store.updateNote(id, mutate),
    listNotes: () => notesMock.store.listNotes(),
  }
}

// 模板方法统一由模板编辑器线的模拟处理（含保存 / 复制 / 恢复内置），排在笔记模拟之前。
// 拆出/关联方法也以 notes. 开头，先让 splitMock 认领；notesMock 对未知 notes.* 会报错，不能排在它后面。
const handlers: MockNoteHandler[] = [templatesMock, splitMock, notesMock]

export function handleNoteMock(method: string, params: unknown, ctx: MockNoteContext): { handled: true; result: unknown } | { handled: false } {
  for (const handler of handlers) {
    const out = handler(method, params, ctx)
    if (out.handled) return out
  }
  return { handled: false }
}
