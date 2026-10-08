import { useLayoutEffect, useRef, useState } from 'react'
import type { CanonicalStatus } from '../types'
import { STATUS_LABEL } from '../types'
import { isComposing } from '../lib/ime'
import { Icon } from './icons'
import { ItemMenu } from './ItemMenu'

/** 批量条（v3 .bbar：墨色胶囊，浮在主区底部）。只放台账整理真会用到的动作，不做成万能工具条。
 *  破坏性的只有删除，走二次确认；其余都可撤销，不拦。
 *
 *  修复单 15-1（设计方定 A）：照 v3 精简——加到今天、完成/闭环、优先级 ▾、存为模板、删除、取消。
 *  功能一个不少：「高 / 普通」收进优先级下拉；「跟进中 / 未处理」收进完成按钮旁的 ▾。
 *  叫法（修复单 6-4）：选中全是待办说「完成」，全是问题说「闭环」，混选说「完成 / 闭环」。 */
export function BatchBar({
  count, allDone, kinds = { task: 0, issue: 0 }, onStatus, onPriority, onMyDay, onDelete, onClear, onSaveTemplate,
}: {
  count: number
  allDone: boolean
  /** 选中里待办、问题各几条（记录不参与完成） */
  kinds?: { task: number; issue: number }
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
  const [menu, setMenu] = useState<{ kind: 'status' | 'priority'; x: number; y: number; anchor: HTMLButtonElement } | null>(null)
  const openMenu = (kind: 'status' | 'priority') => (e: React.MouseEvent<HTMLButtonElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    setMenu({ kind, x: r.left, y: r.top, anchor: e.currentTarget })
  }
  const word = kinds.issue > 0 && kinds.task === 0 ? '闭环' : kinds.task > 0 && kinds.issue === 0 ? '完成' : '完成 / 闭环'
  const noTasks = kinds.task + kinds.issue === 0

  /* 栏是 position:fixed，水平位置对准纸页中线；左右两边都不许出主区的可见范围
   * （左不压进索引栏，右不越过窗口/滚动条，返工 r2 · F1）。
   * 主区放不下整条栏时切到紧凑态：按钮只留图标（title/aria-label 写全名），模板名输入框缩窄；
   * 不换行、不越界。是否紧凑按「这个状态下完整栏的宽度」判断，记下来，避免来回跳。
   * 纸页随窗口宽度、索引栏收起/展开而移动，所以量纸页、主区和栏本身，变了就重量。 */
  const barRef = useRef<HTMLDivElement>(null)
  const [left, setLeft] = useState<number | null>(null)
  const [compact, setCompact] = useState(false)
  const fullW = useRef<Record<string, number>>({})
  const stateKey = naming ? 'naming' : 'plain'
  const live = useRef({ compact, stateKey })
  useLayoutEffect(() => { live.current = { compact, stateKey } })
  useLayoutEffect(() => {
    const bar = barRef.current
    const sheet = bar?.closest<HTMLElement>('.sheet')
    if (!bar || !sheet) return
    const measure = () => {
      const r = sheet.getBoundingClientRect()
      if (r.width === 0) return
      const { compact: isCompact, stateKey: key } = live.current
      if (!isCompact) fullW.current[key] = bar.offsetWidth
      const hostEl = sheet.parentElement
      const host = hostEl?.getBoundingClientRect()
      let lo = -Infinity, hi = Infinity
      if (hostEl && host && host.width > 0) {
        const sbw = Math.max(0, hostEl.offsetWidth - hostEl.clientWidth)
        lo = host.left + 8
        hi = Math.min(host.right - sbw, window.innerWidth) - 8
      }
      const want = fullW.current[key] ?? bar.offsetWidth
      const needCompact = Number.isFinite(lo) && want > hi - lo
      if (needCompact !== isCompact) setCompact(needCompact)
      const half = (needCompact === isCompact ? bar.offsetWidth : Math.min(bar.offsetWidth, hi - lo)) / 2
      let mid = r.left + r.width / 2
      mid = Math.max(mid, lo + half)
      mid = Math.min(mid, hi - half)
      mid = Math.round(mid)
      setLeft(prev => (prev === mid ? prev : mid))
    }
    measure()
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    ro?.observe(sheet)
    ro?.observe(bar)
    if (sheet.parentElement) ro?.observe(sheet.parentElement)
    window.addEventListener('resize', measure)
    return () => { ro?.disconnect(); window.removeEventListener('resize', measure) }
  }, [])

  return (
    <div ref={barRef} className={`batchbar bbar${compact ? ' compact' : ''}`} role="toolbar" aria-label="批量操作"
      style={left === null ? undefined : { left }}>
      <b className="batch-count num">已选 {count} 条</b>

      <button type="button" onClick={onMyDay} disabled={noTasks} aria-label="都加到今天" title="都加到今天"><Icon name="sun" size="s" /><span className="lb">都加到今天</span></button>

      <span className="bbar-split">
        <button type="button" disabled={noTasks} onClick={() => onStatus(allDone ? 'OPEN' : 'DONE')}
          aria-label={allDone ? `撤销${word}` : word} title={allDone ? `撤销${word}` : word}>
          <Icon name="check" size="s" /><span className="lb">{allDone ? `撤销${word}` : word}</span>
        </button>
        <button type="button" disabled={noTasks} className="caret" aria-label="改状态" aria-haspopup="menu" title="改状态"
          aria-expanded={menu?.kind === 'status'} onClick={openMenu('status')}>
          <Icon name="chevD" size="xs" />
        </button>
      </span>

      <button type="button" disabled={noTasks} aria-haspopup="menu" aria-expanded={menu?.kind === 'priority'} onClick={openMenu('priority')}
        aria-label="优先级" title="优先级">
        <Icon name="flag" size="s" /><span className="lb">优先级</span><Icon name="chevD" size="xs" />
      </button>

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
        <button type="button" onClick={() => setNaming(true)} aria-label="存为模板" title="存为模板"><Icon name="copy" size="s" /><span className="lb">存为模板</span></button>
      )}

      <span className="sep" aria-hidden="true" />

      <button type="button" className="danger" onClick={onDelete} aria-label="删除" title="删除"><Icon name="trash" size="s" /><span className="lb">删除</span></button>

      <button type="button" className="batch-clear" onClick={onClear} title="取消选择" aria-label="取消选择">
        <Icon name="x" size="s" />
      </button>

      {menu && !noTasks && (
        <ItemMenu x={menu.x} y={menu.y} anchor={menu.anchor} above onClose={() => setMenu(null)}
          title={menu.kind === 'priority' ? '优先级' : '状态'}
          actions={menu.kind === 'priority' ? [
            { key: 'high', label: '高', run: () => onPriority('high') },
            { key: 'normal', label: '普通', run: () => onPriority(undefined) },
          ] : [
            { key: 'follow', label: `改成${STATUS_LABEL.FOLLOW_UP}`, run: () => onStatus('FOLLOW_UP') },
            { key: 'open', label: `改回${STATUS_LABEL.OPEN}`, run: () => onStatus('OPEN') },
          ]} />
      )}
    </div>
  )
}
