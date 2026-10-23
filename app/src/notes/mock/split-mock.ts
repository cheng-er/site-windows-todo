/* W3-拆出与关联：notes.split.* / notes.links.* / undo.* / notes.history 的浏览器预览模拟。占位：一律不处理。 */
import type { MockNoteHandler } from './index'

export const splitMock: MockNoteHandler = () => ({ handled: false })
