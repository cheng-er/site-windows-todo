/* 设置页共用的最小行件（P2 线 A 返工 r2 · m-13）
 *
 * Row / Toggle 原在 SettingsView.tsx 里定义又导出给 AiSettings 用，
 * 两个文件互相 import。挪到这里：谁用谁 import，不再有环。 */

import type { ReactNode, Ref } from 'react'

export function Row({
  label, hint, note, children, danger, labelRef,
}: {
  label: string
  hint?: string
  /** 1.4.4 B5b：说明下面的附注（状态提示、修复链接等），12px 弱色。 */
  note?: ReactNode
  children?: ReactNode
  danger?: boolean
  /** 传了就能被程序移入焦点（tabIndex=-1），平时不进 Tab 序。 */
  labelRef?: Ref<HTMLDivElement>
}) {
  return (
    <div className={`set-row${danger ? ' danger' : ''}`}>
      <div className="set-text">
        <div className="set-label" ref={labelRef} tabIndex={labelRef ? -1 : undefined}>{label}</div>
        {hint && <div className="set-hint">{hint}</div>}
        {note}
      </div>
      <div className="set-control">{children}</div>
    </div>
  )
}

export function Toggle({ on, onChange, label, disabled = false }: {
  on: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean
}) {
  return (
    <button className={`toggle${on ? ' on' : ''}`} role="switch" aria-checked={on}
      aria-label={label} disabled={disabled} aria-disabled={disabled}
      onClick={() => { if (!disabled) onChange(!on) }}>
      <span className="knob" />
    </button>
  )
}
