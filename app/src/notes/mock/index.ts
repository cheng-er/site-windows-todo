/* 浏览器开发预览的笔记模拟数据（1.7 第三波）。
 *
 * mock-transport 在自身 switch 之前先问这里：返回 handled=false 时继续走原有分支。
 * 笔记界面线写 ./notes-mock.ts，拆出与关联线写 ./split-mock.ts，各改各的文件；
 * 两边需要共享的模拟状态（笔记、事项读取等）通过 MockNoteContext 传入。 */
import { notesMock } from './notes-mock'
import { splitMock } from './split-mock'
import { templatesMock } from '../templates/mock-templates'

export interface MockNoteContext {
  /** 读取当前模拟事项（只读快照）。 */
  items(): readonly unknown[]
  /** 模拟写入成功后让订阅方失效重拉。 */
  bump(): void
}

export type MockNoteHandler = (method: string, params: unknown, ctx: MockNoteContext) => { handled: true; result: unknown } | { handled: false }

// 模板方法统一由模板编辑器线的模拟处理（含保存 / 复制 / 恢复内置），排在笔记模拟之前。
const handlers: MockNoteHandler[] = [templatesMock, notesMock, splitMock]

export function handleNoteMock(method: string, params: unknown, ctx: MockNoteContext): { handled: true; result: unknown } | { handled: false } {
  for (const handler of handlers) {
    const out = handler(method, params, ctx)
    if (out.handled) return out
  }
  return { handled: false }
}
