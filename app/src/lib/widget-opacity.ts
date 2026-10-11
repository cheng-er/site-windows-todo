/* 1.4.4 B5b：桌面组件不透明度滑杆的取值规矩（设置 › 桌面组件 › 外观）。
 * 后端（B5a）按 0.4–1 夹取 opacity；界面用百分比，步进 5%。 */

export const OPACITY_MIN = 40
export const OPACITY_MAX = 100
export const OPACITY_STEP = 5
/** 拖动时最多每 50 ms 发一次 widget.configure；最后一个值一定发出。 */
export const OPACITY_THROTTLE_MS = 50

/** 百分比夹到 40–100、对齐到 5 的倍数。非有限数按 100 处理（后端默认 opacity:1）。 */
export function clampOpacityPct(pct: number): number {
  if (!Number.isFinite(pct)) return OPACITY_MAX
  return Math.min(OPACITY_MAX, Math.max(OPACITY_MIN, Math.round(pct / OPACITY_STEP) * OPACITY_STEP))
}
