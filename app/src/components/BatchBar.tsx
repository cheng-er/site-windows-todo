import { useState } from 'react'
import type { CanonicalStatus } from '../types'
import { STATUS_LABEL } from '../types'
import { isComposing } from '../lib/ime'
import { Icon } from './icons'

/** 批量条（v3 .bbar：墨色胶囊，浮在主区底部）。只放台账整理真会用到的动作，不做成万能工具条。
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
    <div className="batchbar bbar" role="toolbar" aria-label="批量操作">
      <b className="batch-count num">已选 {count} 条</b>

      <button type="button" onClick={onMyDay}><Icon name="sun" size="s" />加到今天</button>

      <button type="button" onClick={() => onStatus(allDone ? 'OPEN' : 'DONE')}>
        <Icon name="check" size="s" />{allDone ? '撤销闭环' : '闭环'}
      </button>

      {(['OPEN', 'FOLLOW_UP'] as CanonicalStatus[]).map(s => (
        <button type="button" key={s} onClick={() => onStatus(s)}>{STATUS_LABEL[s]}</button>
      ))}

      <span className="sep" aria-hidden="true" />

      <button type="button" onClick={() => onPriority('high')}><Icon name="flagF" size="s" />高</button>
      <button type="button" onClick={() => onPriority(undefined)}>普通</button>

      <span className="sep" aria-hidden="true" />

      {naming ? (
        <span className="bbar-name">
          <input autoFocus value={name}
            placeholder="模板名" aria-label="模板名"
            onChange={e => setName(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && !isComposing(e)) commit()
              if (e.key === 'Escape') { e.stopPropagation(); setName(''); setNaming(false) }
            }} />
          <button type="button" onClick={commit}>存</button>
        </span>
      ) : (
        <button type="button" onClick={() => setNaming(true)}><Icon name="copy" size="s" />存为模板</button>
      )}

      <button type="button" className="danger" onClick={onDelete}><Icon name="trash" size="s" />删除</button>

      <button type="button" className="batch-clear" onClick={onClear} title="取消选择" aria-label="取消选择">
        <Icon name="x" size="s" />
      </button>
    </div>
  )
}
