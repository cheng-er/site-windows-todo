/* 「我的一天」页边旁注（P2 线 D1）——AI 平时只在这根窄栏里写字
 *
 * 两种形态，同一个判定：
 *   · `rail`：窗口放得下右栏时，.mainwrap 右边的绝对定位窄栏；
 *   · `fold`：放不下时，页头导语下面一条收起的小条，点开才看。
 *
 * 自动发送只在这里碰：`state === 'none'` 且待办 ≥3 件 → 发一次。
 * 其余路径（集合变了要「重新检查」、失败重试）都是用户点了才发，
 * 不轮询、不随数据变化触发。
 *
 * 返工 r1 / I-2：**确认 `assist.available` 之前一个字都不画**——
 * 「正在看」占位也不许闪；没配好时页面和基线逐字一致。
 */

import { useEffect, useMemo, useState } from 'react'
import type { AppClient } from '@core/client.ts'
import type { AssistPick, MyDayAssistCache } from '@core/domain/assist-prefs.ts'
import type { Item } from '../types'
import type { DomainSel } from '../lib/item'
import { humanizeProbeError } from '../lib/ai-fail'
import { today } from '../lib/date'
import {
  adoptMydayOrder, assistPending, dismissMydayGloss, mydayGlossState,
  requestMydayFirst, useAiAvail, useAssistVersion, type MydayGlossState,
} from '../lib/assist'
import { Icon } from './icons'

export interface MydayGlossProps {
  /** rail = 右侧窄栏；fold = 导语下的折叠条 */
  variant: 'rail' | 'fold'
  client: AppClient | null
  day: string
  domain: DomainSel
  /** 今天待办 id（判定签名与请求入参；内部会排序，不依赖传入顺序） */
  todoIds: readonly string[]
  /** 归属池（标题查找 + 已完成过滤），含没排进今天的项 */
  items: readonly Item[]
  /** 「加到今天」：App 侧包好的 aiWrite（信封 + toast + 撤销） */
  onAddToday: (pick: AssistPick, attr: { provider: string; model: string }) => void
  toast: (text: string) => void
}

const titleOf = (it: Item | undefined, id: string): string => it?.text ?? id

function Body({
  state, cache, stale, pending, itemsById, day,
  onAddToday, onAdopt, onClearOrder, onDismiss, onRetry,
}: {
  state: MydayGlossState
  cache: MyDayAssistCache | null
  stale: boolean
  pending: boolean
  itemsById: ReadonlyMap<string, Item>
  day: string
  onAddToday: (pick: AssistPick) => void
  onAdopt: () => void
  onClearOrder: () => void
  onDismiss: () => void
  onRetry: () => void
}) {
  if (state.kind === 'failed') {
    const h = humanizeProbeError(state.error)
    return (
      <div className="gloss">
        <h4><Icon name="spark" size="xs" />AI 旁注</h4>
        <p className="ai-fail">AI 暂不可用：{h.text}</p>
        <div className="ga"><button type="button" className="lk" onClick={onRetry}>重试</button></div>
      </div>
    )
  }
  if (pending && !cache) {
    return (
      <div className="gloss">
        <h4><Icon name="spark" size="xs" />AI 旁注</h4>
        <p className="ai-fail">AI 正在看今天的待办…</p>
      </div>
    )
  }
  if (!cache) return null
  /* 渲染前再对一遍现状：做完的、已排进今天的不再显示（集合变了该「重新检查」） */
  const first = cache.first.filter(p => {
    const it = itemsById.get(p.id)
    return it && it.status !== 'DONE'
  })
  /* 「还没排进今天」= 不在今天待办里：排了今天的、截止已到的都剔掉（D-1b） */
  const addToday = cache.addToday.filter(p => {
    const it = itemsById.get(p.id)
    return it && it.status !== 'DONE' && it.myDayDate !== day && !(it.dueAt && it.dueAt <= day)
  })
  const hasOrder = cache.order.length > 0
  return (
    <div className="gloss">
      <h4><Icon name="spark" size="xs" />AI 旁注</h4>
      {first.length > 0 && (
        <div className="ai-grp">
          <h5>先做：</h5>
          {first.map(p => {
            /* 标题和理由拆成两个节点（R1-M4）：标题最多两行、超出省略，
             * 完整标题在 title 属性里，也能被键盘聚焦拿到 */
            const t = titleOf(itemsById.get(p.id), p.id)
            return (
              <p className="sgn" key={p.id}>
                <span className="gt" title={t} tabIndex={0}>「{t}」</span>
                <span className="rs">{p.reason}</span>
              </p>
            )
          })}
        </div>
      )}
      {addToday.length > 0 && (
        <div className="ai-grp">
          <h5>还没排进今天：</h5>
          {addToday.map(p => {
            const t = titleOf(itemsById.get(p.id), p.id)
            return (
              <div className="it" key={p.id}>
                <p className="sgn">
                  <span className="gt" title={t} tabIndex={0}>「{t}」</span>
                  <span className="rs">{p.reason}</span>
                </p>
                <div className="ga"><button type="button" className="lk" aria-label={`加到今天：${t}`} onClick={() => onAddToday(p)}>加到今天</button></div>
              </div>
            )
          })}
        </div>
      )}
      {first.length === 0 && addToday.length === 0 && (
        <p className="ai-fail">AI 看过了，今天不用特别先做什么。</p>
      )}
      <div className="ga">
        {first.length > 0 && !hasOrder && <button type="button" className="lk" onClick={onAdopt}>采纳顺序</button>}
        {hasOrder && <button type="button" className="lk" onClick={onClearOrder}>取消标记</button>}
        <button type="button" className="lk m" onClick={onDismiss}>知道了</button>
        {stale && <button type="button" className="lk m" onClick={onRetry}>重新检查</button>}
      </div>
      <p className="by">{cache.provider} · {cache.model}</p>
    </div>
  )
}

export function MydayGloss({
  variant, client, day, domain, todoIds, items, onAddToday, toast,
}: MydayGlossProps) {
  useAssistVersion()
  const [foldOpen, setFoldOpen] = useState(false)
  /* 待办集合签名：集合本身变（加/减/换）才换签名，顺序不算 */
  const idsKey = useMemo(() => [...todoIds].sort().join(' '), [todoIds])

  /* 回包前 = 不知道 AI 配没配好 → 一个 AI 字都不画、一个请求都不发（I-2） */
  const avail = useAiAvail(client)
  const aiOn = avail?.deep === true
  const state = mydayGlossState(day, domain, todoIds)
  const pending = assistPending('myday', day, domain)

  /* 自动发：每天每槽第一见、待办 ≥3、AI 确认可用、还没发过。
   * 失败/没配好都记在模块里，同一天同一槽不会再自动发——想再试只有「重新检查」。
   * day 不是本机业务日（零点前后父级还没刷新）时绝不发——回包注定被丢，
   * 回了 none 再发就是无限循环（1.4.5 C）。 */
  useEffect(() => {
    if (!client || !aiOn || state.kind !== 'none' || todoIds.length < 3) return
    if (day !== today()) return
    void requestMydayFirst(client, day, domain, todoIds)
    /* idsKey 涵盖 todoIds 内容；todoIds 数组本体不放进依赖（引用不稳定） */
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, aiOn, state.kind, day, domain, idsKey, todoIds.length])

  const itemsById = useMemo(() => new Map(items.map(it => [it.id, it] as const)), [items])

  /* AI 没配好/还没确认：一个像素都不渲染——页面和没这功能时逐字一致 */
  if (!aiOn || state.kind === 'off' || state.kind === 'dismissed') return null
  /* none 还没有实际请求：effect 按三件门槛决定发起，不先画 loading。 */
  if (state.kind === 'none') return null
  /* 还没结果、请求在途：fold 态收成条就行，rail 态给个「正在看」占位 */
  const cache = state.kind === 'ready' ? state.cache : null
  const stale = state.kind === 'ready' ? state.stale : false

  const retry = () => {
    if (!client) return
    void requestMydayFirst(client, day, domain, todoIds)
  }
  const dismiss = () => dismissMydayGloss(day, domain, toast)
  const adopt = () => {
    if (!cache) return
    const ids = cache.first.map(p => p.id)
    adoptMydayOrder(day, domain, ids, toast)
  }
  const clearOrder = () => adoptMydayOrder(day, domain, null, toast)
  const addToday = (p: AssistPick) => { if (cache) onAddToday(p, cache) }

  const body = (
    <Body state={state} cache={cache} stale={stale} pending={pending} itemsById={itemsById} day={day}
      onAddToday={addToday} onAdopt={adopt} onClearOrder={clearOrder}
      onDismiss={dismiss} onRetry={retry} />
  )

  if (variant === 'rail') return <aside className="ai-rail">{body}</aside>

  /* fold：导语下面一条收起的小条，点开就是同一张旁注 */
  const firstN = cache ? cache.first.filter(p => {
    const it = itemsById.get(p.id)
    return it && it.status !== 'DONE'
  }).length : 0
  const stripText = state.kind === 'failed' ? 'AI 旁注 · 暂不可用'
    : pending && !cache ? 'AI 旁注 · 正在看…'
    : firstN > 0 ? `AI 旁注 · 先做这 ${firstN} 条` : 'AI 旁注'
  return (
    <div className="gloss-fold-wrap">
      <button type="button" className="gloss-fold" aria-expanded={foldOpen}
        onClick={() => setFoldOpen(v => !v)}>
        <Icon name="spark" size="xs" />{stripText}<Icon name="chevD" size="xs" />
      </button>
      {foldOpen && body}
    </div>
  )
}
