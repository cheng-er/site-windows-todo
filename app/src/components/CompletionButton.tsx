import { useEffect, useRef, useState } from 'react'
import { motionDuration, prefersReducedMotion } from '../lib/motion'
import { IconCheck } from './icons'

type Intent = 'complete' | 'reopen'

/**
 * 完成圈先把动作说清楚，再让列表移位。
 * 数据仍走原来的 onToggle；这里仅持有 140ms 的视觉意图，不复制领域状态。
 */
export function CompletionButton({
  done, follow = false, onToggle, title,
}: {
  done: boolean
  follow?: boolean
  onToggle: () => void
  title?: string
}) {
  const [intent, setIntent] = useState<Intent | null>(null)
  const settleTimer = useRef<number | null>(null)

  useEffect(() => () => {
    /* 只清视觉复位。确认动作故意不清：用户在 140ms 内切走页面，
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
    const acknowledgementMs = motionDuration('--motion-ack', 140)
    const settleMs = acknowledgementMs + motionDuration('--motion-state', 210) + 40
    setIntent(next)
    window.setTimeout(onToggle, acknowledgementMs)
    settleTimer.current = window.setTimeout(() => setIntent(null), settleMs)
  }

  const classes = [
    'row-circle',
    follow ? 'follow' : '',
    done ? 'is-done' : '',
    intent === 'complete' ? 'motion-success motion-committing' : '',
    intent === 'reopen' ? 'motion-reopening' : '',
  ].filter(Boolean).join(' ')

  return (
    <button
      type="button"
      className={classes}
      onClick={e => { e.stopPropagation(); activate() }}
      aria-label={done ? '撤销闭环' : '标记完成'}
      aria-busy={intent !== null || undefined}
      data-motion-state={intent ?? 'idle'}
      title={title ?? (done ? '撤销闭环' : follow ? '跟进中 · 点击闭环' : '标记完成')}
    >
      <IconCheck />
    </button>
  )
}
