/* 桌面组件窗入口（P4）
 *
 * 这是又一扇窗，不是主界面：
 *   · 窗口是 main 建的无边框小组件（main/src/widget-window.ts）；
 *   · 这里只把主窗推下来的偏好与数据画出来；
 *   · 只有一套浅色主题（1.4.4）：窗口底色与 tokens.css 的 --bg 同值，不再推主题。
 */

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '../styles/tokens.css'
/* controls.css 里有图标基础规则 svg.i（fill:none + stroke:currentColor）——
 * 三扇窗（主窗/随手记/提醒卡）共用这一份，组件窗引同一份，不在 widget.css 另抄。 */
import '../styles/controls.css'
import './widget.css'
import WidgetApp from './WidgetApp'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <WidgetApp />
  </StrictMode>,
)
