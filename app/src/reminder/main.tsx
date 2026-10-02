/* 提醒卡片窗入口（P1 批次 6）
 *
 * 这是**第二扇窗**，不是主界面：
 *   · 窗口是 main 建的透明无边框置顶 BrowserWindow（main/src/reminder-window.ts）；
 *   · 这里只做一件事——把 main 推下来的 ReminderCardView 画出来；
 *   · 主题跟主窗走同一份偏好（ui-state.json 的 theme），先铺主题再挂树，
 *     免得深色用户每次弹卡都闪一下白。
 */

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '../styles/tokens.css'
import '../styles/controls.css'
import '../styles/date-panel.css'
import './reminder.css'
import { applyTheme, resolveTheme, systemPrefersDark } from '../lib/theme'
import { loadUiPrefs } from '../lib/ui-prefs'
import ReminderApp from './ReminderApp'

function mount(): void {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <ReminderApp />
    </StrictMode>,
  )
}

/* 偏好拿不到就用系统深浅——loadUiPrefs 内部不抛，失败一律回空偏好；
 * 偏好读取失败不该升级为「提醒弹不出来」。 */
void loadUiPrefs().then(snap => {
  applyTheme(resolveTheme(snap.prefs.theme ?? 'system', systemPrefersDark()))
  mount()
})
