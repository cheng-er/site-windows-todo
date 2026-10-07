/* 桌面组件窗入口（P4）
 *
 * 这是又一扇窗，不是主界面：
 *   · 窗口是 main 建的无边框小组件（main/src/widget-window.ts）；
 *   · 这里只把主窗推下来的偏好与数据画出来；
 *   · 主题跟主窗走同一份偏好（widget.settings 里的 theme），先铺主题再挂树，
 *     免得深色用户每次开组件都闪一下白。
 */

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '../styles/tokens.css'
/* controls.css 里有图标基础规则 svg.i（fill:none + stroke:currentColor）——
 * 三扇窗（主窗/随手记/提醒卡）共用这一份，组件窗引同一份，不在 widget.css 另抄。 */
import '../styles/controls.css'
import './widget.css'
import { applyTheme, resolveTheme, systemPrefersDark } from '../lib/theme'
import WidgetApp from './WidgetApp'

/* 首屏主题：先按系统深浅铺（widget.settings 回来前不闪白），
 * 组件挂载后自己接 widget:theme 跟主窗偏好走。 */
applyTheme(resolveTheme('system', systemPrefersDark()))

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <WidgetApp />
  </StrictMode>,
)
