/* 分层 Esc —— 弹层之间谁最后开谁先收
 *
 * 背景：以前每个弹层各自在 document 上挂 keydown，
 * 看到 Escape 就关自己。两层叠着时（详情弹出的日期选择器 + 右键菜单）
 * 一次 Esc 会把两层一起收掉——用户只想关最上面那层。
 *
 * 做法：所有弹层往同一个栈里注册回调；document 上只挂一个
 * **捕获阶段**的监听，每次只调栈顶那一个，并 stopPropagation——
 * 下层的（包括 App 的「Esc 关详情/退多选」是冒泡监听）根本收不到，
 * 分层就由栈序保证而不是靠各组件自觉。
 */

const stack: (() => void)[] = []
let listening = false

/** 栈里现在压着几层。>0 = 有模态/弹层开着——
 *  全局快捷键（Ctrl+F 之类）这时要让位，不该去抢焦点。 */
export function escDepth(): number {
  return stack.length
}

function onDocKey(e: KeyboardEvent): void {
  if (e.key !== 'Escape') return
  const top = stack[stack.length - 1]
  if (!top) return
  e.stopPropagation()
  top()
}

/** 从栈顶往下把每一层都关掉——导航类事件（点了提醒通知）用。
 *
 *  弹层的状态散在各组件里（列表的筛选、详情的日期选择器……），
 *  App 够不着；但它们打开时都在这里挂了关闭回调，按栈调一遍，
 *  各自走自己的关闭逻辑（焦点归还、状态复位），不必重建整棵树。
 *  先拍快照：回调里组件会陆续注销自己，边遍历边改栈会漏层。 */
export function dismissAllLayers(): void {
  for (const close of [...stack].reverse()) close()
}

/** 注册一层 Esc 处理。返回注销函数（组件卸载时调）。 */
export function pushEscape(onEsc: () => void): () => void {
  stack.push(onEsc)
  if (!listening && typeof document !== 'undefined') {
    document.addEventListener('keydown', onDocKey, true)
    listening = true
  }
  return () => {
    const i = stack.indexOf(onEsc)
    if (i >= 0) stack.splice(i, 1)
    if (stack.length === 0 && listening) {
      document.removeEventListener('keydown', onDocKey, true)
      listening = false
    }
  }
}
