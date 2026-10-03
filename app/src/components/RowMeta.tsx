/* 行尾小标（列表行与四象限共用，修复单 13-1 定：同一个函数）。
 *
 * 规矩：
 *   · 调用方按优先级排好 chips（列表：截止日 → 提醒 → 严重度 → 其余；
 *     四象限：截止日 → 提醒 → 其余），放不下的**从后往前**收进一枚「+N」，
 *     排在前面的只要放得下就必须留下；被收掉的内容进「+N」的 title，不丢信息。
 *   · 放得下就必须显示（返工 r1 定的口径）：标题只保底 45%，不按自然宽度先占位；
 *     小标预算 = 行宽 − 勾选框/图标等在流的固定部分 − 间距 − 标题的 45%。
 *     小标全放下还有剩余，就还给标题（标题是可收缩的 flex 项，自然吃到剩余宽度）。
 *   · 小标区只包住露出来的那几枚（flex:none），不留空白。
 *
 * 量法（四象限返工 r1＋终验 D4 定下的，原样搬过来）：首渲量每枚小标的 offsetWidth
 * 累加（offsetWidth 不依赖 offsetParent），之后按容器实际宽度决定露出几个。 */
import { useLayoutEffect, useRef, useState } from 'react'
import { fitCount } from '../lib/quad'
import { observeRowVisibility } from '../lib/row-visibility'
import { Icon } from './icons'

export interface MetaChip {
  key: string
  /** 追加在 `c` 后面的类名（`red`、`num`、`green`…），不带前导空格也可 */
  cls?: string
  label: string
  icon?: 'bell' | 'repeat' | 'sun' | 'due'
  /** 悬停提示；标签这类可能被省略的，放全文 */
  title?: string
}

const cn = (cls?: string) => {
  const t = cls?.trim()
  return t ? `c ${t}` : 'c'
}

export function RowMeta({ chips, rowContent, className = 'row-meta' }: {
  chips: MetaChip[]
  /** 行内容签名：行内容变了就作废旧的量宽结果（只改标题时行宽可能不变，
   *  不能指望 ResizeObserver 代替内容依赖，终验 8.3） */
  rowContent: string
  className?: string
}) {
  const ref = useRef<HTMLSpanElement>(null)
  const widths = useRef<number[]>([])
  const visible = useRef(false)
  const [fit, setFit] = useState<{ sig: string; n: number } | null>(null)
  const sig = JSON.stringify([rowContent, chips])
  const shown = fit?.sig === sig ? Math.min(fit.n, chips.length) : chips.length

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const measure = () => {
      if (!visible.current) return
      const row = el.parentElement
      if (!row) return
      const cs = [...el.querySelectorAll<HTMLElement>('.c:not(.more)')]
      if (cs.length === chips.length) widths.current = cs.map(c => c.offsetWidth)
      /* 宽度全 0 = 没有真布局（jsdom/隐藏）→ 全放不折叠 */
      if (!widths.current.length || widths.current.every(w => w === 0)) return
      /* 不能把当前已折叠的小标区宽度作为预算，否则无法再展开。
       * 预算 = 行宽 − 标题保底 45% − 其余在流兄弟 − 行 gap。 */
      const rowW = row.clientWidth
      const rowStyle = getComputedStyle(row)
      const rowGap = parseFloat(rowStyle.columnGap || rowStyle.gap) || 12
      const inFlow = ([...row.children] as HTMLElement[])
        .filter(c => c !== el && getComputedStyle(c).position !== 'absolute')
      const titleHold = rowW * 0.45
      const others = inFlow
        .filter(c => !c.classList.contains('row-title'))
        .reduce((s, c) => s + c.offsetWidth, 0)
      /* 同步量徽标真宽，不用估值；尚未折叠时也要预留完整「+N」。
         临时探针不进布局，量完立即移除，不影响 React 管理的子节点。 */
      const probe = document.createElement('span')
      probe.className = 'c more'
      probe.textContent = `+${chips.length}`
      probe.style.position = 'absolute'
      probe.style.visibility = 'hidden'
      el.appendChild(probe)
      const moreW = probe.offsetWidth
      probe.remove()
      const fixed = others + rowGap * inFlow.length
      const metaStyle = getComputedStyle(el)
      const metaGap = parseFloat(metaStyle.columnGap || metaStyle.gap) || 6
      const n = fitCount(widths.current, rowW - titleHold - fixed, metaGap, moreW)
      setFit(prev => prev?.sig === sig && prev.n === n ? prev : { sig, n })
    }
    const row = el.parentElement
    if (!row) return
    /* 逐行 offsetWidth 会让 content-visibility 的屏外内容被强制布局。
     * 首帧交给可见性观察器，后续只有露出的行才量小标。 */
    const off = observeRowVisibility(row, inView => {
      visible.current = inView
      if (inView) measure()
    })
    if (visible.current) measure()
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null
    if (ro && el.parentElement) ro.observe(el.parentElement)
    window.addEventListener('resize', measure)
    return () => { off(); ro?.disconnect(); window.removeEventListener('resize', measure) }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 行内容及 chips 的语义变更由 sig 表达
  }, [sig])

  if (!chips.length) return null
  return (
    <span className={className} ref={ref}>
      {chips.slice(0, shown).map(c => (
        <span key={c.key} className={cn(c.cls)} title={c.title}>
          {c.icon && <Icon name={c.icon} size="xs" />}<span className="cl">{c.label}</span>
        </span>
      ))}
      {shown < chips.length && (
        <span className="c more" title={chips.slice(shown).map(c => c.label).join('、')}>+{chips.length - shown}</span>
      )}
    </span>
  )
}
