/* 输入法组词判定 —— 所有「回车即提交 / 即新建」的文本框共用这一条（B3）
 *
 * 中文输入法组词时按 Enter 是「选字」，不是「提交」。
 * `isComposing` 是标准标志；`keyCode === 229` 是部分环境（旧实现、某些输入法）
 * 只给这个标志时的兜底。各处各写一遍就会各自漏——底部添加框就是这么漏的。 */
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'

export function isComposing(e: ReactKeyboardEvent | KeyboardEvent): boolean {
  const n: KeyboardEvent = 'nativeEvent' in e ? e.nativeEvent : e
  return n.isComposing || n.keyCode === 229
}
