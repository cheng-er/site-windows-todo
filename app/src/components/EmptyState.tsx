import type { ReactNode } from 'react'

/** 统一空状态模板（1.4.4 B3 · C4）：标题一句、提示一句、可选一个按钮。
 *  我的一天、全部事项、四象限、统计、搜索、日历共用，位置和份量一致（主区内容列里居中偏上）。
 *  载入失败（I1）也用这个模板，只是 tone="error" 换成出错的读法（role="alert"）。 */
export function EmptyState({ title, hint, action, className = '', tone = 'empty' }: {
  title: ReactNode
  hint?: ReactNode
  action?: { label: string; onClick: () => void; disabled?: boolean } | null
  className?: string
  tone?: 'empty' | 'error'
}) {
  return (
    <div className={`empty-state${tone === 'error' ? ' load-error' : ''}${className ? ` ${className}` : ''}`}
      role={tone === 'error' ? 'alert' : undefined}>
      <strong className="es-t">{title}</strong>
      {hint ? <p className="es-h">{hint}</p> : null}
      {action && (
        <button type="button" className="b sm es-b" disabled={action.disabled} onClick={action.onClick}>{action.label}</button>
      )}
    </div>
  )
}
