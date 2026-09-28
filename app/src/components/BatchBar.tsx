import { useState } from 'react'
import type { CanonicalStatus } from '../types'
import { STATUS_LABEL } from '../types'
import { isComposing } from '../lib/ime'

/** 批量条。只放台账整理真会用到的动作，不做成万能工具条。
 *  破坏性的只有删除，走二次确认；其余都可撤销，不拦。 */
export function BatchBar({
  count, allDone, onStatus, onPriority, onMyDay, onDelete, onClear, onSaveTemplate,
}: {
  count: number
  allDone: boolean
  onStatus: (s: CanonicalStatus) => void
  onPriority: (p: 'high' | undefined) => void
  onMyDay: () => void
  onDelete: () => void
  onClear: () => void
  onSaveTemplate: (name: string) => void
}) {
  /* 「存为模板」要个名字。**不能用 `window.prompt`**——
   * Electron 里它是被禁用的，调了没有对话框，只在控制台留一行错误，
   * 表现就是「点了没反应」。所以就地展开一个输入框。 */
  const [naming, setNaming] = useState(false)
  const [name, setName] = useState('')
  const commit = (): void => {
    const t = name.trim()
    if (!t) return
    onSaveTemplate(t)
    setName(''); setNaming(false)
  }

  return (
    <div className="batchbar" role="toolbar" aria-label="批量操作">
      <span className="batch-count num">已选 {count} 条</span>

      <button className="btn" onClick={() => onStatus(allDone ? 'OPEN' : 'DONE')}>
        {allDone ? '撤销闭环' : '闭环'}
      </button>

      <span className="segment">
        {(['OPEN', 'FOLLOW_UP'] as CanonicalStatus[]).map(s => (
          <button key={s} onClick={() => onStatus(s)}>{STATUS_LABEL[s]}</button>
        ))}
      </span>

      <span className="segment">
        <button onClick={() => onPriority('high')}>⚑ 高</button>
        <button onClick={() => onPriority(undefined)}>普通</button>
      </span>

      <button className="btn" onClick={onMyDay}>加到今天</button>

      {naming ? (
        <span className="segment" style={{ display: 'inline-flex', gap: 4 }}>
          <input className="set-input" autoFocus value={name} style={{ width: 140 }}
            placeholder="模板名" aria-label="模板名"
            onChange={e => setName(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && !isComposing(e)) commit()
              if (e.key === 'Escape') { setName(''); setNaming(false) }
            }} />
          <button onClick={commit}>存</button>
        </span>
      ) : (
        <button className="btn" onClick={() => setNaming(true)}>存为模板</button>
      )}

      <button className="btn danger" onClick={onDelete}>删除</button>

      <button className="linkish batch-clear" onClick={onClear}>取消选择</button>
    </div>
  )
}
