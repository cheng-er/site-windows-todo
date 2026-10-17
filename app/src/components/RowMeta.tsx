/* 行尾文字（列表行与四象限共用，修复单 13-1 定：同一个函数；1.4.4 B3 由小标改为一段提示灰文字）。
 *
 * 规矩：
 *   · 段落顺序由 lib/row-tail 排好，放不下的**从后往前丢**，排在前面的只要放得下就必须留下；
 *     不再出「+N」——被丢的段并进行尾的 title，信息不丢。
 *   · 放得下就必须显示（返工 r1 定的口径）：标题只保底 45%，不按自然宽度先占位；
 *     文字预算 = 行宽 − 勾选框等在流的固定部分 − 间距 − 标题的 45%。
 *   · 行尾只包住露出来的那几段（flex:none），靠右贴边；标题 flex:1 吃掉剩余宽度，
 *     截断与否都不挪动行尾（L4）。
 *   · 段与段之间的「 · 」由 CSS ::before 画，量宽时已经算在每段的 offsetWidth 里。
 *
 * 量法（四象限返工 r1＋终验 D4 定下的，原样搬过来）：首渲量每段的 offsetWidth
 * 累加（offsetWidth 不依赖 offsetParent），之后按容器实际宽度决定露出几段。
 *
 * 操作按钮让位（1.4.4 B3 返工 r1）：⋯、「加到今天」、四象限的「↑ 重要 / ☀ 今天」浮在行尾（绝对定位），
 * 悬停 / 行内有焦点 / 选中时才出现。出现时行尾不能被压成半个字，所以同时算两套：
 *   · 平时露 n 段；
 *   · 按钮出现后，按钮左缘往左再留 8px，剩下的宽度能放几段（nActs）——第 nActs 段以后挂 .ms-ao，
 *     CSS 在按钮出现的那几种状态下把它们整段藏掉，并给行尾补上 --acts-w 的右内边距，
 *     露出来的段整体左移到按钮左边。按钮宽度用真实布局量（getBoundingClientRect），不写死。
 * 没有行尾段的行也渲染一个空的行尾，靠同一份右内边距把标题挤短，标题不会被按钮压住。
 *
 * 返工 r2：
 *   · R1 段宽缓存和当前显隐分开：每段的固有宽度按下标缓存（随行内容签名作废），只收「此刻真的在版面上」
 *     的段；正被 .ms-ao 藏掉的段量出来是 0，沿用已知宽度，不能把 0 写回去——否则重测时会把它当成
 *     免费段放回来，标题保底 45% 失效、来回跳。签名一变，首渲一定不带 .ms-ao，全部段都可测。
 *   · R2 主按钮（四象限「↑ 重要 / ↓ 不重要」「☀ 今天」、列表「加到今天」）按这一行实际剩下的宽度决定显不显示：
 *     剩余 = 行宽 − 勾选框 / 体检标点等在流部分和间距 − 标题 45%（行宽是 row-line 的实际宽，
 *     详情停靠、体检标点都已算在里面）。整套按钮层放不下时给行尾挂 .nopri，CSS 把主按钮藏掉，
 *     只留 ⋯（菜单里仍有这些操作），让位宽度改按 ⋯ 算。不靠底色遮字，也不放宽标题保底。
 *     主按钮藏起来后量不到，它们比 ⋯ 多出的宽度同样按签名缓存。 */
import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { fitCount } from '../lib/quad'
import { observeRowVisibility } from '../lib/row-visibility'
import type { TailSeg } from '../lib/row-tail'
import { perfMeasure } from '../lib/perf'

export type { TailSeg }

type Fit = { sig: string; n: number; nActs: number; reserve: number; nopri: boolean }

/** 行内浮动按钮层（绝对定位）里的「主按钮」与 ⋯ */
function buttonLayer(row: HTMLElement, self: HTMLElement) {
  const layers: HTMLElement[] = []
  const primary: HTMLElement[] = []
  let menu: HTMLElement | null = null
  for (const c of [...row.children] as HTMLElement[]) {
    if (c === self || !c.matches('.row-acts, .row-menu, .qops')) continue
    if (getComputedStyle(c).position !== 'absolute') continue
    layers.push(c)
    if (c.matches('.row-menu')) menu = c
    primary.push(...c.querySelectorAll<HTMLElement>('.qops .b, .row-acts .tbb.tool'))
    if (c.matches('.row-acts')) menu = c.querySelector<HTMLElement>('.tbb.icon') ?? menu
  }
  return { layers, primary, menu }
}

export function RowMeta({ segs, rowContent, className = 'row-meta' }: {
  segs: TailSeg[]
  /** 行内容签名：行内容变了就作废旧的量宽结果（只改标题时行宽可能不变，
   *  不能指望 ResizeObserver 代替内容依赖，终验 8.3） */
  rowContent: string
  className?: string
}) {
  const ref = useRef<HTMLSpanElement>(null)
  /* 量宽缓存（返工 r2 · R1）：w[i] = 第 i 段的固有宽度；priExtra = 主按钮比 ⋯ 多占的宽度。都随签名作废。 */
  const cache = useRef<{ sig: string; w: (number | undefined)[]; priExtra: number | null }>({ sig: '', w: [], priExtra: null })
  const visible = useRef(false)
  const [fit, setFit] = useState<Fit | null>(null)
  const sig = JSON.stringify([rowContent, segs])
  const fresh = fit?.sig === sig ? fit : null
  const shown = fresh ? Math.min(fresh.n, segs.length) : segs.length
  const shownActs = fresh ? Math.min(fresh.nActs, shown) : shown

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const measure = () => {
      if (!visible.current) return
      const row = el.parentElement
      if (!row) return
      const finishTiming = perfMeasure('rowMeta.measure')
      try {
      if (cache.current.sig !== sig) cache.current = { sig, w: [], priExtra: null }
      const c = cache.current
      /* R1：只收此刻在版面上的段；.ms-ao 藏着（宽 0）的段沿用已知宽度 */
      const cs = [...el.querySelectorAll<HTMLElement>('.ms')]
      cs.forEach((m, i) => {
        const w = m.offsetWidth
        if (w > 0 || !m.classList.contains('ms-ao') || c.w[i] === undefined) c.w[i] = w
      })
      if (c.w.length < segs.length || c.w.some(w => w === undefined)) return   // 还有段从没量到：保持上一份结果
      const widths = c.w.slice(0, segs.length) as number[]

      /* 按钮出现后要让出的宽度：行内容右缘 − 按钮左缘 + 8px 间隔 */
      const lineRect = row.getBoundingClientRect()
      const { layers, primary, menu } = buttonLayer(row, el)
      const leftOf = (els: HTMLElement[]) => {
        let left = Infinity
        for (const e of els) { const r = e.getBoundingClientRect(); if (r.width > 0) left = Math.min(left, r.left) }
        return left
      }
      const span = (left: number) => left === Infinity || lineRect.width === 0 ? 0 : Math.max(0, Math.ceil(lineRect.right - left + 8))
      const layerReserve = span(leftOf(layers))
      const menuReserve = menu ? span(leftOf([menu])) : layerReserve
      const priShown = primary.some(p => p.getBoundingClientRect().width > 0)
      if (priShown && layerReserve > 0) c.priExtra = Math.max(0, layerReserve - menuReserve)
      const fullReserve = priShown ? layerReserve : menuReserve + (c.priExtra ?? 0)

      /* 没有真布局（jsdom / 隐藏）→ 全放不丢、主按钮照常 */
      if (row.clientWidth === 0 || (widths.length > 0 && widths.every(w => w === 0))) {
        if (fullReserve > 0) setFit(prev => prev?.sig === sig && prev.reserve === fullReserve && !prev.nopri ? prev
          : { sig, n: segs.length, nActs: segs.length, reserve: fullReserve, nopri: false })
        return
      }
      /* 不能把当前已丢段后的宽度作为预算，否则无法再放回。
       * 预算 = 行宽 − 标题保底 45% − 其余在流兄弟（勾选框、体检标点等）− 行 gap。 */
      const rowW = row.clientWidth
      const rowStyle = getComputedStyle(row)
      const rowGap = parseFloat(rowStyle.columnGap || rowStyle.gap) || 12
      const inFlow = ([...row.children] as HTMLElement[])
        .filter(x => x !== el && getComputedStyle(x).position !== 'absolute')
      const titleHold = rowW * 0.45
      const others = inFlow
        .filter(x => !x.classList.contains('row-title'))
        .reduce((s, x) => s + x.offsetWidth, 0)
      const fixed = others + rowGap * inFlow.length
      const avail = rowW - titleHold - fixed
      /* R2：整套按钮层放不下 → 只留 ⋯ */
      const nopri = primary.length > 0 && fullReserve > avail
      const reserve = nopri ? menuReserve : fullReserve
      /* 段间无 gap（分隔符画在段里）、没有「+N」：gap=0、moreW=0 */
      const n = fitCount(widths, avail, 0, 0)
      const nActs = Math.min(n, fitCount(widths, avail - reserve, 0, 0))
      setFit(prev => prev?.sig === sig && prev.n === n && prev.nActs === nActs && prev.reserve === reserve && prev.nopri === nopri ? prev
        : { sig, n, nActs, reserve, nopri })
      } finally { finishTiming?.() }
    }
    const row = el.parentElement
    if (!row) return
    /* 逐行 offsetWidth 会让 content-visibility 的屏外内容被强制布局。
     * 首帧交给可见性观察器，后续只有露出的行才量。 */
    const off = observeRowVisibility(row, inView => {
      visible.current = inView
      if (inView) measure()
    })
    if (visible.current) measure()
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null
    if (ro && el.parentElement) ro.observe(el.parentElement)
    window.addEventListener('resize', measure)
    return () => { off(); ro?.disconnect(); window.removeEventListener('resize', measure) }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 行内容及段落的语义变更由 sig 表达
  }, [sig])

  const dropped = segs.slice(shown)
  /* 有段被丢（含按钮出现时才让位的段）：整段全文进 title；都放得下就不挂，免得盖住各段自己的提示 */
  const title = shownActs < segs.length ? segs.map(s => s.label).join(' · ') : undefined
  const reserve = fresh?.reserve ?? 0
  return (
    <span className={`${className}${segs.length ? '' : ' empty'}${fresh?.nopri ? ' nopri' : ''}`} ref={ref} title={title}
      data-dropped={dropped.length || undefined}
      data-yield={shown - shownActs || undefined}
      style={reserve ? { '--acts-w': `${reserve}px` } as CSSProperties : undefined}>
      {segs.slice(0, shown).map((s, i) => (
        <span key={s.key} className={`ms${s.red ? ' red' : ''}${i >= shownActs ? ' ms-ao' : ''}`} data-k={s.key} title={s.title}>{s.label}</span>
      ))}
    </span>
  )
}
