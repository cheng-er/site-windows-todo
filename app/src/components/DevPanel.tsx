/* **仅开发模式**（`docs/architecture/01-架构-进程分工与传输壳.md` §5.4）。打包产物里不该有它。
 *
 * 原型期专用。
 *
 * 它的作用是把「状态清单」变成可点的开关——状态是演出来的，不是写在
 * 另一份文档里的，所以不会和界面走散。
 *
 * 实现说明：原来用的是 <details>，position:fixed 锚在底边。展开时盒子
 * 往上长，summary 会整体上移三百多像素——鼠标没动，开关已经跑了，
 * 于是"打开就关不掉"。现在改成：按钮钉死在右下角不动，面板浮在它上方。 */

import { useEffect, useRef, useState } from 'react'
import { SCENARIO_LABEL, type Scenario } from '../mock/data'
import { NET_LABEL, type NetMode } from '../lib/mock-transport'

export function DevPanel({
  scenario, onScenario, net, onNet, theme, onTheme, today, onToday, onShapes,
}: {
  scenario: Scenario
  onScenario: (s: Scenario) => void
  net: NetMode
  onNet: (n: NetMode) => void
  theme: 'light' | 'dark'
  onTheme: (t: 'light' | 'dark') => void
  today: string
  onToday: (d: string) => void
  onShapes: () => void
}) {
  const [open, setOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)

  // Esc 关 + 点外面关。开关按钮本身不动，所以不会出现"追着按钮跑"的问题。
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    const onDown = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('keydown', onKey)
    document.addEventListener('mousedown', onDown)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('mousedown', onDown)
    }
  }, [open])

  return (
    <div className="devpanel" ref={wrapRef}>
      {open && (
        <div className="devpanel-body" role="dialog" aria-label="状态开关">
          <div className="devpanel-group">
            <div>数据</div>
            <div className="segment">
              {(Object.keys(SCENARIO_LABEL) as Scenario[]).map(s => (
                <button key={s} aria-pressed={scenario === s} onClick={() => onScenario(s)}>
                  {SCENARIO_LABEL[s]}
                </button>
              ))}
            </div>
          </div>

          <div className="devpanel-group">
            <div>网络</div>
            <div className="segment">
              {(Object.keys(NET_LABEL) as NetMode[]).map(n => (
                <button key={n} aria-pressed={net === n} onClick={() => onNet(n)}>
                  {NET_LABEL[n]}
                </button>
              ))}
            </div>
          </div>

          <div className="devpanel-group">
            <div>主题</div>
            <div className="segment">
              <button aria-pressed={theme === 'light'} onClick={() => onTheme('light')}>浅色</button>
              <button aria-pressed={theme === 'dark'} onClick={() => onTheme('dark')}>深色</button>
            </div>
          </div>

          <div className="devpanel-group">
            <div>今天（验日切与逾期）</div>
            <input type="date" className="devpanel-date" value={today}
              onChange={e => onToday(e.target.value)} />
          </div>

          <div className="devpanel-group">
            <div>形态稿</div>
            <button className="devpanel-link"
              onClick={() => { setOpen(false); onShapes() }}>
              03 · 托盘 / 通知 / 首启导入 →
            </button>
          </div>
        </div>
      )}

      <button className="devpanel-toggle" aria-expanded={open} onClick={() => setOpen(v => !v)}>
        状态开关{open ? ' ✕' : ''}
      </button>
    </div>
  )
}
