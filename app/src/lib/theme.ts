/* 主题：纸色 / 暖墨 / 跟随系统（P1 批次 3）
 *
 * 偏好存三态（ui-state.json 的 prefs.theme）：light = 纸色，dark = 暖墨，system = 跟随系统；
 * 没存过就当 system。界面上真正生效的只有两态，写在 <html data-theme> 上。
 *
 * 跟随系统只在渲染进程里用 matchMedia 判断，系统切换深浅时立即换。
 * **不去设置 main 的 nativeTheme.themeSource**：托盘图标靠 nativeTheme 读系统状态，
 * 改了它会连带让托盘跟着界面主题走。
 */

import { useSyncExternalStore } from 'react'

export type ThemePref = 'light' | 'dark' | 'system'
export type Theme = 'light' | 'dark'

const QUERY = '(prefers-color-scheme: dark)'

export const resolveTheme = (pref: ThemePref, systemDark: boolean): Theme =>
  pref === 'system' ? (systemDark ? 'dark' : 'light') : pref

function media(): MediaQueryList | null {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return null
  try { return window.matchMedia(QUERY) } catch { return null }
}

/** 系统此刻是不是深色。没有 matchMedia（单测环境）一律当浅色。 */
export function systemPrefersDark(): boolean {
  return media()?.matches === true
}

function subscribe(onChange: () => void): () => void {
  const mq = media()
  if (!mq) return () => {}
  if (typeof mq.addEventListener === 'function') {
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }
  /* 老接口兜底（Safari 13 以前；Electron 用不到，留着防单测里的简易假对象） */
  if (typeof mq.addListener === 'function') {
    mq.addListener(onChange)
    return () => mq.removeListener(onChange)
  }
  return () => {}
}

/** 系统深浅，随系统切换实时更新。 */
export function useSystemDark(): boolean {
  return useSyncExternalStore(subscribe, systemPrefersDark, () => false)
}

export function applyTheme(t: Theme): void {
  document.documentElement.setAttribute('data-theme', t)
}
