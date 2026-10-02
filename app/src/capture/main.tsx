/* 随手记小窗入口（P1 批次 7）
 *
 * 第三扇窗，不是主界面：
 *   · 窗口是 main 建的透明无边框置顶 BrowserWindow（main/src/capture-window.ts）；
 *   · 日期和提醒选择器直接复用主窗口的（components/pickers.tsx），
 *     所以把主窗口那两份样式也引进来——选择器长得和主窗口一模一样；
 *     小窗自己的样式全在 capture.css，一律挂在 .qc / body.capture-body 下；
 *   · 主题跟主窗走同一份偏好，先铺主题再挂树，免得深色用户每次弹出都闪一下白。
 */

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '../styles/tokens.css'
import '../styles/app.css'
import '../styles/v3.css'
import '../styles/date-panel.css'
import './capture.css'
import { applyTheme, resolveTheme, systemPrefersDark } from '../lib/theme'
import { loadUiPrefs } from '../lib/ui-prefs'
import CaptureApp from './CaptureApp'

function mount(): void {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <CaptureApp />
    </StrictMode>,
  )
}

void loadUiPrefs().then(snap => {
  applyTheme(resolveTheme(snap.prefs.theme ?? 'system', systemPrefersDark()))
  mount()
})
