import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { motionDuration, prefersReducedMotion } from '../lib/motion'
import { IconCheck } from './icons'
import type { DoneWord } from '../lib/item'

type Intent = 'complete' | 'reopen'

export interface CompletionHandle {
  cancelPending: () => void
}

/**
 * 完成勾选框（v3 .bx：方形 17px、圆角 5，做完了填墨色、打勾）先把动作说清楚，再让列表移位。
 * 数据仍走原来的 onToggle；这里仅持有 90ms 的视觉确认，不复制领域状态。
 */
export const CompletionButton = forwardRef<CompletionHandle, {
  done: boolean
  follow?: boolean
  onToggle: () => void
  title?: string
  /** 列表行里传 -1：整行才是 tab 停靠点，勾选框靠 Enter/菜单/详情触达 */
  tabIndex?: number
  /** 叫法（修复单 6-4）：待办说「完成」，问题说「闭环」 */
  word?: DoneWord
}>(function CompletionButton({ done, follow = false, onToggle, title, tabIndex, word = '完成' }, ref) {
  const [intent, setIntent] = useState<Intent | null>(null)
  const actionTimer = useRef<number | null>(null)
  const settleTimer = useRef<number | null>(null)

  const cancelPending = useCallback(() => {
    if (actionTimer.current !== null) {
      window.clearTimeout(actionTimer.current)
      actionTimer.current = null
    }
    if (settleTimer.current !== null) {
      window.clearTimeout(settleTimer.current)
      settleTimer.current = null
    }
    setIntent(prev => (prev !== null ? null : prev))
  }, [])

  // 暴露给父级：后一次显式状态操作可同步取消尚未提交的完成动作
  useImperativeHandle(ref, () => ({ cancelPending }), [cancelPending])

  useEffect(() => () => {
    /* 只清视觉复位。确认动作故意不清：用户在 90ms 内切走页面，
       也不能把已经点下的完成操作悄悄取消。 */
    if (settleTimer.current !== null) window.clearTimeout(settleTimer.current)
  }, [])

  const activate = () => {
    if (intent) return
    if (prefersReducedMotion()) {
      onToggle()
      return
    }

    const next: Intent = done ? 'reopen' : 'complete'
    const acknowledgementMs = motionDuration('--motion-completion', 90)
    const settleMs = acknowledgementMs + motionDuration('--motion-state', 120) + 40
    setIntent(next)
    const captured = onToggle
    actionTimer.current = window.setTimeout(() => {
      actionTimer.current = null
      captured()
    }, acknowledgementMs)
    settleTimer.current = window.setTimeout(() => {
      settleTimer.current = null
      setIntent(null)
    }, settleMs)
  }

  const classes = [
    'row-box',
    follow ? 'follow' : '',
    done ? 'is-done' : '',
    intent === 'complete' ? 'motion-success motion-committing' : '',
    intent === 'reopen' ? 'motion-reopening' : '',
  ].filter(Boolean).join(' ')

  return (
    <button
      type="button"
      className={classes}
      tabIndex={tabIndex}
      onClick={e => { e.stopPropagation(); activate() }}
      aria-label={done ? `撤销${word}` : `标记${word}`}
      aria-busy={intent !== null || undefined}
      data-motion-state={intent ?? 'idle'}
      title={title ?? (done ? `撤销${word}` : follow ? `跟进中 · 点击${word}` : `标记${word}`)}
    >
      <IconCheck />
    </button>
  )
})
