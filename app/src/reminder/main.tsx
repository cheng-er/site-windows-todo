/* 提醒卡片窗入口（P1 批次 6）
 *
 * 这是**第二扇窗**，不是主界面：
 *   · 窗口是 main 建的透明无边框置顶 BrowserWindow（main/src/reminder-window.ts）；
 *   · 这里只做一件事——把 main 推下来的 ReminderCardView 画出来；
 *   · 只有一套浅色主题（1.4.4），不再先读偏好铺主题，直接挂树。
 */

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '../styles/tokens.css'
import '../styles/controls.css'
import '../styles/date-panel.css'
import './reminder.css'
import ReminderApp from './ReminderApp'

function mount(): void {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <ReminderApp />
    </StrictMode>,
  )
}

mount()
