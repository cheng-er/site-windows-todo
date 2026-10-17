import './lib/perf'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App.tsx'

/* 自绘标题栏（v4 §6.3）：右上角系统按钮占的宽度写进 --wco-r
 * （tokens.css 默认 0，远程浏览器里保持 0） */
const wco = (navigator as Navigator & {
  windowControlsOverlay?: {
    visible: boolean
    getTitlebarAreaRect(): DOMRect
    addEventListener(t: 'geometrychange', f: () => void): void
  }
}).windowControlsOverlay
function syncWco(): void {
  const root = document.documentElement
  if (wco?.visible) {
    const r = wco.getTitlebarAreaRect()
    root.style.setProperty('--wco-r', `${Math.max(0, Math.round(window.innerWidth - (r.x + r.width)))}px`)
  } else if (window.api) {
    root.style.setProperty('--wco-r', '138px')   /* Electron 里拿不到几何时的兜底：3 × 46 */
  }
}
syncWco()
wco?.addEventListener('geometrychange', syncWco)
window.addEventListener('resize', syncWco)

/* 窗口失焦时标题栏带文字变淡（v4 §6.5；CSS 是 v3.css 的 .win-blur 规则） */
function syncFocus(): void { document.documentElement.classList.toggle('win-blur', !document.hasFocus()) }
window.addEventListener('focus', syncFocus)
window.addEventListener('blur', syncFocus)
syncFocus()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
