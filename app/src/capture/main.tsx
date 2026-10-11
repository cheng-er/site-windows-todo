/* 随手记小窗入口（P1 批次 7）
 *
 * 第三扇窗，不是主界面：
 *   · 窗口是 main 建的透明无边框置顶 BrowserWindow（main/src/capture-window.ts）；
 *   · 日期和提醒选择器直接复用主窗口的（components/pickers.tsx），
 *     所以把主窗口那两份样式也引进来——选择器长得和主窗口一模一样；
 *     小窗自己的样式全在 capture.css，一律挂在 .qc / body.capture-body 下；
 *   · 只有一套浅色主题（1.4.4），不再先读偏好铺主题，直接挂树。
 */

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '../styles/tokens.css'
import '../styles/app.css'
import '../styles/v3.css'
import '../styles/date-panel.css'
import './capture.css'
import CaptureApp from './CaptureApp'

function mount(): void {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <CaptureApp />
    </StrictMode>,
  )
}

mount()
