/* 桌面组件页与 main 的桥——`window.widget`（P4）
 *
 * 与主窗的 window.api 不是一个东西：
 *   · preload 是 main/src/widget-preload.ts，只暴露下面这几个；
 *   · call 进 `widget:call`，方法白名单在 main 的 ipc.ts——
 *     这里拿到的桥构造不出白名单外的调用；
 *   · 测试里没有真桥：用 installFakeBridge 塞一个假的，断言什么方法被调过。
 */

export type Envelope =
  | { ok: true; value: unknown }
  | { ok: false; code: string; message: string }

export interface WidgetBridge {
  call(method: string, params?: Record<string, unknown>, requestId?: string): Promise<Envelope>
  /** 点某条 → 主窗口定位（main 走 openItemGuarded，截屏选区中不抬主窗） */
  openItem(id: string): void
  /** 「打开主窗口」按钮 */
  openMain(): void
  /** 数据变了 → 重新拉。返回退订函数。 */
  onChanged(cb: (revision: number) => void): () => void
  /** 主窗换主题 → 跟过去。返回退订函数。 */
  onTheme(cb: (pref: string) => void): () => void
}

declare global {
  interface Window { widget?: WidgetBridge }
}

export const widgetBridge = (): WidgetBridge | null =>
  typeof window !== 'undefined' ? window.widget ?? null : null

/** 测试与截图脚本用的假桥。返回卸载函数。 */
export function installFakeBridge(fake: WidgetBridge): () => void {
  const prev = window.widget
  window.widget = fake
  return () => {
    if (prev === undefined) delete window.widget
    else window.widget = prev
  }
}
